"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { CityPicker } from "@/components/CityPicker";
import { ChipField, Field, Label, Num, Text } from "@/components/inputs";
import { fmt, t, type Dict } from "@/lib/copy";
import { DRAFT_VERSION, parseDraft, type Draft } from "@/lib/draft";
import { RETRY_AFTER_SECONDS, jitter, retryAfterSeconds } from "@/lib/retry";
import { LISTENING_AGES, LISTEN_TIMES, STAR_SIGNS, emptyProfile, type Profile, type Submission } from "@/lib/types";
import { ME_MIN, TWIN_REQUIRED, meFilledCount, type SubmitError } from "@/lib/validate";

const YEARS = Array.from({ length: new Date().getFullYear() - 2007 }, (_, i) => new Date().getFullYear() - i);

type TwinKey = (typeof TWIN_REQUIRED)[number];

// Unsaved answers survive a reload or a crashed page in this tab. sessionStorage is cleared when the
// tab closes. The contact field and consent are deliberately left out. submitKey is kept so a retry after
// a reload still matches a save whose response was lost.
const DRAFT_KEY = "find-draft";

function readDraft(): Draft | null {
  try {
    return parseDraft(sessionStorage.getItem(DRAFT_KEY));
  } catch {
    return null;
  }
}

function clearDraft() {
  try {
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {}
}

// No fetch timeout by default. Longer than the server's save deadline (SAVE_DEADLINE_MS, 20s), which
// rolls back a save that isn't done in time, so a save the form gave up on rarely lands.
const SUBMIT_TIMEOUT_MS = 30_000;
// Matches the new-card limit's one-minute window (SUBMIT_WINDOW_SEC in submit.ts).
const RATE_LIMIT_COOLDOWN_SECONDS = 60;

// AbortSignal.timeout is missing before Safari 16 (iOS 15 devices), where calling it would throw.
function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), ms);
  return ctrl.signal;
}

// Identifies this card's save across retries, so one whose response was lost isn't saved twice.
const newSubmitKey = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, "0")).join("");

type Step = {
  eyebrow: string;
  title: string;
  bg: string;
  missing: () => string[];
  body: ReactNode;
};

function errorText(t: Dict, e: SubmitError) {
  if (e.error === "twin_missing") {
    return fmt(t.find.errors.twin_missing, { list: e.fields.map((f) => t.find.fields[f]).join(", ") });
  }
  return t.find.errors[e.error];
}

