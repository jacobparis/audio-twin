import "server-only";
import { createHash } from "node:crypto";
import { cacheLife, cacheTag, revalidateTag } from "next/cache";
import { cookies } from "next/headers";
import type postgres from "postgres";
import { sql } from "./db";
import { RADIUS_KM, isPerfect, scoreMatch, type MatchResult } from "./match";
import type { Profile } from "./types";

export const SESSION_COOKIE = "twin_token";
export { SESSION_FLAG as SESSION_FLAG_COOKIE } from "./session-flag";

export type User = { id: string; alias: string; contact: string | null; is_adult: boolean; token: string };

export type Candidate = {
  id: string;
  alias: string;
  twin: Profile;
  me: Profile;
  result: MatchResult;
};

const PROFILE_COLS = sql`
  p.age, p.star_sign, p.listens, p.joined_month, p.joined_year,
  p.artist_a, p.artist_b, p.genre, p.song, p.song_artist, p.play_threshold,
  p.shared_artists, p.listening_age,
  p.gifted_song, p.gifted_artist, p.gifted_plays,
  CASE WHEN c.id IS NULL THEN NULL
       ELSE json_build_object('id', c.id, 'name', c.name, 'country', c.country, 'region', (SELECT region FROM city_regions r WHERE r.id = c.id)) END AS city
`;

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function currentUser(): Promise<User | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const [user] = await sql<Omit<User, "token">[]>`
    SELECT id, alias, contact, is_adult FROM users WHERE token_hash = ${hashToken(token)}`;
  return user ? { ...user, token } : null;
}

/**
 * Fixed-window counter in Postgres, so it holds across serverless instances. Counts one hit and
 * says whether that went over the limit. Pass a transaction to have the hit undone if it rolls back.
 */
export async function rateLimited(
  db: postgres.Sql | postgres.TransactionSql,
  key: string,
  limit: number,
  windowSec: number,
): Promise<boolean> {
  const [{ count }] = await db<{ count: number }[]>`
    INSERT INTO rate_limits (key, window_start, count)
    VALUES (${key}, now(), 1)
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN rate_limits.window_start < now() - make_interval(secs => ${windowSec})
                   THEN 1 ELSE rate_limits.count + 1 END,
      window_start = CASE WHEN rate_limits.window_start < now() - make_interval(secs => ${windowSec})
                          THEN now() ELSE rate_limits.window_start END
    RETURNING count`;
  return count > limit;
}

/** Read-only: whether `key` has already used up its limit in the current window. Takes no lock. */
export async function atLimit(key: string, limit: number, windowSec: number): Promise<boolean> {
  const [row] = await sql`
    SELECT 1 FROM rate_limits
    WHERE key = ${key} AND count >= ${limit} AND window_start >= now() - make_interval(secs => ${windowSec})`;
  return row !== undefined;
}

export async function getProfiles(userId: string): Promise<{ twin: Profile; me: Profile } | null> {
  const rows = await sql<(Profile & { kind: "twin" | "me" })[]>`
    SELECT p.kind, ${PROFILE_COLS}
    FROM profiles p LEFT JOIN cities c ON c.id = p.city_id
    WHERE p.user_id = ${userId}`;
  const twin = rows.find((r) => r.kind === "twin");
  const me = rows.find((r) => r.kind === "me");
  return twin && me ? { twin, me } : null;
}

// Match lists are cached per user in Vercel's Runtime Cache, shared across function instances, so
// /matches and every /matches/[id] don't each re-run the PostGIS search. Someone else's new or edited
// card shows up within CANDIDATES_LIFE.revalidate; a person's own save and any deletion drop entries
// at once (forgetCandidates, forgetAllCandidates).
const CANDIDATES_TAG = "candidates";
const candidatesTag = (userId: string) => `candidates:${userId}`;
const CANDIDATES_LIFE = { stale: 60, revalidate: 120, expire: 3600 };

/** After a person saves their card: their own list is recomputed on the next read. */
export function forgetCandidates(userId: string) {
  revalidateTag(candidatesTag(userId), { expire: 0 });
}

/** After a card is deleted: nobody's cached list may keep showing it. */
export function forgetAllCandidates() {
  revalidateTag(CANDIDATES_TAG, { expire: 0 });
}

export function findCandidates(user: User): Promise<Candidate[]> {
  return candidatesFor(user.id);
}

