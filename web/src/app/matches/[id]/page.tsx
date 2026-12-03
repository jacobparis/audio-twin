import Link from "next/link";
import { Suspense } from "react";
import { navigation } from "next/cache";
import { notFound } from "next/navigation";
import { confirmTwin } from "../../actions";
import { Avatar } from "@/components/Avatar";
import { currentUser, findCandidates, getConfirmations, getUserById } from "@/lib/data";
import { fieldDetail } from "@/lib/format";
import { fmt, t, type Dict } from "@/lib/copy";
import type { Direction, FieldResult } from "@/lib/match";
import type { Metadata } from "next";
import { NOINDEX } from "@/lib/seo";

export const metadata: Metadata = { title: "Match", robots: NOINDEX };

export const ensureStatic = "prefetch";

export default function MatchPage(props: PageProps<"/matches/[id]">) {
  return (
    <Suspense fallback={<div className="h-64 animate-pulse bg-gradient-to-b from-[#14532d] to-base" />}>
      <Match params={props.params} />
    </Suspense>
  );
}

async function Match({ params }: { params: Promise<{ id: string }> }) {
  // Reads the session: waits for the click, so the links on /matches prefetch static output.
  await navigation();
  const { id } = await params;
  const user = await currentUser();
  if (!user) notFound();

  const candidate = (await findCandidates(user)).find((c) => c.id === id);
  if (!candidate) notFound();

  const [{ iConfirmed, theyConfirmed }, other] = await Promise.all([getConfirmations(user.id, id), getUserById(id)]);
  const r = candidate.result;
  const both = iConfirmed && theyConfirmed;
  const tw = candidate.twin;

  return (
    <div className="flex flex-col">
      <header className="bg-gradient-to-b from-[#14532d] to-base px-4 pb-8 pt-10 sm:px-10 sm:pt-12">
        <div className="mx-auto flex max-w-3xl flex-col gap-6 sm:flex-row sm:items-end">
          <Avatar name={candidate.alias} size={144} />
          <div className="min-w-0">
            <p className="text-sm font-bold">{r.mutual ? t.detail.mutualMatch : t.detail.possibleTwin}</p>
            <h1 className="my-2 break-words text-5xl font-black tracking-tight sm:text-6xl">{candidate.alias}</h1>
            <p className="text-sm text-muted">
              <span className="font-bold text-white">{fmt(t.detail.matchPct, { p: Math.round(r.ratio * 100) })}</span> ·{" "}
              {fmt(t.detail.agree, { a: r.matched, b: r.compared })}
            </p>
          </div>
        </div>
      </header>

      <div className="mx-auto w-full max-w-3xl space-y-6 px-4 sm:px-10">
        <Block t={t} title={t.detail.connected} subtitle={t.detail.connectedSub} fields={r.connection} />
        <DirectionBlock t={t} title={t.detail.mineVsThem} d={r.mineToThem} />
        <DirectionBlock t={t} title={t.detail.theirsVsMe} d={r.theirsToMe} />

        {tw.gifted_song && (
          <section className="rounded-xl bg-gradient-to-br from-[#9a3412] to-[#ea580c] p-6">
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-white/85">{t.detail.realTest}</p>
            <p className="mt-2 text-lg">
              {tw.gifted_plays ? fmt(t.detail.realTestBody, { n: tw.gifted_plays }) : t.detail.realTestBodyNoCount}
            </p>
            <p className="mt-3 break-words text-2xl font-black">{tw.gifted_song}</p>
            {tw.gifted_artist && <p className="text-white/90">{tw.gifted_artist}</p>}
          </section>
        )}

        <section className="rounded-xl bg-elevated p-6">
          {both ? (
            <Reveal t={t} contact={other?.contact ?? null} theyAdult={!!other?.is_adult} meAdult={user.is_adult} />
          ) : iConfirmed ? (
            <p className="text-lg">
              <span className="font-bold text-accent">{t.detail.youConfirmed}</span>{" "}
              {fmt(t.detail.waiting, { name: candidate.alias })}
            </p>
          ) : (
            <form action={confirmTwin.bind(null, id)} className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="text-lg font-bold">{t.detail.isThis}</p>
                <p className="text-sm text-muted">
                  {theyConfirmed ? `${t.detail.theyAlready} ` : ""}
                  {t.detail.unlockNote}
                </p>
              </div>
              <button className="btn-primary">{t.detail.confirmBtn}</button>
            </form>
          )}
        </section>

        <Link href="/matches" className="inline-block rounded text-sm font-bold text-muted hover:text-white">
          {t.detail.back}
        </Link>
      </div>
    </div>
  );
}

function Reveal({ t, contact, theyAdult, meAdult }: { t: Dict; contact: string | null; theyAdult: boolean; meAdult: boolean }) {
  if (!meAdult || !theyAdult) {
    return (
      <p className="text-lg">
        <span className="font-bold text-accent">{t.detail.itsMatch}</span> {t.detail.adultOnly}
      </p>
    );
  }
  return (
    <div className="animate-[fadeIn_.5s_ease-out] text-center">
      <p className="text-sm font-bold uppercase tracking-[0.2em] text-accent">{t.detail.confirmed}</p>
      <p className="mt-3 break-words text-3xl font-black">{contact ?? t.detail.noContact}</p>
      <p className="mt-2 text-sm text-muted">{t.detail.sayHi}</p>
    </div>
  );
}

function DirectionBlock({ t, title, d }: { t: Dict; title: string; d: Direction }) {
  const location: FieldResult = {
    key: "loc",
    weight: 0,
    ok: d.inRadius,
    detail: d.distanceKm != null ? fmt(t.detail.kmAway, { km: Math.round(d.distanceKm) }) : undefined,
  };
  return <Block t={t} title={title} fields={[location, ...d.fields]} />;
}

function Block({ t, title, subtitle, fields }: { t: Dict; title: string; subtitle?: string; fields: FieldResult[] }) {
  return (
    <section>
      <h2 className="text-xl font-bold">{title}</h2>
      {subtitle && <p className="text-sm text-muted">{subtitle}</p>}
      {fields.length === 0 ? (
        <p className="mt-3 text-sm text-muted">{t.detail.nothing}</p>
      ) : (
        <ul className="mt-3 divide-y divide-white/5 rounded-xl bg-elevated">
          {fields.map((f) => (
            <li key={f.key} className="flex items-center justify-between gap-4 px-4 py-3">
              <span className="flex items-center gap-3">
                <span
                  aria-hidden
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-black ${
                    f.ok ? "bg-accent text-black" : "bg-danger/20 text-danger"
                  }`}
                >
                  {f.ok ? "✓" : "✕"}
                </span>
                <span className="font-semibold">{t.detail.fields[f.key] ?? f.key}</span>
              </span>
              {/* values are only revealed when they match, so nobody can fish for answers */}
              <span className="truncate text-sm text-muted">{f.ok ? fieldDetail(t, f) : t.detail.noMatch}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
