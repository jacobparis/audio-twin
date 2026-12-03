import Link from "next/link";
import { Suspense } from "react";
import { navigation } from "next/cache";
import type { Metadata } from "next";
import { NOINDEX } from "@/lib/seo";
import { deleteMe } from "../actions";
import { Avatar } from "@/components/Avatar";
import { CopyButton } from "@/components/CopyButton";
import { HasCardFlag } from "@/components/HasCardFlag";
import { ShareSearch } from "@/components/ShareSearch";
import { SupportCard } from "@/components/SupportCard";
import { currentUser, findCandidates, getProfiles, type Candidate } from "@/lib/data";
import { fmt, t, type Dict } from "@/lib/copy";

export const metadata: Metadata = { title: "My twin matches", robots: NOINDEX };

// Keeps the App Shell and link prefetches static, so a later change can't make every page view run this route again.
export const ensureStatic = "prefetch";

export default function MatchesPage() {
  return (
    <Suspense fallback={<HeaderSkeleton />}>
      <Matches />
    </Suspense>
  );
}

async function Matches() {
  // Everything below reads the session, so it waits for the click. Prefetches of /matches (the header
  // links to it from every page) are then served from static output instead of running this per page view.
  await navigation();
  const user = await currentUser();
  if (!user) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center gap-6 px-5 py-24 text-center">
        <h1 className="text-3xl font-black">{t.matches.noSearchTitle}</h1>
        <p className="text-muted">{t.matches.noSearchBody}</p>
        <Link href="/find" className="btn-primary">
          {t.landing.cta}
        </Link>
      </div>
    );
  }

  const [candidates, mine] = await Promise.all([findCandidates(user), getProfiles(user.id)]);
  const mutual = candidates.filter((c) => c.result.mutual);
  const possible = candidates.filter((c) => !c.result.mutual);
  const twinCardCity = mine?.twin.city?.name ?? null;

  const privateLink = (
    <section className="rounded-xl bg-elevated p-5 sm:p-6">
      <h2 className="text-lg font-bold">{t.matches.privateTitle}</h2>
      <p className="mt-1 max-w-xl text-sm text-muted">{t.matches.privateBody}</p>
      <div className="mt-4">
        <CopyButton path={`/r/${user.token}`} label={t.matches.copyPrivate} copiedLabel={t.matches.copied} />
      </div>
    </section>
  );

  return (
    <div className="flex flex-col">
      <HasCardFlag />
      {candidates.length === 0 ? (
        <div className="mx-auto w-full max-w-xl space-y-6 px-4 pb-6 pt-8 sm:px-5 sm:pt-12">
          <section className="rounded-2xl bg-gradient-to-br from-[#3b1d6e] via-[#7b2ff7] to-[#c23cc9] p-6 sm:p-8">
            <p aria-hidden className="text-4xl">✓</p>
            <h1 className="mt-3 text-3xl font-black tracking-tight sm:text-4xl">{t.matches.savedTitle}</h1>
            <p className="mt-2 text-lg">{t.matches.savedBody}</p>
            <p className="mt-4 text-sm text-white/85">{t.matches.savedHint}</p>
            <div className="mt-6">
              <ShareSearch twinCardCity={twinCardCity} />
            </div>
          </section>
          {privateLink}
          <SupportCard />
        </div>
      ) : (
        <>
          <header className="bg-gradient-to-b from-[#3b1d6e] to-base px-4 pb-8 pt-10 sm:px-10 sm:pt-12">
            <div className="mx-auto flex max-w-5xl flex-col gap-6 sm:flex-row sm:items-end">
              <div className="flex h-36 w-36 shrink-0 items-center justify-center rounded-md bg-gradient-to-br from-[#7b2ff7] to-[#1ed760] shadow-2xl sm:h-44 sm:w-44">
                <span className="text-7xl font-black">{candidates.length}</span>
              </div>
              <div className="min-w-0">
                <p className="text-sm font-bold">{t.matches.playlist}</p>
                <h1 className="my-2 text-5xl font-black tracking-tight sm:text-7xl">{t.matches.title}</h1>
                <p className="text-sm text-muted">
                  <span className="font-bold text-white">{user.alias}</span> ·{" "}
                  {fmt(t.matches.summary, { mutual: mutual.length, possible: possible.length, city: twinCardCity ?? "—" })}
                </p>
              </div>
            </div>
          </header>
          <div className="mx-auto w-full max-w-5xl space-y-8 px-4 sm:px-10">
            <div className="pt-2">
              <ShareSearch twinCardCity={twinCardCity} variant="ghost" />
            </div>
            {mutual.length > 0 && <Section t={t} title={t.matches.mutual} items={mutual} offset={0} />}
            {possible.length > 0 && <Section t={t} title={t.matches.possible} items={possible} offset={mutual.length} />}
            {privateLink}
            <SupportCard />
          </div>
        </>
      )}

      <div className="mx-auto mt-6 flex w-full max-w-5xl flex-wrap gap-6 border-t border-white/10 px-4 pt-6 text-sm text-muted sm:px-10">
        <Link href="/find" className="rounded hover:text-white">
          {t.matches.edit}
        </Link>
        <form action={deleteMe}>
          <button className="rounded hover:text-danger">{t.matches.delete}</button>
        </form>
      </div>
    </div>
  );
}

