import { afterEach, describe, expect, it, vi } from "vitest";
import { RETRY_AFTER_SECONDS, jitter, retryAfterSeconds } from "@/lib/retry";

// Simulates the DB being unreachable for the routes under test. Everything else uses the real modules.
const down = vi.hoisted(() => ({ on: false, bug: false }));
vi.mock("@/lib/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/db")>();
  const sql = new Proxy(real.sql, {
    apply(target, self, args) {
      if (down.on) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
      // A bug rather than an outage: Postgres rejecting the query itself.
      if (down.bug) throw Object.assign(new Error('syntax error at or near "FROM"'), { code: "42601" });
      return Reflect.apply(target, self, args);
    },
  });
  return { sql };
});
vi.mock("@/lib/submit", () => ({
  submitProfiles: vi.fn(async () => {
    throw Object.assign(new Error("write CONNECT_TIMEOUT"), { code: "CONNECT_TIMEOUT" });
  }),
}));
vi.spyOn(console, "error").mockImplementation(() => {});

const { GET: privateLink } = await import("@/app/r/[token]/route");
const { POST: submit } = await import("@/app/api/submit/route");

afterEach(() => {
  down.on = false;
  down.bug = false;
});

describe("retry spacing", () => {
  it("reads Retry-After seconds and falls back when it's missing or not a number", () => {
    expect(retryAfterSeconds("7")).toBe(7);
    expect(retryAfterSeconds(null)).toBe(RETRY_AFTER_SECONDS);
    expect(retryAfterSeconds("Wed, 21 Oct 2026 07:28:00 GMT", 5)).toBe(5);
    expect(retryAfterSeconds("0", 5)).toBe(5);
    expect(retryAfterSeconds("99999")).toBe(120);
  });

  it("stretches waits by up to 50% so clients don't retry in lockstep", () => {
    expect(jitter(10, 0)).toBe(10);
    expect(jitter(10, 0.999)).toBe(15);
    expect(jitter(10, 0.5)).toBe(13);
  });
});

describe("when the DB is down", () => {
  it("a private link that can't be checked answers 503 instead of redirecting home like an invalid one", async () => {
    down.on = true;
    const token = "Zk3QpR7uSECRETtoken000";
    const res = await privateLink(new Request(`http://localhost/r/${token}`), {
      params: Promise.resolve({ token }),
    } as RouteContext<"/r/[token]">);
    expect(res.status).toBe(503);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("retry-after")).toBe(String(RETRY_AFTER_SECONDS));
    const body = await res.text();
    expect(body).not.toContain(token);
  });

  it("a private link lookup that fails for a reason other than an outage answers 500, without Retry-After", async () => {
    down.bug = true;
    const token = "Zk3QpR7uSECRETtoken000";
    const res = await privateLink(new Request(`http://localhost/r/${token}`), {
      params: Promise.resolve({ token }),
    } as RouteContext<"/r/[token]">);
    expect(res.status).toBe(500);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("retry-after")).toBeNull();
    const body = await res.text();
    expect(body).not.toContain(token);
    expect(body).not.toContain("database");
  });

  it("submit answers 503 with Retry-After instead of an empty 500", async () => {
    const res = await submit(
      new Request("http://localhost/api/submit", {
        method: "POST",
        headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "unavailable" });
    expect(res.headers.get("retry-after")).toBe(String(RETRY_AFTER_SECONDS));
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
});
