import net from "node:net";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Real stalls against the real test DB, not mocked errors: lock waits the driver has to cancel, a
// full connection pool, connections the DB terminates, and a server that never answers. The app's
// own driver settings are used, with the timeouts shortened so each case takes a second or two.
const cfg = vi.hoisted(() => ({
  APP: "stall-test",
  FAST: { max: 2, connect_timeout: 1, queue_timeout: 1, query_timeout: 2 },
}));
const db = vi.hoisted(() => ({ app: undefined as unknown, current: undefined as unknown }));
vi.mock("@/lib/db", async (importOriginal) => {
  const { DB_OPTIONS } = await importOriginal<typeof import("@/lib/db")>();
  const { default: pg } = await import("postgres");
  const app = pg(process.env.DATABASE_URL!, { ...DB_OPTIONS, ...cfg.FAST, connection: { application_name: cfg.APP } });
  db.app = db.current = app;
  // Lets a test point the app at a different server and back.
  const sql = new Proxy(app, {
    apply: (_t, self, args) => Reflect.apply(db.current as typeof app, self, args),
    get: (_t, key) => Reflect.get(db.current as typeof app, key),
  });
  return { sql, DB_OPTIONS };
});

// submitProfiles reads the client address and cookies from the request.
const req = vi.hoisted(() => ({ ip: "", cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": req.ip }),
  cookies: async () => ({
    get: (name: string) => (req.cookies.has(name) ? { value: req.cookies.get(name) } : undefined),
    set: (name: string, value: string) => void req.cookies.set(name, value),
    delete: (name: string) => void req.cookies.delete(name),
  }),
}));
vi.spyOn(console, "error").mockImplementation(() => {});

const { DB_OPTIONS } = await import("@/lib/db");
const { SESSION_COOKIE, hashToken } = await import("@/lib/data");
const { ipBucket } = await import("@/lib/ip");
const { RETRY_AFTER_SECONDS } = await import("@/lib/retry");
const { GET: privateLink } = await import("@/app/r/[token]/route");
const { POST: submit } = await import("@/app/api/submit/route");

const app = db.app as postgres.Sql;
// Outside the app's pool: holds locks and watches what the app's connections are doing.
const admin = postgres(process.env.DATABASE_URL!, { max: 3, onnotice: () => {} });

const CITY = 990301;
const ALIAS = "stall-test";
const profile = {
  city: { id: CITY, name: "Stallville", country: "US" },
  age: 25,
  star_sign: "Leo",
  listens: "Evening",
  joined_month: 3,
  joined_year: 2015,
  artist_a: "A",
  artist_b: "B",
};
const card = (submitKey: string) => ({ twin: profile, me: profile, alias: ALIAS, consent: true, isAdult: false, submitKey });
const newKey = () => crypto.randomUUID().replaceAll("-", "");

const buckets = new Set<string>();
function newVisitor(ip: string) {
  req.ip = ip;
  req.cookies = new Map();
  buckets.add(hashToken(ipBucket(ip)));
}