export function FindFlow({ initial }: { initial?: Omit<Submission, "consent"> }) {
  const L = t.find.labels;
  const [twin, setTwin] = useState<Profile>(initial?.twin ?? emptyProfile);
  const [me, setMe] = useState<Profile>(initial?.me ?? emptyProfile);
  const [alias, setAlias] = useState(initial?.alias ?? "");
  const [contact, setContact] = useState(initial?.contact ?? "");
  const [isAdult, setIsAdult] = useState(initial?.isAdult ?? false);
  const [consent, setConsent] = useState(false);
  // -1 is the intro; editing an existing card skips it
  const [step, setStep] = useState(initial ? 0 : -1);
  const [showErrors, setShowErrors] = useState(false);
  const [error, setError] = useState<SubmitError | "generic" | "unavailable" | null>(null);
  const [pending, startTransition] = useTransition();
  // Seconds until Submit unlocks after an outage error. Retries are manual and spaced out.
  const [cooldown, setCooldown] = useState(0);
  const [restored, setRestored] = useState(false);
  const [submitKey, setSubmitKey] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);

  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [step]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [cooldown]);

  // Restored after mount, not in useState, so the server and first client render match.
  useEffect(() => {
    if (initial) return;
    const d = readDraft();
    if (!d) return;
    /* eslint-disable react-hooks/set-state-in-effect -- reading browser storage after hydration */
    setTwin(d.twin);
    setMe(d.me);
    setAlias(d.alias);
    setIsAdult(d.isAdult);
    setStep(d.step);
    setSubmitKey(d.submitKey);
    setRestored(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [initial]);

  useEffect(() => {
    if (initial || step < 0) return;
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ v: DRAFT_VERSION, twin, me, alias, isAdult, step, submitKey } satisfies Draft));
    } catch {}
  }, [initial, twin, me, alias, isAdult, step, submitKey]);

  function startOver() {
    clearDraft();
    setTwin(emptyProfile);
    setMe(emptyProfile);
    setAlias("");
    setContact("");
    setIsAdult(false);
    setConsent(false);
    setCooldown(0);
    setError(null);
    setShowErrors(false);
    setRestored(false);
    setSubmitKey(null);
    setStep(0);
  }

  const tw = <K extends keyof Profile>(k: K) => (v: Profile[K]) => setTwin((p) => ({ ...p, [k]: v }));
  const m = <K extends keyof Profile>(k: K) => (v: Profile[K]) => setMe((p) => ({ ...p, [k]: v }));
  const needTwin = (keys: TwinKey[]) => keys.filter((k) => twin[k] == null).map((k) => t.find.fields[k]);
  const signLabel = (v: (typeof STAR_SIGNS)[number]) => t.options.signs[v];
  const listenLabel = (v: (typeof LISTEN_TIMES)[number]) => t.options.listens[v];

  const steps: Step[] = [
    {
      eyebrow: t.find.eyebrowTwin,
      title: t.find.titles.profile,
      bg: "from-[#5b21b6] via-[#9333ea] to-[#db2777]",
      missing: () => needTwin(["city", "age", "star_sign", "listens", "joined_month", "joined_year"]),
      body: (
        <>
          <Field label={L.twinCity} hint={L.twinCityHint} req="required">
            <CityPicker value={twin.city} onChange={tw("city")} placeholder={L.cityPlaceholder} required />
          </Field>
          <Field label={L.age} req="required">
            <Num value={twin.age} onChange={tw("age")} placeholder="24" min={10} max={100} required />
          </Field>
          <ChipField label={L.sign} req="required" options={STAR_SIGNS} value={twin.star_sign} onChange={tw("star_sign")} render={signLabel} />
          <ChipField label={L.listens} req="required" options={LISTEN_TIMES} value={twin.listens} onChange={tw("listens")} render={listenLabel} />
          <JoinedPicker t={t} label={L.joined} p={twin} set={setTwin} monthReq="required" yearReq="required" />
        </>
      ),
    },
    {
      eyebrow: t.find.eyebrowTwin,
      title: t.find.titles.connection,
      bg: "from-[#065f46] via-[#059669] to-[#1ed760]",
      missing: () => needTwin(["artist_a", "artist_b"]),
      body: (
        <>
          <p className="text-sm text-white/85">{L.connectionHint}</p>
          <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2">
            <Field label={L.hopFrom} req="required">
              <Text value={twin.artist_a} onChange={tw("artist_a")} placeholder={L.artist} required />
            </Field>
            <span aria-hidden className="pb-3 text-xl font-black">→</span>
            <Field label={L.hopTo} req="required">
              <Text value={twin.artist_b} onChange={tw("artist_b")} placeholder={L.artist} required />
            </Field>
          </div>
          <Field label={L.sharedArtists} hint={L.sharedArtistsHint} req="optional">
            <Num value={twin.shared_artists} onChange={tw("shared_artists")} placeholder="13" min={1} max={100} />
          </Field>
          <ChipField
            label={L.listeningAge}
            req="optional"
            options={LISTENING_AGES}
            value={twin.listening_age}
            onChange={tw("listening_age")}
            render={(v) => v}
          />
          <p className="pt-2 text-sm font-semibold text-white/85">{L.playedLine}</p>
          <Field label={L.song} req="optional">
            <Text value={twin.song} onChange={tw("song")} placeholder={L.songTitle} />
          </Field>
          <Field label={L.by} req="optional">
            <Text value={twin.song_artist} onChange={tw("song_artist")} placeholder={L.artist} />
          </Field>
          <Field label={L.moreThan} req="optional">
            <Num value={twin.play_threshold} onChange={tw("play_threshold")} placeholder="50" min={1} />
          </Field>
          <Field label={L.genre} req="optional">
            <Text value={twin.genre} onChange={tw("genre")} placeholder={L.genrePlaceholder} />
          </Field>
        </>
      ),
    },
    {
      eyebrow: t.find.eyebrowTwin,
      title: t.find.titles.library,
      bg: "from-[#9a3412] via-[#ea580c] to-[#facc15]",
      missing: () => [],
      body: (
        <>
          <p className="text-sm text-white/90">{L.giftedIntro}</p>
          <Field label={L.giftedSong} req="optional">
            <Text value={twin.gifted_song} onChange={tw("gifted_song")} placeholder={L.songTitle} />
          </Field>
          <Field label={L.by} req="optional">
            <Text value={twin.gifted_artist} onChange={tw("gifted_artist")} placeholder={L.artist} />
          </Field>
          <Field label={L.giftedPlays} req="optional">
            <Num value={twin.gifted_plays} onChange={tw("gifted_plays")} placeholder="137" min={1} />
          </Field>
        </>
      ),
    },
    {
      eyebrow: t.find.eyebrowMe,
      title: t.find.titles.me,
      bg: "from-[#1e3a8a] via-[#2563eb] to-[#06b6d4]",
      missing: () => {
        const short = ME_MIN - meFilledCount(me);
        return [
          ...(me.city ? [] : [t.find.meMissingCity]),
          ...(short > 0 ? [fmt(t.find.meMissingMore, { n: short })] : []),
        ];
      },
      body: (
        <>
          <p className="text-sm text-white/90">{L.meIntro}</p>
          <Field label={L.meCity} hint={L.meCityHint} req="required">
            <CityPicker value={me.city} onChange={m("city")} placeholder={L.townPlaceholder} required />
          </Field>
          <Field label={L.meAge} req="counts">
            <Num value={me.age} onChange={m("age")} placeholder={L.skip} min={10} max={100} />
          </Field>
          <ChipField label={L.meSign} req="counts" options={STAR_SIGNS} value={me.star_sign} onChange={m("star_sign")} render={signLabel} />
          <ChipField label={L.meListens} req="counts" options={LISTEN_TIMES} value={me.listens} onChange={m("listens")} render={listenLabel} />
          <JoinedPicker t={t} label={L.meJoined} hint={L.meJoinedHint} p={me} set={setMe} monthReq="optional" yearReq="counts" />
        </>
      ),
    },
    {
      eyebrow: t.find.eyebrowMe,
      title: t.find.titles.contact,
      bg: "from-[#111827] via-[#14532d] to-[#1ed760]",
      missing: () => (consent ? [] : [L.consentMissing]),
      body: (
        <>
          <Field label={L.alias} hint={L.aliasHint} req="optional">
            <input
              className="field"
              value={alias}
              maxLength={32}
              placeholder={L.aliasPlaceholder}
              onChange={(e) => setAlias(e.target.value)}
            />
          </Field>
          <label className="flex cursor-pointer items-start gap-3 rounded-md bg-black/30 p-3">
            <input
              type="checkbox"
              checked={isAdult}
              onChange={(e) => setIsAdult(e.target.checked)}
              className="mt-1 h-4 w-4 shrink-0 accent-[#1ed760]"
            />
            <span className="text-sm">
              {L.adult}
              <span className="ml-1 text-white/70">({t.find.optional})</span>
            </span>
          </label>
          {isAdult && (
            <Field label={L.contact} hint={L.contactHint} req="optional">
              <input
                className="field"
                value={contact}
                maxLength={120}
                placeholder={L.contactPlaceholder}
                onChange={(e) => setContact(e.target.value)}
              />
            </Field>
          )}
          <label className="flex cursor-pointer items-start gap-3 rounded-md bg-black/30 p-3">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              className="mt-1 h-4 w-4 shrink-0 accent-[#1ed760]"
            />
            <span className="text-sm">
              {L.consentPre}{" "}
              <Link href="/privacy" target="_blank" prefetch={false} className="font-bold underline">
                {t.common.privacy}
              </Link>{" "}
              {L.consentAnd}{" "}
              <Link href="/terms" target="_blank" prefetch={false} className="font-bold underline">
                {t.common.terms}
              </Link>
              <span className="ml-1 text-white/70">({t.find.required})</span>
            </span>
          </label>
        </>
      ),
    },
  ];

  if (step === -1) {
    return (
      <div className="mx-auto w-full max-w-md px-4 pb-10">
        <section className="animate-[fadeIn_.35s_ease-out] rounded-2xl bg-gradient-to-br from-[#7b2ff7] via-[#c23cc9] to-[#ff6a3d] p-6 shadow-2xl">
          <h1 className="text-3xl font-black leading-tight tracking-tight">{t.find.intro.title}</h1>
          <p className="mt-4 text-white/95">{t.find.intro.body}</p>
          <p className="mt-4 rounded-md bg-black/25 p-3 font-semibold">{t.find.intro.both}</p>
          <p className="mt-4 text-white/95">
            {t.find.intro.close}{" "}
            <Link href="/how-it-works" target="_blank" prefetch={false} className="font-bold underline">
              {t.common.howItWorks}
            </Link>
          </p>
          <p className="mt-4 text-sm text-white/85">{t.find.intro.quick}</p>
        </section>
        <div className="mt-6 flex justify-end">
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              setStep(0);
            }}
          >
            {t.find.intro.start}
          </button>
        </div>
      </div>
    );
  }

  // A draft saved by an older version of the form can point past the last step.
  if (step >= steps.length) {
    setStep(steps.length - 1);
    return null;
  }

  const current = steps[step];
  const missing = current.missing();
  const last = step === steps.length - 1;

  function next() {
    if (missing.length) {
      setShowErrors(true);
      return;
    }
    setShowErrors(false);
    if (!last) {
      setStep(step + 1);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    setError(null);
    const key = submitKey ?? newSubmitKey();
    setSubmitKey(key);
    startTransition(async () => {
      try {
        const body: Submission = { twin, me, alias, contact: contact || null, isAdult, consent, submitKey: key };
        const res = await fetch("/api/submit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: timeoutSignal(SUBMIT_TIMEOUT_MS),
        });
        const data = await res.json().catch(() => null);
        if (res.ok && data?.ok) {
          clearDraft();
          // Full load so a tab opened before a deploy picks up the new build.
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.assign("/matches");
          return;
        }
        if (res.status === 503 || res.status === 502 || res.status === 504) {
          setError("unavailable");
          setCooldown(jitter(retryAfterSeconds(res.headers.get("retry-after"))));
          return;
        }
        setError(res.status === 422 && data?.error ? data : "generic");
        // The server's shortest limit window is a minute, so retrying sooner is refused again.
        if (res.status === 422 && data?.error === "rate_limited") setCooldown(jitter(RATE_LIMIT_COOLDOWN_SECONDS));
      } catch {
        // Offline, timed out, or the connection dropped: the same advice applies.
        setError("unavailable");
        setCooldown(jitter(RETRY_AFTER_SECONDS));
      }
    });
  }

  function back() {
    setShowErrors(false);
    setStep(initial ? Math.max(0, step - 1) : step - 1);
  }

  return (
    <div className="mx-auto w-full max-w-md px-4 pb-10">
      <div className="mb-3">
        <p className="mb-2 text-sm font-bold text-muted">{fmt(t.find.stepOf, { x: step + 1, y: steps.length })}</p>
        <div
          role="progressbar"
          aria-valuemin={1}
          aria-valuemax={steps.length}
          aria-valuenow={step + 1}
          aria-label={fmt(t.find.stepOf, { x: step + 1, y: steps.length })}
          className="h-1 overflow-hidden rounded-full bg-white/20"
        >
          <span className="block h-full bg-white transition-all duration-500" style={{ width: `${((step + 1) / steps.length) * 100}%` }} />
        </div>
        <p className="mt-2 text-xs text-muted">{t.find.closeEnough}</p>
        {restored && (
          <p className="mt-2 text-xs text-muted">
            {t.find.draftRestored}{" "}
            <button type="button" onClick={startOver} className="rounded font-bold underline hover:text-white">
              {t.find.startOver}
            </button>
          </p>
        )}
      </div>

      <section
        key={step}
        className={`animate-[fadeIn_.35s_ease-out] rounded-2xl bg-gradient-to-br ${current.bg} p-5 shadow-2xl sm:p-6`}
      >
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-white/80">{current.eyebrow}</p>
        <h1 ref={headingRef} tabIndex={-1} className="mb-6 mt-2 text-3xl font-black leading-tight tracking-tight outline-none">
          {current.title}
        </h1>
        <div className="space-y-5">{current.body}</div>
      </section>

      <div role="alert">
        {showErrors && missing.length > 0 && (
          <p className="mt-4 rounded-md bg-danger/15 px-4 py-3 text-sm text-danger">
            {fmt(t.find.missing, { list: missing.join(", ") })}
          </p>
        )}
        {error && (
          <p className="mt-4 rounded-md bg-danger/15 px-4 py-3 text-sm text-danger">
            {error === "generic" || error === "unavailable" ? t.find.errors[error] : errorText(t, error)}
          </p>
        )}
      </div>

      <div className="mt-6 flex items-center justify-between">
        <button type="button" onClick={back} className={`btn-ghost ${initial && step === 0 ? "invisible" : ""}`}>
          {t.find.back}
        </button>
        <button type="button" onClick={next} disabled={pending || (last && cooldown > 0)} className="btn-primary">
          {!last ? t.find.next : pending ? t.find.submitting : cooldown > 0 ? fmt(t.find.retryIn, { s: cooldown }) : t.find.submit}
        </button>
      </div>
    </div>
  );
}

