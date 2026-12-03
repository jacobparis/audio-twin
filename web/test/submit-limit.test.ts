import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ipBucket } from "@/lib/ip";
import type { Submission } from "@/lib/types";

// submitProfiles reads the client address and cookies from the request. Each test sets its own.
const req = vi.hoisted(() => ({ ip: "", cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": `${req.ip}, 10.0.0.1` }),
  cookies: async () => ({
    get: (name: string) => (req.cookies.has(name) ? { value: req.cookies.get(name) } : undefined),
    set: (name: string, value: string) => void req.cookies.set(name, value),
    delete: (name: string) => void req.cookies.delete(name),
  }),
}));
// Lets a test skip the read-only pre-check, as a burst of concurrent requests would all pass it,
// so the count taken with the save is what turns the extra ones away.
const precheck = vi.hoisted(() => ({ skip: false }));
vi.mock("@/lib/data", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/data")>();
  return { ...real, atLimit: (...a: Parameters<typeof real.atLimit>) => (precheck.skip ? false : real.atLimit(...a)) };
});

// Lets a test move the clock forward partway through a save, to run it past the save deadline.
const clock = vi.hoisted(() => ({ jumpOnCount: false, offset: 0 }));
vi.mock("@/lib/analytics", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/analytics")>();
  return {
    ...real,
    increment: async (...a: Parameters<typeof real.increment>) => {
      await real.increment(...a);
      if (clock.jumpOnCount) clock.offset = 60_000;
    },
  };
});

const { sql } = await import("@/lib/db");
const { SESSION_COOKIE, SESSION_FLAG_COOKIE, hashToken } = await import("@/lib/data");
const { ATTEMPT_LIMIT, SUBMIT_LIMIT, submitProfiles } = await import("@/lib/submit");
const { isOutage } = await import("@/lib/retry");

const CITY = 990101;
const ALIAS = "limit-test";
const profile = (city: number) => ({
  city: { id: city, name: "Testville", country: "US" },
  age: 25,
  star_sign: "Leo",
  listens: "Evening",
  joined_month: 3,
  joined_year: 2015,
  artist_a: "A",
  artist_b: "B",
});
// Only what the form needs: the route hands submitProfiles untrusted JSON, so partial input is normal.
const card = (city = CITY) =>
  ({ twin: profile(city), me: profile(city), alias: ALIAS, consent: true, isAdult: false }) as unknown as Submission;

// Every network bucket the tests touch, so cleanup removes only their own rate-limit rows.
const buckets = new Set<string>();