const post = (body: unknown) =>
  submit(
    new Request("http://localhost/api/submit", {
      method: "POST",
      headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
// A read the app makes on every private link: an unknown token redirects home, an outage answers 503.
const lookup = () =>
  privateLink(new Request("http://localhost/r/stall-probe-token"), {
    params: Promise.resolve({ token: "stall-probe-token" }),
  } as RouteContext<"/r/[token]">);
const cards = async () => (await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM users WHERE alias = ${ALIAS}`)[0].n;
// The app's statements still running or waiting on the server.
const appActive = async (where = admin`TRUE`) =>
  (
    await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE application_name = ${cfg.APP} AND state = 'active' AND ${where}`
  )[0].n;

async function until(check: () => Promise<boolean>, ms = 3_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** Locks the test city row, so saving a card stalls on its foreign-key check, mid-transaction. */
async function lockCity() {
  let release!: () => void;
  let locked!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const ready = new Promise<void>((r) => (locked = r));
  const done = admin.begin(async (tx) => {
    await tx`SELECT 1 FROM cities WHERE id = ${CITY} FOR UPDATE`;
    locked();
    await held;
  });
  await ready;
  return async () => {
    release();
    await done;
  };
}

describe("when the DB really stalls", { timeout: 15_000 }, () => {
  beforeAll(async () => {
    await admin`
      INSERT INTO cities (id, name, ascii_name, country, geog)
      VALUES (${CITY}, 'Stallville', 'Stallville', 'US', ST_MakePoint(0, 0)::geography)
      ON CONFLICT (id) DO NOTHING`;
  });
  afterAll(async () => {
    await admin`DELETE FROM users WHERE alias = ${ALIAS}`;
    await admin`DELETE FROM cities WHERE id = ${CITY}`;
    const keys = [...buckets].flatMap((b) => [`submit:${b}`, `submit:${b}:day`, `submit:try:${b}`]);
    if (keys.length) await admin`DELETE FROM rate_limits WHERE key IN ${admin(keys)}`;
    await app.end({ timeout: 1 });
    await admin.end({ timeout: 1 });
  });

  it("cancels a save stuck on a lock, rolls it back, and saves one card on retry", async () => {
    newVisitor("192.0.2.1");
    const key = newKey();
    const before = await cards();
    const unlock = await lockCity();
    try {
      const started = Date.now();
      const res = await post(card(key));
      expect(res.status).toBe(503);
      expect(res.headers.get("retry-after")).toBe(String(RETRY_AFTER_SECONDS));
      expect(Date.now() - started).toBeLessThan(5_000);
      // Cancelled on the server too, not just abandoned by the client, so it can't land later.
      expect(await appActive()).toBe(0);
    } finally {
      await unlock();
    }
    expect(await cards()).toBe(before);
    expect(req.cookies.has(SESSION_COOKIE)).toBe(false);

    const res = await post(card(key));
    expect(res.status).toBe(200);
    expect(await cards()).toBe(before + 1);
    expect(req.cookies.has(SESSION_COOKIE)).toBe(true);
  });

  it("fails a save as an outage when the DB drops its connection, then reconnects", async () => {
    newVisitor("192.0.2.2");
    const key = newKey();
    const before = await cards();
    const unlock = await lockCity();
    try {
      const pending = post(card(key));
      await until(async () => (await appActive(admin`wait_event_type = 'Lock'`)) > 0);
      // What a restart, failover or scale-to-zero does to open connections.
      await admin`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = ${cfg.APP}`;
      const res = await pending;
      expect(res.status).toBe(503);
    } finally {
      await unlock();
    }
    expect(await cards()).toBe(before);

    const res = await post(card(key));
    expect(res.status).toBe(200);
    expect(await cards()).toBe(before + 1);
  });

  it("turns queries away when every connection is busy, then answers once one frees up", async () => {
    let free!: () => void;
    const hold = new Promise<void>((r) => (free = r));
    let leased = 0;
    const busy = Array.from({ length: cfg.FAST.max }, () =>
      app.begin(async (tx) => {
        await tx`SELECT 1`;
        leased++;
        await hold;
      }),
    );
    try {
      await until(async () => leased === cfg.FAST.max);
      const started = Date.now();
      const res = await lookup();
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      free();
      await Promise.all(busy);
    }
    expect((await lookup()).status).toBe(307);
  });

  it("gives up on a server that accepts connections but never answers, then recovers", async () => {
    // Like a pooler that's stuck: the TCP connection opens, then nothing comes back.
    const sockets = new Set<net.Socket>();
    const server = net.createServer((s) => {
      sockets.add(s);
      s.on("error", () => {});
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as net.AddressInfo;
    const hung = postgres(`postgres://twin:twin@127.0.0.1:${port}/twin_test`, { ...DB_OPTIONS, ...cfg.FAST });
    db.current = hung;
    try {
      const started = Date.now();
      const res = await lookup();
      expect(res.status).toBe(503);
      expect(Date.now() - started).toBeLessThan(3_000);
      expect(sockets.size).toBeGreaterThan(0);
    } finally {
      db.current = app;
      await hung.end({ timeout: 0 });
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(r));
    }
    expect((await lookup()).status).toBe(307);
  });

});
