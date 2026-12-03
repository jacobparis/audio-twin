# Audio Twin Finder

Spotify Wrapped 2026 pairs you with an anonymous **Audio Twin**, a listener with similar taste, and gives you no way to reach them. This site lets twins find each other: each person types in what their card shows, and when the twin does the same, they match.

**Live:** [audio-twin.vercel.app](https://audio-twin.vercel.app)

<p>
  <img src="docs/find.png" width="380" alt="Story-style form mirroring the Wrapped card">
  <img src="docs/matches.png" width="380" alt="Playlist-style match results">
</p>

> Not affiliated with Spotify.

## How it works

Each user submits two profiles:

- **Twin**: copied from the Wrapped card (city, age, star sign, listening time, join date, and the "How you're connected" screen).
- **Me**: self-reported, every field optional except the city plus 2 others.

A match is scored by comparing:

| Comparison | Signal |
|---|---|
| My card's connection screen vs. their card's connection screen (shared song, artist hop, genre, play count) | Strongest. It's identical on both twins' cards and can't be guessed without the card |
| My card vs. their self-report, and their card vs. mine (age ±1, star sign, join date, listening time) | Strong |
| Distance between the card's city and where they actually live (PostGIS, 100 km) | Filter |

Blank fields are skipped and never penalized. **Mutual** = everything agrees in both directions; otherwise it's a **possible twin**. Contact details unlock only after **both** people confirm, and only if both are 18+.

See [DESIGN.md](DESIGN.md) for the original design notes.

## Privacy & security

- No accounts, no passwords, no email. A random token lives in an httpOnly cookie, and only its SHA-256 hash is stored.
- A private link (`/r/<token>`) restores the session on another device.
- Values of a candidate's fields are shown only where they match yours, so nobody can fish for answers.
- New submissions are rate-limited per IP (the IP is stored hashed).
- All data is deleted automatically after 60 days. Users can delete their data at any time.
- Screenshots are never stored, only the typed fields.

## Stack

Next.js 16 (App Router, Server Actions) · Tailwind CSS 4 · Postgres + PostGIS · [GeoNames](https://www.geonames.org/) `cities15000` for city autocomplete · Vercel + Neon

## Running locally

Requires Node 20+ and Docker.

```bash
cd web
npm install
npm run db:up      # PostGIS on localhost:5433
npm run db:setup   # schema + 34k cities (downloads GeoNames on first run)
npm run db:seed    # optional: fake listeners around Vienna
npm run db:cities  # city search shards in public/cities (the Vercel build writes them too)
npm run dev
```

Open http://localhost:3000. With seed data, visit http://localhost:3000/r/demo-token to log in as a demo user who already has a mutual twin.

Checks: `npm run lint`, `npx tsc --noEmit`, `npm test`, `npm run build`. Tests need the local Docker DB; they create and use a separate `twin_test` database (override with `TEST_DATABASE_URL`).

## Campaigns & funnel

Give each fan account its own link:

```
https://audio-twin.vercel.app/?ref=<slug>
```

To add a fan account, add its slug (lowercase, e.g. `deftones-fanpage`) to `CAMPAIGNS` in `web/src/lib/campaigns.ts` and deploy. Unknown `ref` values are counted as `other`, and visits without one as `direct`. The ref is remembered for 30 days in a first-party cookie and attached to the card when it's submitted. It's never forwarded or put in share links.

To see results per campaign over the last 30 days (pass another number for a different window):

```bash
cd web
DATABASE_URL='<neon url>' npm run db:funnel -- 30   # omit DATABASE_URL for the local DB
```

Or paste this into the Neon SQL editor:

```sql
SELECT campaign,
  sum(count) FILTER (WHERE event = 'landing_visit')  AS visits,
  sum(count) FILTER (WHERE event = 'form_start')     AS form_starts,
  sum(count) FILTER (WHERE event = 'card_submitted') AS cards,
  sum(count) FILTER (WHERE event = 'share_native')   AS native_shares,
  sum(count) FILTER (WHERE event = 'share_copy')     AS links_copied,
  sum(count) FILTER (WHERE event = 'share_download') AS images_downloaded,
  sum(count) FILTER (WHERE event = 'pair_confirmed') AS pairs
FROM analytics_daily
WHERE day > current_date - 30
GROUP BY campaign ORDER BY visits DESC NULLS LAST;
```

These are daily aggregate counters only: no URLs, tokens, contacts, cities or answers. `cards` counts only new cards saved to the database. `pairs` counts each mutual confirmation once. Share columns count share *actions*. A share or download doesn't prove anything was posted.

Set `NEXT_PUBLIC_SITE_URL` if the site moves off `https://audio-twin.vercel.app`. Share links always point to that origin.

## Deploying

Import the repo in Vercel with **Root Directory** set to `web`, and add a Neon database from the Vercel Storage tab. The `vercel-build` script creates the schema and loads cities on every deploy. It's idempotent, so it's safe to rerun.

## Project layout

```
web/
  db/            schema.sql, setup (idempotent), seed (dev)
  src/app/       pages: landing, /find, /matches, /matches/[id], /r/[token], /api/submit, /api/me
  src/lib/       match.ts (scoring), data.ts (queries, session, rate limit)
  src/components/
docker-compose.yml   local PostGIS
```

## Contributing

PRs welcome. Open an issue first for anything bigger than a small fix, so we can agree on the approach.

1. Fork, branch off `main`, and follow [Running locally](#running-locally).
2. Before opening the PR, run `npm run lint`, `npx tsc --noEmit`, `npm test` and `npm run build` in `web/`.
3. Keep it privacy-first: no new personal data, trackers or third-party scripts without discussing it in an issue.

Found a security problem? Don't open a public issue. Use GitHub's private vulnerability reporting on the repo instead.

## License

[MIT](LICENSE). City data from [GeoNames](https://www.geonames.org/) is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