/** One new person: no session cookie. */
function newVisitor(ip: string) {
  req.ip = ip;
  req.cookies = new Map();
  buckets.add(hashToken(ipBucket(ip)));
}
const users = async () => {
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM users WHERE alias = ${ALIAS}`;
  return n;
};
const limitedToday = async () => {
  const [row] = await sql<{ count: number }[]>`
    SELECT count FROM analytics_daily
    WHERE day = current_date AND event = 'submit_rate_limited' AND campaign = 'direct'`;
  return row?.count ?? 0;
};
const cardsToday = async () => {
  const [row] = await sql<{ count: number }[]>`
    SELECT count FROM analytics_daily
    WHERE day = current_date AND event = 'card_submitted' AND campaign = 'direct'`;
  return row?.count ?? 0;
};
const counted = async (ip: string) => {
  const [row] = await sql<{ count: number }[]>`
    SELECT count FROM rate_limits WHERE key = ${`submit:${hashToken(ipBucket(ip))}`}`;
  return row?.count ?? 0;
};

describe("ipBucket", () => {
  it("keeps IPv4 addresses whole", () => {
    expect(ipBucket(" 203.0.113.7 ")).toBe("203.0.113.7");
    expect(ipBucket("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(ipBucket("::ffff:cb00:7107")).toBe("203.0.113.7");
    expect(ipBucket("0:0:0:0:0:FFFF:cb00:7107")).toBe("203.0.113.7");
  });

  it("groups IPv6 addresses by their /64", () => {
    const home = ipBucket("2001:db8:1:2:aaaa:bbbb:cccc:dddd");
    expect(home).toBe("2001:db8:1:2::/64");
    expect(ipBucket("2001:0db8:0001:0002::1")).toBe(home);
    expect(ipBucket("2001:db8:1:2::1%eth0")).toBe(home);
    expect(ipBucket("2001:db8:1:3::1")).not.toBe(home);
    expect(ipBucket("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(ipBucket("1::2:3:4:5:1.2.3.4")).toBe("1:0:2:3::/64");
    expect(ipBucket("::1")).toBe("0:0:0:0::/64");
  });

  it("drops a port and brackets", () => {
    expect(ipBucket("203.0.113.7:5678")).toBe("203.0.113.7");
    expect(ipBucket("[2001:db8:1:2::1]")).toBe("2001:db8:1:2::/64");
    expect(ipBucket("[2001:db8:1:2::1]:443")).toBe("2001:db8:1:2::/64");
    expect(ipBucket("[fe80::1%eth0]:443")).toBe("fe80:0:0:0::/64");
  });

  it("passes anything else through", () => {
    expect(ipBucket("")).toBe("unknown");
    expect(ipBucket("unknown")).toBe("unknown");
  });
});

describe("new-card rate limit", () => {
  beforeAll(async () => {
    await sql`
      INSERT INTO cities (id, name, ascii_name, country, geog)
      VALUES (${CITY}, 'Testville', 'Testville', 'US', ST_MakePoint(0, 0)::geography)
      ON CONFLICT (id) DO NOTHING`;
  });
  afterAll(async () => {
    await sql`DELETE FROM users WHERE alias = ${ALIAS}`;
    await sql`DELETE FROM cities WHERE id = ${CITY}`;
    const keys = [...buckets].flatMap((b) => [`submit:${b}`, `submit:${b}:day`, `submit:try:${b}`]);
    if (keys.length) await sql`DELETE FROM rate_limits WHERE key IN ${sql(keys)}`;
    precheck.skip = false;
    await sql.end();
  });

  it(`lets ${SUBMIT_LIMIT} people on one network in per minute, then turns the next away without saving`, async () => {
    for (let i = 0; i < SUBMIT_LIMIT; i++) {
      newVisitor("198.51.100.1");
      expect(await submitProfiles(card())).toBeNull();
    }
    const [{ n: before }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM users WHERE alias = ${ALIAS}`;
    const rejected = await limitedToday();

    newVisitor("198.51.100.1");
    expect(await submitProfiles(card())).toEqual({ error: "rate_limited" });
    const [{ n: after }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM users WHERE alias = ${ALIAS}`;
    expect(after).toBe(before);
    expect(await limitedToday()).toBe(rejected + 1);

    newVisitor("198.51.100.2");
    expect(await submitProfiles(card())).toBeNull();
  });

  it("counts a whole IPv6 /64 as one network", async () => {
    for (let i = 0; i < SUBMIT_LIMIT; i++) {
      newVisitor(`2001:db8:5:6::${(i + 1).toString(16)}`);
      expect(await submitProfiles(card())).toBeNull();
    }
    newVisitor("2001:db8:5:6::ffff");
    expect(await submitProfiles(card())).toEqual({ error: "rate_limited" });
  });

  it("doesn't count a save that fails", async () => {
    newVisitor("198.51.100.3");
    await expect(submitProfiles(card(990199))).rejects.toThrow(); // unknown city: the insert fails
    expect(await counted("198.51.100.3")).toBe(0);

    expect(await submitProfiles(card())).toBeNull();
    expect(await counted("198.51.100.3")).toBe(1);
  });

  it("never limits people editing their own card", async () => {
    newVisitor("198.51.100.4");
    expect(await submitProfiles(card())).toBeNull(); // sets the session cookie
    for (let i = 0; i < SUBMIT_LIMIT + 5; i++) expect(await submitProfiles(card())).toBeNull();
    expect(await counted("198.51.100.4")).toBe(1);
  });

  it("drops the saver's cached match list and marks the browser as having a card", async () => {
    const { revalidateTag } = await import("next/cache");
    vi.mocked(revalidateTag).mockClear();
    newVisitor("198.51.100.50");
    expect(await submitProfiles(card())).toBeNull();
    const [{ id }] = await sql<{ id: string }[]>`
      SELECT id FROM users WHERE token_hash = ${hashToken(req.cookies.get(SESSION_COOKIE)!)}`;
    expect(revalidateTag).toHaveBeenCalledWith(`candidates:${id}`, { expire: 0 });
    expect(req.cookies.get(SESSION_FLAG_COOKIE)).toBe("1");
  });

  it("rolls the save back when the count taken with it goes over the limit", async () => {
    precheck.skip = true;
    try {
      for (let i = 0; i < SUBMIT_LIMIT; i++) {
        newVisitor("198.51.100.5");
        expect(await submitProfiles(card())).toBeNull();
      }
      const before = await users();
      const rejected = await limitedToday();
      for (let i = 0; i < 2; i++) {
        newVisitor("198.51.100.5");
        expect(await submitProfiles(card())).toEqual({ error: "rate_limited" });
      }
      expect(await users()).toBe(before);
      expect(await limitedToday()).toBe(rejected + 2);
      expect(await counted("198.51.100.5")).toBe(SUBMIT_LIMIT);
    } finally {
      precheck.skip = false;
    }
  });

  it("limits attempts that fail too, so they can't flood the DB", async () => {
    for (let i = 0; i < ATTEMPT_LIMIT; i++) {
      newVisitor("198.51.100.6");
      await expect(submitProfiles(card(990199))).rejects.toThrow();
    }
    newVisitor("198.51.100.6");
    const rejected = await limitedToday();
    expect(await submitProfiles(card(990199))).toEqual({ error: "rate_limited" });
    expect(await limitedToday()).toBe(rejected); // floods aren't counted
  });

  it("rolls back a save that runs past its deadline, as an outage", async () => {
    const realNow = Date.now.bind(Date);
    const now = vi.spyOn(Date, "now").mockImplementation(() => realNow() + clock.offset);
    clock.jumpOnCount = true;
    try {
      newVisitor("198.51.100.7");
      const before = await users();
      const err = await submitProfiles(card()).catch((e: unknown) => e);
      expect(isOutage(err)).toBe(true);
      expect(await users()).toBe(before);
      expect(await counted("198.51.100.7")).toBe(0);
      expect(req.cookies.size).toBe(0);
    } finally {
      clock.jumpOnCount = false;
      clock.offset = 0;
      now.mockRestore();
    }
  });

  describe("a retry with the same submission key", () => {
    const keyed = (submitKey: string, age = 25) =>
      ({ ...card(), me: { ...profile(CITY), age }, submitKey }) as unknown as Submission;
    const newKey = () => crypto.randomUUID().replaceAll("-", "");

    it("updates the card the first try saved and takes over its session", async () => {
      const key = newKey();
      newVisitor("198.51.100.8");
      expect(await submitProfiles(keyed(key))).toBeNull();
      const lost = req.cookies.get(SESSION_COOKIE)!;
      const before = await users();
      const cards = await cardsToday();

      newVisitor("198.51.100.8"); // the response, and so its cookie, never arrived
      expect(await submitProfiles(keyed(key, 31))).toBeNull();
      const token = req.cookies.get(SESSION_COOKIE)!;
      expect(token).not.toBe(lost);
      expect(await users()).toBe(before);
      expect(await cardsToday()).toBe(cards);
      expect(await counted("198.51.100.8")).toBe(1);
      const rows = await sql<{ token_hash: string; age: number }[]>`
        SELECT u.token_hash, p.age FROM users u JOIN profiles p ON p.user_id = u.id AND p.kind = 'me'
        WHERE u.submit_key_hash = ${hashToken(key)}`;
      expect(rows).toEqual([{ token_hash: hashToken(token), age: 31 }]);
    });

    it("saves one card when both tries run at once", async () => {
      const key = newKey();
      newVisitor("198.51.100.9");
      const before = await users();
      const results = await Promise.all([submitProfiles(keyed(key)), submitProfiles(keyed(key))]);
      expect(results).toEqual([null, null]);
      expect(await users()).toBe(before + 1);
      expect(await counted("198.51.100.9")).toBe(1);
    });

    it("starts a new card once the key has expired", async () => {
      const key = newKey();
      newVisitor("198.51.100.10");
      expect(await submitProfiles(keyed(key))).toBeNull();
      await sql`UPDATE users SET created_at = now() - interval '11 minutes' WHERE submit_key_hash = ${hashToken(key)}`;
      const before = await users();

      newVisitor("198.51.100.10");
      expect(await submitProfiles(keyed(key))).toBeNull();
      expect(await users()).toBe(before + 1);
      const [{ n }] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM users WHERE submit_key_hash = ${hashToken(key)} AND created_at > now() - interval '1 minute'`;
      expect(n).toBe(1); // the new card holds the key now, so its own retries still match
    });

    it("ignores a malformed key", async () => {
      newVisitor("198.51.100.11");
      const before = await users();
      expect(await submitProfiles(keyed("short"))).toBeNull();
      newVisitor("198.51.100.11");
      expect(await submitProfiles(keyed("short"))).toBeNull();
      expect(await users()).toBe(before + 2);
    });
  });
});
