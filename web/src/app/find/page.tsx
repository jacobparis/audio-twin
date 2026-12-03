import type { Metadata } from "next";
import { FindLoader } from "./FindLoader";

export const metadata: Metadata = { title: "Find my Audio Twin" };

// Fully static, so a visit or a prefetch is served from the CDN without running a function. A saved
// card is loaded in the browser instead (FindLoader), only for people who have one.
export const ensureStatic = "navigation";

export default function FindPage() {
  return <FindLoader skeleton={<FormSkeleton />} />;
}

// Not an interactive form: it's replaced once the saved card (if any) is known, and anything typed
// into it would be wiped.
function FormSkeleton() {
  return (
    <div className="mx-auto w-full max-w-xl px-4 pt-4 sm:px-5 sm:pt-6" aria-busy="true">
      <div className="h-80 animate-pulse rounded-2xl bg-gradient-to-br from-[#7b2ff7]/40 to-[#c23cc9]/40" />
    </div>
  );
}
