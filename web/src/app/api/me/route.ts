import { connection } from "next/server";
import { currentUser, getProfiles } from "@/lib/data";
import { RETRY_AFTER_SECONDS, isOutage } from "@/lib/retry";

const NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * The saved card, for prefilling the static /find page. The page only calls this when the
 * SESSION_FLAG_COOKIE says there is a card, so first-time visitors never run a function here.
 */
export async function GET() {
  // Per request, never prerendered. Outside the try, so the build's prerender bail-out isn't caught as an error.
  await connection();
  try {
    const user = await currentUser();
    const profiles = user ? await getProfiles(user.id) : null;
    if (!user || !profiles) return Response.json(null, { headers: NO_STORE });
    return Response.json(
      { ...profiles, alias: user.alias, contact: user.contact, isAdult: user.is_adult },
      { headers: NO_STORE },
    );
  } catch (err) {
    console.error("saved card lookup failed", err);
    if (!isOutage(err)) return Response.json({ error: "generic" }, { status: 500, headers: NO_STORE });
    return Response.json(
      { error: "unavailable" },
      { status: 503, headers: { ...NO_STORE, "Retry-After": String(RETRY_AFTER_SECONDS) } },
    );
  }
}
