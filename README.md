# LineLab — NBA player prop projections

Static site (`index.html`, `styles.css`, `app.js`) + serverless API (`api/`) + projection model (`lib/`).

## How it works
1. **Data** — `lib/espn.js` pulls scores, box scores and injury reports from ESPN's public endpoints (no key).
2. **Model** — `lib/model.js` projects minutes × per-minute rate (recency-weighted, shrunk to season rate),
   adjusts for opponent and home/away, then models the full outcome distribution (negative binomial) to get
   P(over) / P(under) at a line. Picks are published at ≥ 57% (“Strong” at ≥ 63%).
3. **Lines** — `lib/lines.js`: The Odds API (set `ODDS_API_KEY`) and/or manual lines via `POST /api/lines`.
4. **Grading** — `lib/jobs.js` grades every pick once the game is final (win / loss / push / void if DNP).

## Run locally
```
npm run sync                 # pull all box scores since SEASON_START into ./data
npm run dev                  # http://localhost:3000
npm run lines -- add 2026-12-10 "Jalen Brunson" pts 26.5
npm run generate             # turn today's lines into picks
npm run grade                # grade finished games
npm run backtest             # walk-forward accuracy check
```

## API
| Route | What |
|---|---|
| `GET /api/board?date=` | projections for every rotation player on the slate |
| `GET /api/picks?date=` | published picks |
| `GET /api/record` | graded record, daily win rate, by-prop breakdown |
| `GET /api/games?date=` | scoreboard |
| `GET/POST /api/lines` | read / add lines (POST needs `Authorization: Bearer $ADMIN_SECRET`) |
| `/api/cron/daily` | sync yesterday + grade (cron, 11:00 UTC) |
| `/api/cron/generate` | generate today's picks (cron, 18:00 UTC) |

## Host on a NAS (Docker) — recommended
Works on Synology (Container Manager), QNAP (Container Station), Unraid, TrueNAS, or any box with Docker.
The server has a built-in scheduler, so no cron setup is needed:
06:00 ET sync + grade · 12:00 & 17:00 ET generate picks · every 30 min 7pm–2am ET grade finished games.

1. Copy this folder to the NAS (e.g. `/volume1/docker/linelab`).
2. Optional: create `.env` next to `docker-compose.yml` (see `.env.example`). Leave the Supabase vars empty —
   on a NAS, data is saved to `./data`. Set `ADMIN_SECRET` and `CRON_SECRET` if the site is reachable from the internet.
3. `docker compose up -d --build` (or in Synology Container Manager: Project → Create → pick the folder).
4. Open `http://<nas-ip>:3000`. The first start syncs the season (~1 minute); watch with `docker logs -f linelab`.

Updating: copy new files over and run `docker compose up -d --build` again. Data in `./data` is kept.

To reach it from outside your home: Tailscale (private, easiest), Cloudflare Tunnel, or your NAS's
reverse proxy with HTTPS. Don't port-forward 3000 directly.

## Deploy to Vercel (alternative)
Vercel's filesystem is read-only, so production uses Supabase:
1. Create a Supabase project, run `supabase/schema.sql` in its SQL editor.
2. In Vercel → Project → Settings → Environment Variables, set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
   `CRON_SECRET`, `ADMIN_SECRET`, optionally `ODDS_API_KEY`.
3. `npx vercel --prod`, then seed the season once: `curl -H "Authorization: Bearer $CRON_SECRET" https://<app>/api/cron/sync`
   (or run `npm run sync` locally with the Supabase env vars set).

## Honest limits
Backtest (Nov 4 – Dec 8, 2026): projection error is ~3.65 vs 3.66 for a plain season average — the model is
well calibrated but not dramatically more accurate. Hit rates against *proxy* lines (season average) are ~60%;
real sportsbook / pick'em lines are sharper, so expect much less. For research and entertainment, not betting advice.