function JoinedPicker({
  t,
  label,
  hint,
  p,
  set,
  monthReq,
  yearReq,
}: {
  t: Dict;
  label: string;
  hint?: string;
  p: Profile;
  set: (fn: (p: Profile) => Profile) => void;
  monthReq: "required" | "optional";
  yearReq: "required" | "counts";
}) {
  return (
    <fieldset>
      <legend className="w-full">
        <Label hint={hint}>{label}</Label>
      </legend>
      <div className="grid grid-cols-2 gap-2">
        <label className="block">
          <Label req={monthReq}>{t.find.labels.month}</Label>
          <select
            className="field"
            value={p.joined_month ?? ""}
            aria-required={monthReq === "required" || undefined}
            onChange={(e) => set((x) => ({ ...x, joined_month: e.target.value ? Number(e.target.value) : null }))}
          >
            <option value="">—</option>
            {t.options.months.map((mo, i) => (
              <option key={i} value={i + 1}>{mo}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <Label req={yearReq}>{t.find.labels.year}</Label>
          <select
            className="field"
            value={p.joined_year ?? ""}
            aria-required={yearReq === "required" || undefined}
            onChange={(e) => set((x) => ({ ...x, joined_year: e.target.value ? Number(e.target.value) : null }))}
          >
            <option value="">—</option>
            {YEARS.map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
        </label>
      </div>
    </fieldset>
  );
}
