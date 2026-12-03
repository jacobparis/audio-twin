"use client";

import { useEffect, useState } from "react";
import { FindFlow } from "./FindFlow";
import { OutageNotice } from "@/components/OutageNotice";
import { SESSION_FLAG } from "@/lib/session-flag";
import type { Submission } from "@/lib/types";

type Saved = Omit<Submission, "consent">;
type State = { kind: "loading" } | { kind: "ready"; initial?: Saved } | { kind: "failed"; error: Error };

/**
 * /find is static, so it can't read the session on the server. A browser that has a saved card
 * (SESSION_FLAG) fetches it once and prefills the form; everyone else gets the empty form at once.
 */
export function FindLoader({ skeleton }: { skeleton: React.ReactNode }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!document.cookie.split("; ").includes(`${SESSION_FLAG}=1`)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reading a browser cookie after hydration
      setState({ kind: "ready" });
      return;
    }
    const ctrl = new AbortController();
    fetch("/api/me", { signal: ctrl.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`saved card ${res.status}`);
        const saved = (await res.json()) as Saved | null;
        setState({ kind: "ready", initial: saved ?? undefined });
      })
      .catch((error: Error) => {
        if (!ctrl.signal.aborted) setState({ kind: "failed", error });
      });
    return () => ctrl.abort();
  }, [attempt]);

  if (state.kind === "loading") return skeleton;
  if (state.kind === "failed")
    return (
      <OutageNotice
        error={state.error}
        retry={() => {
          setState({ kind: "loading" });
          setAttempt((n) => n + 1);
        }}
      />
    );
  return <FindFlow initial={state.initial} />;
}
