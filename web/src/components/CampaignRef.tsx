"use client";

import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { CAMPAIGN_COOKIE, normalizeCampaign } from "@/lib/campaigns";

/**
 * Remembers a campaign link's `ref` for 30 days, so a card submitted later is attributed to it.
 * Set in the browser rather than by a server call, so a landing visit runs no function. The server
 * re-validates the value against the allowlist when the card is saved.
 */
export function CampaignRef() {
  const ref = useSearchParams().get("ref");
  useEffect(() => {
    if (!ref) return;
    const secure = location.protocol === "https:" ? "; secure" : "";
    document.cookie = `${CAMPAIGN_COOKIE}=${normalizeCampaign(ref.slice(0, 64))}; max-age=${60 * 60 * 24 * 30}; path=/; samesite=lax${secure}`;
  }, [ref]);
  return null;
}
