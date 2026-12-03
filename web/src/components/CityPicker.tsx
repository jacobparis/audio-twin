"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CitySearchError, cityQuery, searchCities } from "@/lib/cities";
import { t } from "@/lib/copy";
import { CITY_SEARCH_TIMEOUT_MS, jitter, retryAfterSeconds } from "@/lib/retry";
import type { City } from "@/lib/types";

const cache = new Map<string, City[]>();
// After a failed search, every picker on the page stops fetching search shards until this time, so
// typing during an outage doesn't send a request per pause. Cached answers still show.
let blockedUntil = 0;
// A search normally answers in well under a second. One that takes CITY_SEARCH_TIMEOUT_MS is treated as
// an outage, rather than leaving the picker waiting on a request that may never answer.

const flag = (cc: string) =>
  String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1a5 + c.charCodeAt(0)));

const where = (c: City) => (c.region && c.region !== c.name ? `${c.region}, ${c.country}` : c.country);

export function CityPicker({
  value,
  onChange,
  placeholder,
  required,
}: {
  value: City | null;
  onChange: (c: City | null) => void;
  placeholder: string;
  required?: boolean;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<City[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  // The search failed (as opposed to finding nothing), and whether Retry is still cooling down.
  const [failed, setFailed] = useState(false);
  const [cooling, setCooling] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const coolTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const seq = useRef(0);
  // The search in flight, aborted once a newer one replaces it so obsolete requests don't keep running.
  const inflight = useRef<AbortController>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const touch = useRef<{ y: number; moved: boolean } | null>(null);
  const listId = useId();

  useEffect(
    () => () => {
      clearTimeout(timer.current);
      clearTimeout(coolTimer.current);
      inflight.current?.abort();
    },
    [],
  );

  // Closing on blur breaks taps on mobile: the keyboard collapses and the list
  // unmounts before the click lands. Close only on a press outside the picker.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  function search(text: string) {
    setQ(text);
    setActive(-1);
    clearTimeout(timer.current);
    inflight.current?.abort();
    const id = ++seq.current;
    if (text.trim().length < 2) {
      setResults([]);
      setFailed(false);
      setOpen(false);
      return;
    }
    const key = cityQuery(text);
    const show = (data: City[]) => {
      if (id !== seq.current) return;
      setResults(data);
      setFailed(false);
      setOpen(true);
    };
    // Shown instead of "No match", which would tell people their city doesn't exist.
    const showFailure = () => {
      if (id !== seq.current) return;
      setResults([]);
      setFailed(true);
      setOpen(true);
      const wait = blockedUntil - Date.now();
      if (wait > 0) {
        setCooling(true);
        clearTimeout(coolTimer.current);
        coolTimer.current = setTimeout(() => setCooling(false), wait);
      }
    };
    const hit = cache.get(key);
    if (hit) return show(hit);
    if (Date.now() < blockedUntil) return showFailure();
    timer.current = setTimeout(async () => {
      let retryAfter: string | null = null;
      // Only a network error, a timeout or a 502/503/504 means the service is struggling. A 500 is a bug
      // that retrying won't fix, and a 4xx or a bad body isn't the service either, so none of those
      // pause the other pickers.
      let outage: boolean;
      const ctrl = new AbortController();
      inflight.current = ctrl;
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        ctrl.abort();
      }, CITY_SEARCH_TIMEOUT_MS);
      try {
        // Static shards from the CDN (see lib/cities.ts): no function or database behind the search.
        const data = await searchCities(key, ctrl.signal);
        cache.set(key, data);
        show(data);
      } catch (err) {
        // Replaced by a newer search or the picker went away: nothing failed.
        if (ctrl.signal.aborted && !timedOut) return;
        if (err instanceof CitySearchError) {
          retryAfter = err.retryAfter;
          outage = err.status === 502 || err.status === 503 || err.status === 504;
        } else outage = !(err instanceof SyntaxError); // a bad body isn't the service struggling
        // An outage blocks further searches, even if it arrives as the user types on: showFailure only
        // skips showing a stale one.
        if (outage) blockedUntil = Date.now() + jitter(retryAfterSeconds(retryAfter)) * 1000;
        showFailure();
      } finally {
        clearTimeout(timeout);
        if (inflight.current === ctrl) inflight.current = undefined;
      }
    }, 300);
  }

  function pick(c: City) {
    seq.current++;
    clearTimeout(timer.current);
    inflight.current?.abort();
    // The next search starts clean: no leftover failure notice or disabled Retry.
    clearTimeout(coolTimer.current);
    setFailed(false);
    setCooling(false);
    onChange(c);
    setQ("");
    setResults([]);
    setOpen(false);
    setActive(-1);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      if (results.length > 0) pick(results[active >= 0 ? active : 0]);
      return;
    }
    // Closes the "No match" and failure notices too, not just the list.
    if (e.key === "Escape") {
      if (open) setOpen(false);
      return;
    }
    if (!open || results.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (i + 1) % results.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i <= 0 ? results.length - 1 : i - 1));
    }
  }

  if (value) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-md bg-black/30 px-3 py-3 ring-1 ring-white/10">
        <span className="min-w-0 truncate font-semibold">
          {flag(value.country)} {value.name}, {where(value)}
        </span>
        <button
          type="button"
          onClick={() => onChange(null)}
          className="shrink-0 rounded px-1 text-sm font-bold text-white/80 hover:text-white"
        >
          {t.find.labels.change}
        </button>
      </div>
    );
  }

  return (
    <div ref={root} className="relative">
      <input
        className="field"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-required={required || undefined}
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        value={q}
        placeholder={placeholder}
        onChange={(e) => search(e.target.value)}
        onKeyDown={onKeyDown}
        // Brings back the failure notice and its Retry too, not only results.
        onFocus={() => (results.length > 0 || failed) && setOpen(true)}
        enterKeyHint="done"
        name={`place-search-${listId}`}
        // Chrome ignores "off" for fields it thinks are addresses and overlays its own autofill.
        autoComplete="one-time-code"
        data-1p-ignore
        data-lpignore="true"
        autoCorrect="off"
        spellCheck={false}
      />
      {open && results.length > 0 && (
        <ul id={listId} role="listbox" className="absolute z-30 mt-1 max-h-72 w-full overflow-auto rounded-md bg-highlight py-1 shadow-2xl">
          {results.map((c, i) => (
            <li
              key={c.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              // Mouse picks on press and touch on lift (unless the finger scrolled the list), so
              // nothing depends on a click that can be lost when the keyboard or layout shifts.
              // Cancelling touchend also stops the follow-up click from hitting what replaces the list.
              onPointerDown={(e) => {
                if (e.pointerType !== "mouse") return;
                e.preventDefault();
                pick(c);
              }}
              onTouchStart={(e) => {
                touch.current = { y: e.touches[0].clientY, moved: false };
              }}
              onTouchMove={(e) => {
                if (touch.current && Math.abs(e.touches[0].clientY - touch.current.y) > 8) touch.current.moved = true;
              }}
              onTouchEnd={(e) => {
                const tap = touch.current && !touch.current.moved;
                touch.current = null;
                if (!tap) return;
                e.preventDefault();
                pick(c);
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(c)}
              className={`cursor-pointer px-3 py-3 ${i === active ? "bg-subtle" : "hover:bg-subtle"}`}
            >
              {flag(c.country)} <span className="font-semibold">{c.name}</span>
              <span className="text-muted">, {where(c)}</span>
            </li>
          ))}
        </ul>
      )}
      {open && failed && (
        <p role="status" className="mt-1 text-sm text-white/80">
          {t.outage.citySearch}{" "}
          <button
            type="button"
            onClick={() => search(q)}
            disabled={cooling}
            className="rounded font-bold underline disabled:no-underline disabled:opacity-50"
          >
            {t.outage.citySearchRetry}
          </button>
        </p>
      )}
      {open && !failed && results.length === 0 && (
        <p role="status" className="mt-1 text-sm text-white/80">
          {t.find.labels.noCity}
        </p>
      )}
    </div>
  );
}