function Section({ t, title, items, offset }: { t: Dict; title: string; items: Candidate[]; offset: number }) {
  return (
    <section>
      <h2 className="mb-2 text-2xl font-bold">{title}</h2>
      <div className="grid grid-cols-[2rem_1fr_auto] gap-x-4 border-b border-white/10 px-3 pb-2 text-xs uppercase tracking-wider text-muted sm:grid-cols-[2rem_1fr_1fr_auto]">
        <span>#</span>
        <span>{t.matches.colListener}</span>
        <span className="hidden sm:block">{t.matches.colMatching}</span>
        <span>{t.matches.colScore}</span>
      </div>
      <ol className="mt-2">
        {items.map((c, i) => {
          const hits = [...c.result.connection, ...c.result.mineToThem.fields, ...c.result.theirsToMe.fields]
            .filter((f) => f.ok)
            .map((f) => t.detail.fields[f.key] ?? f.key);
          const tags = [...new Set(hits)].slice(0, 4);
          const km = c.result.mineToThem.distanceKm ?? c.result.theirsToMe.distanceKm;
          return (
            <li key={c.id}>
              <Link
                href={`/matches/${c.id}`}
                className="group grid grid-cols-[2rem_1fr_auto] items-center gap-x-4 rounded-md px-3 py-2 hover:bg-white/10 sm:grid-cols-[2rem_1fr_1fr_auto]"
              >
                <span className="text-muted group-hover:hidden">{offset + i + 1}</span>
                <span aria-hidden className="hidden text-accent group-hover:inline">▶</span>
                <span className="flex min-w-0 items-center gap-3">
                  <Avatar name={c.alias} size={44} />
                  <span className="min-w-0">
                    <span className={`block truncate font-semibold ${c.result.mutual ? "text-accent" : ""}`}>{c.alias}</span>
                    <span className="block truncate text-sm text-muted">
                      {c.me.city?.name}
                      {km != null && ` · ${fmt(t.matches.km, { km: Math.round(km) })}`}
                    </span>
                  </span>
                </span>
                <span className="hidden flex-wrap gap-1 sm:flex">
                  {tags.map((tag) => (
                    <span key={tag} className="rounded-full bg-white/10 px-2 py-0.5 text-xs">
                      {tag}
                    </span>
                  ))}
                </span>
                <span className="text-right">
                  <span className="block font-bold">{Math.round(c.result.ratio * 100)}%</span>
                  <span className="block text-xs text-muted">
                    {fmt(t.matches.fieldsCount, { a: c.result.matched, b: c.result.compared })}
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function HeaderSkeleton() {
  return (
    <div className="bg-gradient-to-b from-[#3b1d6e] to-base px-5 pb-8 pt-12 sm:px-10">
      <div className="mx-auto flex max-w-5xl items-end gap-6">
        <div className="h-36 w-36 animate-pulse rounded-md bg-white/10 sm:h-44 sm:w-44" />
        <div className="h-16 w-56 animate-pulse rounded bg-white/10" />
      </div>
    </div>
  );
}