async function candidatesFor(userId: string): Promise<Candidate[]> {
  "use cache: remote";
  cacheTag(CANDIDATES_TAG, candidatesTag(userId));
  cacheLife(CANDIDATES_LIFE);
  const mine = await getProfiles(userId);
  if (!mine) return [];

  const rows = await sql<
    {
      id: string;
      alias: string;
      twin: Profile;
      me: Profile;
      d_mine: number | null;
      d_theirs: number | null;
    }[]
  >`
    WITH mt AS (
      SELECT c.geog, lower(c.name) AS name, c.country FROM profiles p JOIN cities c ON c.id = p.city_id
      WHERE p.user_id = ${userId} AND p.kind = 'twin'
    ), mm AS (
      SELECT c.geog, lower(c.name) AS name, c.country FROM profiles p JOIN cities c ON c.id = p.city_id
      WHERE p.user_id = ${userId} AND p.kind = 'me'
    ), my AS (
      SELECT
        (SELECT geog FROM mt) AS twin_geog, (SELECT name FROM mt) AS twin_name, (SELECT country FROM mt) AS twin_country,
        (SELECT geog FROM mm) AS me_geog, (SELECT name FROM mm) AS me_name, (SELECT country FROM mm) AS me_country
    ),
    -- Narrow to candidates through the cities indexes first. Scoring every user is what ran
    -- the database out of memory.
    near_twin AS (
      SELECT c.id FROM cities c, mt
      WHERE ST_DWithin(c.geog, mt.geog, ${RADIUS_KM * 1000}) OR (lower(c.name) = mt.name AND c.country = mt.country)
    ), near_me AS (
      SELECT c.id FROM cities c, mm
      WHERE ST_DWithin(c.geog, mm.geog, ${RADIUS_KM * 1000}) OR (lower(c.name) = mm.name AND c.country = mm.country)
    ), cand AS (
      SELECT user_id FROM profiles WHERE kind = 'me' AND city_id IN (SELECT id FROM near_twin)
      UNION
      SELECT user_id FROM profiles WHERE kind = 'twin' AND city_id IN (SELECT id FROM near_me)
    )
    SELECT u.id, u.alias,
      to_jsonb(bt) - 'user_id' - 'kind' - 'city_id'
        || jsonb_build_object('city', jsonb_build_object('id', ct.id, 'name', ct.name, 'country', ct.country)) AS twin,
      to_jsonb(bm) - 'user_id' - 'kind' - 'city_id'
        || jsonb_build_object('city', jsonb_build_object('id', cm.id, 'name', cm.name, 'country', cm.country)) AS me,
      d.mine AS d_mine,
      d.theirs AS d_theirs
    FROM my, users u
    JOIN profiles bt ON bt.user_id = u.id AND bt.kind = 'twin'
    JOIN profiles bm ON bm.user_id = u.id AND bm.kind = 'me'
    JOIN cities ct ON ct.id = bt.city_id
    JOIN cities cm ON cm.id = bm.city_id
    -- Cards show only the city name, so a same-named city in the same country counts as a hit:
    -- the card filler can't know which Springfield their twin lives in.
    CROSS JOIN LATERAL (SELECT
      CASE WHEN my.twin_name = lower(cm.name) AND my.twin_country = cm.country THEN 0
        ELSE ST_Distance(my.twin_geog, cm.geog) / 1000 END AS mine,
      CASE WHEN lower(ct.name) = my.me_name AND ct.country = my.me_country THEN 0
        ELSE ST_Distance(ct.geog, my.me_geog) / 1000 END AS theirs
    ) d
    WHERE u.id IN (SELECT user_id FROM cand) AND u.id <> ${userId}
      AND (d.mine <= ${RADIUS_KM} OR d.theirs <= ${RADIUS_KM})
    LIMIT 2000`;

  return rows
    .map((r) => ({
      id: r.id,
      alias: r.alias,
      twin: r.twin,
      me: r.me,
      result: scoreMatch(mine.twin, mine.me, r.twin, r.me, r.d_mine, r.d_theirs),
    }))
    .filter((c) => c.result.ratio > 0)
    .sort(
      (a, b) =>
        Number(b.result.mutual) - Number(a.result.mutual) ||
        b.result.ratio - a.result.ratio ||
        b.result.compared - a.result.compared,
    );
}

/**
 * Whether `otherId` is a perfect match for `user` (see isPerfect in match.ts): every field both sides
 * filled in agrees in both directions, and the connection screen is strong enough to count. Same
 * scoring as the match page.
 * Best effort: if scoring fails the pair simply isn't counted as perfect, and confirming still works.
 */
export async function isPerfectMatch(user: User, otherId: string): Promise<boolean> {
  try {
    const match = (await findCandidates(user)).find((c) => c.id === otherId);
    return match ? isPerfect(match.result) : false;
  } catch {
    return false;
  }
}

export async function getConfirmations(me: string, other: string) {
  const rows = await sql<{ from_user: string }[]>`
    SELECT from_user FROM confirmations
    WHERE (from_user = ${me} AND to_user = ${other}) OR (from_user = ${other} AND to_user = ${me})`;
  return {
    iConfirmed: rows.some((r) => r.from_user === me),
    theyConfirmed: rows.some((r) => r.from_user === other),
  };
}

export async function getUserById(id: string) {
  const [u] = await sql<{ id: string; alias: string; contact: string | null; is_adult: boolean }[]>`
    SELECT id, alias, contact, is_adult FROM users WHERE id = ${id}`;
  return u ?? null;
}

export async function countSearchers(): Promise<number> {
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM users`;
  return n;
}

/** Lifetime number of confirmed pairs that were perfect matches. Counters outlive deleted user data. */
export async function countPerfectPairs(): Promise<number> {
  const [{ n }] = await sql<{ n: number }[]>`
    SELECT coalesce(sum(count), 0)::int AS n FROM analytics_daily
    WHERE event IN ('perfect_pair_confirmed', 'perfect_pair_backfilled')`;
  return n;
}
