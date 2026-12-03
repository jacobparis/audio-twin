// Usage: node db/funnel.mjs [days=30]   — campaign funnel from aggregate counters
import postgres from "postgres";

const days = Number(process.argv[2] ?? 30);
const sql = postgres(process.env.DATABASE_URL ?? "postgres://twin:twin@localhost:5433/twin", { max: 1 });

const rows = await sql`
  SELECT campaign,
    -- visits and form_starts stopped being counted on 2026-12-03 (each cost a function call per visit)
    sum(count) FILTER (WHERE event = 'landing_visit')::int  AS visits,
    sum(count) FILTER (WHERE event = 'form_start')::int     AS form_starts,
    sum(count) FILTER (WHERE event = 'card_submitted')::int AS cards,
    sum(count) FILTER (WHERE event = 'submit_rate_limited')::int AS rate_limited,
    sum(count) FILTER (WHERE event = 'share_native')::int   AS native_share_used,
    sum(count) FILTER (WHERE event = 'share_copy')::int     AS link_copied,
    sum(count) FILTER (WHERE event = 'share_download')::int AS image_downloaded,
    sum(count) FILTER (WHERE event = 'pair_confirmed')::int AS pairs_confirmed
  FROM analytics_daily
  WHERE day > current_date - ${days}::int
  GROUP BY campaign
  ORDER BY cards DESC NULLS LAST, visits DESC NULLS LAST`;

console.table(rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v ?? 0]))));
await sql.end();
