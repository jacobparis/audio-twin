import type postgres from "postgres";

/**
 * Aggregate funnel counters. Only (day, event, campaign, count) is stored.
 * share_* events mean the user used that control, not that anything was published.
 * landing_visit and form_start are no longer counted: each cost a function call and a write to one
 * shared row on every visit. They stay listed so older rows still read.
 */
export const EVENTS = [
  "landing_visit",
  "form_start",
  "card_submitted",
  "submit_rate_limited",
  "share_native",
  "share_copy",
  "share_download",
  "pair_confirmed",
  // a confirmed pair whose cards agreed on every field both sides filled in (a "mutual" match)
  "perfect_pair_confirmed",
  // the same, for pairs confirmed before it was tracked; written only by db/backfill-perfect.mjs
  "perfect_pair_backfilled",
] as const;
export type AnalyticsEvent = (typeof EVENTS)[number];

/** Events the browser may report. Submissions and confirmations are counted server-side only. */
export const CLIENT_EVENTS = ["share_native", "share_copy", "share_download"] as const;
export type ClientEvent = (typeof CLIENT_EVENTS)[number];

export const isClientEvent = (v: unknown): v is ClientEvent => (CLIENT_EVENTS as readonly unknown[]).includes(v);

export async function increment(db: postgres.Sql | postgres.TransactionSql, event: AnalyticsEvent, campaign: string) {
  await db`
    INSERT INTO analytics_daily (day, event, campaign, count)
    VALUES (current_date, ${event}, ${campaign}, 1)
    ON CONFLICT (day, event, campaign) DO UPDATE SET count = analytics_daily.count + 1`;
}
