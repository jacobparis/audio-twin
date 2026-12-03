import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { t } from "@/lib/copy";
import { SESSION_COOKIE, SESSION_FLAG_COOKIE, hashToken } from "@/lib/data";
import { RETRY_AFTER_SECONDS, isOutage } from "@/lib/retry";

const NOINDEX_HEADERS = { "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

export async function GET(req: Request, ctx: RouteContext<"/r/[token]">) {
  const { token } = await ctx.params;
  let user;
  try {
    [user] = await sql`SELECT id FROM users WHERE token_hash = ${hashToken(token)}`;
  } catch (err) {
    // Not a redirect to /, which is what an invalid link gets: this link may well be valid, but it
    // can't be checked, so the page doesn't say either way.
    console.error("private link lookup failed", err);
    // Anything else (a bug, a bad query) fails the same way on every retry, so it isn't an outage.
    if (!isOutage(err)) return errorPage(500, t.outage.title, t.outage.body);
    return errorPage(503, t.outage.linkTitle, t.outage.linkBody, { "Retry-After": String(RETRY_AFTER_SECONDS) });
  }
  if (!user) return NextResponse.redirect(new URL("/", req.url), { status: 307, headers: NOINDEX_HEADERS });

  const res = NextResponse.redirect(new URL("/matches", req.url), { status: 307, headers: NOINDEX_HEADERS });
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 24 * 365,
    path: "/",
  });
  // Lets the static /find know there's a saved card to load (see lib/session-flag.ts).
  res.cookies.set(SESSION_FLAG_COOKIE, "1", {
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 24 * 365,
    path: "/",
  });
  return res;
}

// A route handler can't render error.tsx, so this is a small standalone page in the site's colours.
// Only static copy goes in it: never the token.
function errorPage(status: number, title: string, body: string, headers: Record<string, string> = {}) {
  const o = t.outage;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#121212;color:#fff;font-family:system-ui,sans-serif;padding:16px;box-sizing:border-box}
main{max-width:32rem;border-radius:16px;padding:28px;background:linear-gradient(135deg,#3b1d6e,#7b2ff7,#c23cc9)}
h1{margin:0 0 12px;font-size:1.75rem;font-weight:900;letter-spacing:-.02em}
p{margin:0 0 24px;font-size:1.05rem;line-height:1.5}
a{display:inline-block;margin-right:12px;padding:12px 28px;border-radius:999px;font-weight:700;text-decoration:none}
.p{background:#1ed760;color:#000}.g{color:#fff;box-shadow:inset 0 0 0 1px rgba(255,255,255,.4)}
</style></head>
<body><main role="alert"><h1>${esc(title)}</h1><p>${esc(body)}</p>
<a class="p" href="">${esc(o.retry)}</a><a class="g" href="/">${esc(o.home)}</a></main></body></html>`;
  return new Response(html, {
    status,
    headers: { ...NOINDEX_HEADERS, ...headers, "Content-Type": "text/html; charset=utf-8" },
  });
}

// Copy is plain text, as it is everywhere JSX renders it, so it's escaped here too.
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
