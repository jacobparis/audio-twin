"use client";

import { useEffect } from "react";
import { SESSION_FLAG } from "@/lib/session-flag";

/**
 * Sets SESSION_FLAG for people whose session predates it, so the static /find still prefills their
 * card. Rendered only where the server has just confirmed there is a session.
 */
export function HasCardFlag() {
  useEffect(() => {
    if (document.cookie.split("; ").includes(`${SESSION_FLAG}=1`)) return;
    const secure = location.protocol === "https:" ? "; secure" : "";
    document.cookie = `${SESSION_FLAG}=1; max-age=${60 * 60 * 24 * 365}; path=/; samesite=lax${secure}`;
  }, []);
  return null;
}
