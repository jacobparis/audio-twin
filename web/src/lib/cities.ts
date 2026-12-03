import type { City } from "./types";

// City search runs in the browser over static shards that db/cities-export.mjs writes to
// public/cities/ at build time, so it's served from the CDN and never runs a function or touches the
// database. The rules mirror the old /api/cities query: the name or ASCII name starts with the query,
// and from MIN_ALT characters on so can an alternate name. Exact name matches first, then population.

export const LIMIT = 30;
const MIN_ALT = 3;

/** [id, name, country, region, population, main keys, alternate keys], keys lowercased and under the shard's prefix. */
export type Entry = [number, string, string, string | null, number, string[], string[]];
/**
 * `t`: the answer for the shard's own prefix. `a`: every city under it. `s`: split one character
 * further, with small children inlined in `c`. A 1-character file is only a group: `c` holds the
 * 2-character lists too small for their own file.
 */
export type Shard = { t?: City[]; a?: Entry[]; s?: 1; c?: Record<string, Entry[]> };

/** A shard that came back with an HTTP error. A missing shard is not an error: no city starts that way. */
export class CitySearchError extends Error {
  readonly status: number;
  readonly retryAfter: string | null;
  constructor(status: number, retryAfter: string | null) {
    super(`city shard ${status}`);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export const shardFile = (prefix: string) =>
  `/cities/${Array.from(new TextEncoder().encode(prefix), (b) => b.toString(16).padStart(2, "0")).join("")}.json`;

/** What people type, as the shards key it: "London, England" → "london". */
export const cityQuery = (text: string) => text.split(",")[0].trim().toLowerCase();

export function rankEntries(entries: Entry[], q: string): City[] {
  const alt = q.length >= MIN_ALT;
  return entries
    .filter((e) => e[5].some((k) => k.startsWith(q)) || (alt && e[6].some((k) => k.startsWith(q))))
    .map((e) => ({ e, exact: e[5].includes(q) }))
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.e[4] - a.e[4] || a.e[0] - b.e[0])
    .slice(0, LIMIT)
    .map(({ e }) => ({ id: e[0], name: e[1], country: e[2], region: e[3] }));
}

type Load = (prefix: string, signal?: AbortSignal) => Promise<Shard | null>;

/** Walks the shard tree from the first two characters until one shard can answer `q`. */
export async function searchShards(q: string, load: Load, signal?: AbortSignal): Promise<City[]> {
  const chars = [...q];
  if (chars.length < 2) return [];
  const pair = chars.slice(0, 2).join("");
  if (!(await load(pair, signal))) {
    // Too few cities for their own file: look in the first character's group, if there is one.
    const group = await load(chars[0], signal);
    const inline = group?.c?.[pair];
    return inline ? rankEntries(inline, q) : [];
  }
  for (let k = 2; k <= chars.length; k++) {
    const shard = await load(chars.slice(0, k).join(""), signal);
    if (!shard) return [];
    if (shard.a) return rankEntries(shard.a, q);
    if (k === chars.length) return shard.t ?? [];
    const inline = shard.c?.[chars.slice(0, k + 1).join("")];
    if (inline) return rankEntries(inline, q);
  }
  return [];
}

// Shards never change within a deploy, so each is fetched at most once per page.
const shards = new Map<string, Promise<Shard | null>>();

const fetchShard: Load = (prefix, signal) => {
  let p = shards.get(prefix);
  if (!p) {
    p = fetch(shardFile(prefix), { signal }).then(async (res) => {
      if (res.status === 404) return null;
      if (!res.ok) throw new CitySearchError(res.status, res.headers.get("retry-after"));
      return (await res.json()) as Shard;
    });
    shards.set(prefix, p);
    // A failed or cancelled load isn't remembered, so the next search tries again.
    p.catch(() => shards.delete(prefix));
  }
  return p;
};

export const searchCities = (q: string, signal?: AbortSignal) => searchShards(q, fetchShard, signal);
