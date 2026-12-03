import type { Metadata } from "next";
import Link from "next/link";
import { HOME_DESCRIPTION, HOME_TITLE } from "@/lib/seo";
import { Suspense } from "react";
import { cacheLife } from "next/cache";
import { CampaignRef } from "@/components/CampaignRef";
import { countPerfectPairs, countSearchers } from "@/lib/data";
import { fmt, t, type Dict } from "@/lib/copy";

export const metadata: Metadata = {
  title: { absolute: HOME_TITLE },
  description: HOME_DESCRIPTION,
  // Campaign visits (/?ref=…) keep attribution client-side but declare the clean URL.
  alternates: { canonical: "/" },
  openGraph: { url: "/", title: HOME_TITLE, description: HOME_DESCRIPTION, siteName: "Audio Twin", type: "website" },
};

const STEP_COLORS = ["from-[#1e3264] to-[#2d46b9]", "from-[#0d73ec] to-[#1ed760]", "from-[#e13300] to-[#f59b23]"];

export default function Home() {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-16 px-4 pb-16 pt-4 sm:px-5 sm:pt-6">
      <Suspense>
        <CampaignRef />
      </Suspense>
      <section className="relative isolate overflow-hidden rounded-3xl bg-gradient-to-br from-[#7b2ff7] via-[#c23cc9] to-[#ff6a3d] px-5 py-14 sm:px-12 sm:py-24">
        <div className="pointer-events-none absolute -right-20 -top-20 -z-10 h-80 w-80 rounded-full bg-accent/40 blur-3xl" />
        <p className="text-sm font-bold uppercase tracking-[0.2em] text-white/85">{t.landing.eyebrow}</p>
        <h1 className="mt-3 max-w-2xl text-5xl font-black leading-[0.95] tracking-tight sm:text-7xl">{t.landing.title}</h1>
        <p className="mt-6 max-w-lg text-lg text-white/95">{t.landing.subtitle}</p>
        <div className="mt-10 flex flex-wrap items-center gap-x-4 gap-y-3">
          <Link href="/find" className="btn-primary text-lg">
            {t.landing.cta}
          </Link>
          <span className="flex items-center gap-2 text-sm font-semibold text-white">
            <span aria-hidden>✓</span>
            {t.landing.noLogin}
          </span>
        </div>
        <Suspense fallback={<p className="mt-4 h-5" />}>
          <Counter t={t} />
        </Suspense>
        <Suspense>
          <PerfectCounter t={t} />
        </Suspense>
      </section>

      <section>
        <h2 className="mb-6 text-2xl font-bold">{t.landing.howTitle}</h2>
        <ol className="grid gap-4 sm:grid-cols-3">
          {t.landing.steps.map((s, i) => (
            <li key={i} className={`rounded-xl bg-gradient-to-br ${STEP_COLORS[i]} p-6`}>
              <p className="text-4xl font-black text-white/50">{String(i + 1).padStart(2, "0")}</p>
              <p className="mt-6 text-xl font-bold">{s.t}</p>
              <p className="mt-2 text-sm text-white/90">{s.d}</p>
            </li>
          ))}
        </ol>
        <Link href="/how-it-works" prefetch={false} className="mt-4 inline-block rounded text-sm font-bold text-muted hover:text-white">
          {t.landing.howMore}
        </Link>
      </section>

      <section className="rounded-xl bg-elevated p-6 sm:p-8">
        <h2 className="text-xl font-bold">{t.landing.trollTitle}</h2>
        <p className="mt-2 max-w-2xl text-muted">{t.landing.trollBody}</p>
      </section>
    </div>
  );
}

// Cached so the most-visited page never waits on the database.
async function cachedCount() {
  "use cache";
  cacheLife("minutes");
  return countSearchers();
}

async function cachedPerfectCount() {
  "use cache";
  cacheLife("minutes");
  return countPerfectPairs();
}

// Unlike the searcher count, this shows from the first pair on: each one is a story.
async function PerfectCounter({ t }: { t: Dict }) {
  const n = await cachedPerfectCount();
  if (n < 1) return null;
  return (
    <p className="mt-2 text-sm font-semibold text-white/90">
      <span aria-hidden className="mr-2">
        ✨
      </span>
      {n === 1 ? t.landing.perfectOne : fmt(t.landing.perfectMany, { n: n.toLocaleString() })}
    </p>
  );
}

async function Counter({ t }: { t: Dict }) {
  const n = await cachedCount();
  if (n < 5) return <p className="mt-4 h-5" />;
  return (
    <p className="mt-4 text-sm font-semibold text-white/90">
      <span className="mr-2 inline-block h-2 w-2 animate-pulse rounded-full bg-accent" />
      {fmt(t.landing.searching, { n: n.toLocaleString() })}
    </p>
  );
}
