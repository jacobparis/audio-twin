import "server-only";
import { randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { sql } from "@/lib/db";
import { SESSION_COOKIE, SESSION_FLAG_COOKIE, atLimit, currentUser, forgetCandidates, hashToken, rateLimited } from "@/lib/data";
import { ipBucket } from "@/lib/ip";
import { increment } from "@/lib/analytics";
import { CAMPAIGN_COOKIE, campaignFromCookie } from "@/lib/campaigns";
import { MIN_AGE, SUBMIT_KEY, cleanProfile, cleanString, validateProfiles, type SubmitError } from "@/lib/validate";
import type { Submission } from "@/lib/types";

const RETENTION_DAYS = 60;
// New cards per network per minute. Loose enough for a group signing up on the same wifi or a
// carrier that puts many phones behind one address; it only stops floods from one machine.
export const SUBMIT_LIMIT = 20;
const SUBMIT_WINDOW_SEC = 60;
// A second, longer window so a steady trickle from one network can't run all day at the minute limit
// (28,800 cards). High enough for a campus or a mobile carrier address that many real people share.
export const SUBMIT_DAY_LIMIT = 1_000;
const DAY_SEC = 86_400;
// Every attempt, saved or not, so requests that fail inside the save still can't flood the DB.
// Looser than the save limit so a few failed tries never lock anyone out.
export const ATTEMPT_LIMIT = SUBMIT_LIMIT * 3;

// The form stops waiting after 30s (SUBMIT_TIMEOUT_MS). A save that isn't done by this point is rolled
// back rather than committed, so a save the form gave up on rarely lands. One that lands anyway (its
// commit was slow, or the response was lost) is caught by the submission key below.
export const SAVE_DEADLINE_MS = 20_000;

// A new card carries a random key the form keeps until the save succeeds. A retry with the same key
// updates the card the first try saved, instead of adding a duplicate, and takes over its session
// (the first try's cookie never arrived). Only honoured for this long after the card was created:
// retries come within minutes, and the window limits what a leaked key can do.
const SUBMIT_KEY_TTL_SEC = 600;

class OverLimit extends Error {}
class SaveTimeout extends Error {
  code = "SAVE_TIMEOUT";
}

const ADJ = ["Velvet", "Neon", "Lo-fi", "Midnight", "Electric", "Cosmic", "Vinyl", "Golden", "Static", "Echo"];
const NOUN = ["Otter", "Fox", "Moth", "Heron", "Lynx", "Comet", "Panda", "Raven", "Koi", "Owl"];
const randomAlias = () =>
  `${ADJ[randomBytes(1)[0] % ADJ.length]} ${NOUN[randomBytes(1)[0] % NOUN.length]}`;

/** Saves both cards and sets the session cookie. Returns a validation/rate-limit error, or null on success. */
export async function submitProfiles(input: Submission): Promise<SubmitError | null> {
  const deadline = Date.now() + SAVE_DEADLINE_MS;
  const twin = cleanProfile(input?.twin);
  const me = cleanProfile(input?.me);
  const invalid = validateProfiles(twin, me);
  if (invalid) return invalid;
  if (me.age != null && me.age < MIN_AGE) return { error: "too_young" };
  if (input?.consent !== true) return { error: "consent" };

  const isAdult = input?.isAdult === true && (me.age == null || me.age >= 18);
  const alias = cleanString(input?.alias, 32) ?? randomAlias();
  const contact = isAdult ? cleanString(input?.contact, 120) : null;
  const submitKey = typeof input?.submitKey === "string" && SUBMIT_KEY.test(input.submitKey) ? input.submitKey : null;

  const existing = await currentUser();
  const store = await cookies();
  const campaign = campaignFromCookie(store.get(CAMPAIGN_COOKIE)?.value);
  // Counts real people turned away by the save limits, to tell whether they're too tight. Never fails
  // the request. Not counted for the attempt limit, which only floods reach, so a flood adds no writes.
  const limited = async () => {
    await increment(sql, "submit_rate_limited", campaign).catch(() => {});
    return { error: "rate_limited" } as const;
  };
  // Only new cards are limited, per network: people editing their own card never are.
  let limitKey: string | null = null;
  if (!existing) {
    const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown";
    const bucket = hashToken(ipBucket(ip));
    limitKey = `submit:${bucket}`;
    if (await rateLimited(sql, `submit:try:${bucket}`, ATTEMPT_LIMIT, SUBMIT_WINDOW_SEC)) return { error: "rate_limited" };
    // Turns a flood away before any work. The count itself is taken below, with the save.
    if (
      (await atLimit(limitKey, SUBMIT_LIMIT, SUBMIT_WINDOW_SEC)) ||
      (await atLimit(`${limitKey}:day`, SUBMIT_DAY_LIMIT, DAY_SEC))
    )
      return limited();
  }
  const token = existing?.token ?? randomBytes(24).toString("base64url");
  // People with a session already update their card through it, so only new cards use the key.
  const keyHash = !existing && submitKey ? hashToken(submitKey) : null;

  await sql`DELETE FROM users WHERE created_at < now() - make_interval(days => ${RETENTION_DAYS})`;
  await sql`DELETE FROM rate_limits WHERE window_start < now() - interval '1 day'`;

  if (Date.now() > deadline) throw new SaveTimeout();
  let savedId: string | undefined;
  try {
    await sql.begin(async (tx) => {
      // An expired key starts a new card: free it from the old one first.
      if (keyHash)
        await tx`
          UPDATE users SET submit_key_hash = NULL
          WHERE submit_key_hash = ${keyHash} AND created_at < now() - make_interval(secs => ${SUBMIT_KEY_TTL_SEC})`;
      // A concurrent retry waits here on the first try's row and, once that commits, updates it.
      const [{ id, inserted }] = keyHash
        ? await tx<{ id: string; inserted: boolean }[]>`
            INSERT INTO users (token_hash, alias, contact, is_adult, campaign, submit_key_hash)
            VALUES (${hashToken(token)}, ${alias}, ${contact}, ${isAdult}, ${campaign}, ${keyHash})
            ON CONFLICT (submit_key_hash) DO UPDATE
              SET token_hash = EXCLUDED.token_hash, alias = EXCLUDED.alias, contact = EXCLUDED.contact,
                  is_adult = EXCLUDED.is_adult
            RETURNING id, (xmax = 0) AS inserted`
        : await tx<{ id: string; inserted: boolean }[]>`
            INSERT INTO users (token_hash, alias, contact, is_adult, campaign)
            VALUES (${hashToken(token)}, ${alias}, ${contact}, ${isAdult}, ${campaign})
            ON CONFLICT (token_hash) DO UPDATE
              SET alias = EXCLUDED.alias, contact = EXCLUDED.contact, is_adult = EXCLUDED.is_adult
            RETURNING id, (xmax = 0) AS inserted`;
      savedId = id;

      for (const [kind, p] of [["twin", twin], ["me", me]] as const) {
        const { city, ...rest } = p;
        const row = { user_id: id, kind, city_id: city?.id ?? null, ...rest };
        await tx`
          INSERT INTO profiles ${tx(row)}
          ON CONFLICT (user_id, kind) DO UPDATE SET ${tx(row, Object.keys(rest).concat("city_id") as (keyof typeof row)[])}`;
      }

      // Counted inside the transaction, so a save that fails doesn't use up the limit, and near the
      // end, so the network's counter row is locked only briefly. Going over the limit throws, which
      // rolls the whole save back. A retry that updated its first try's card isn't a new card.
      if (
        limitKey &&
        inserted &&
        ((await rateLimited(tx, limitKey, SUBMIT_LIMIT, SUBMIT_WINDOW_SEC)) ||
          (await rateLimited(tx, `${limitKey}:day`, SUBMIT_DAY_LIMIT, DAY_SEC)))
      )
        throw new OverLimit();

      // Inside the transaction: only counted if the card is actually persisted. Edits aren't new cards.
      // The last statement, because every new card in a campaign updates this one row: it stays
      // locked until the commit, and saves site-wide wait their turn on it.
      if (inserted) await increment(tx, "card_submitted", campaign);
      // The last step before the commit. Past the deadline, roll back instead of committing.
      if (Date.now() > deadline) throw new SaveTimeout();
    });
  } catch (err) {
    if (err instanceof OverLimit) return limited();
    throw err;
  }

  // The saved card changes who this person matches, so their cached match list is dropped now.
  if (savedId) forgetCandidates(savedId);

  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 24 * 365,
    path: "/",
  });
  // Readable by the page (unlike the session itself), so the static /find knows to load the saved card.
  store.set(SESSION_FLAG_COOKIE, "1", {
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 24 * 365,
    path: "/",
  });
  return null;
}
