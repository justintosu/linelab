# LineLab: NBA, NFL and esports projections, graded in public

**Live site: https://linelab-orpin.vercel.app**

LineLab projects every NBA and NFL game's score and every key player's stats, checks those
projections against sportsbook odds, posts the few picks with an edge (moneyline, spread, total and
player props), then grades every pick from the final box score. Wins and
losses both stay on the public record.

It's a full-stack project with no frameworks and no npm dependencies: plain Node.js, a hand-written
statistical model, a small REST API, scheduled jobs and a static front end.

## How it works

```
 ESPN box scores ──► projection model ──► chance of over/under ──┐
   + injuries         (lib/model.js)        at each line         │
                                                                  ├─► blend + filter ──► picks ──► graded next morning
 The Odds API ──► DraftKings line + no-vig odds ─────────────────┘    (lib/jobs.js)       (public track record)
                  (lib/lines.js)
```

1. **Data** (`lib/espn.js`): pulls every box score this season, plus injury reports, from ESPN's public
   endpoints. No API key needed.
2. **Model** (`lib/model.js`): projects **minutes × per-minute rate**.
   - Rates are recency-weighted and shrunk toward the player's season rate, so a hot week doesn't swing them too far.
   - Adjustments for the opponent (how much of that stat they allow, also shrunk), home court, and back-to-backs.
   - A **negative binomial** distribution around each projection gives P(over), P(under) and P(push) at any line,
     for points, rebounds, assists, threes, steals + blocks, and the combos.
   - When rotation teammates are ruled out, the remaining players get 20% of their minutes (in proportion to
     their own), and stats scale with it. Chosen on Nov 18–30, checked on Dec 1–10: minutes error down about 2%.
   - Where a sportsbook line exists, the **shown projection** is 35% model and 65% the line's implied average.
     On Dec 10's saved pregame lines that cut the average miss from 3.26 to 3.17.
3. **Team model** (`lib/teams.js`): each team gets an offense and a defense rating, fit to every final score
   this season with recent games weighted more, plus home-court advantage and a back-to-back penalty. That
   gives a predicted score for both teams, and from it the margin, total and win chance (normal spreads of
   14.3 and 18.6 points, measured in the backtest).
4. **Lines** (`lib/lines.js`): DraftKings' player-prop lines from The Odds API, falling back to the most common
   line across books, plus moneyline, spread and total for every game (one request, about 3 credits).
   The bookmaker margin is removed to get the market's own chance of each side.
5. **Pick selection** (`lib/jobs.js`):
   - The model's chance is blended with the market's, 35% model and 65% market, because sportsbook prices
     already include late injury and lineup news the model can't see.
   - Picks where the market leans the other way, or disagrees with the model by more than 15 points, are skipped.
   - The board is capped at 15 picks a night, 2 per player and 5 per prop type.
   - Game picks need the model to rate a side at least 4 points (percentage) higher than the market, without
     disagreeing by more than 15. Moneyline picks are favourites only, and each game gets at most one
     moneyline-or-spread pick plus one total, up to 6 a night.
6. **NFL** (`lib/nfl/`): the same approach for football.
   - Props: pass yards, pass TDs, completions, rush yards, receptions, receiving yards, rush + receiving yards.
     Each is the player's average in games where he had that role (passer, runner, target), adjusted for
     the opponent at half strength, with a normal curve for yards and a negative binomial for counts.
   - Settings were chosen on weeks 4–9 of 2026 and checked on weeks 10–14. Projections are about as accurate
     as a season average (NFL stats are noisy); the tuned spreads improved Brier from 0.2483 to 0.2459.
   - Team model: the same offense/defense ratings, tuned for football. On weeks 10–14 it picked 64% of winners
     (Brier 0.224, against 0.251 with no team ratings).
   - Lines are pulled at 6am ET on game days (`NFL_ODDS_MARKETS`, default 4 prop types).
7. **Esports** (`lib/esports/`): CS2, League of Legends, Valorant and Call of Duty, from PandaScore
   (`PANDASCORE_TOKEN`). The free plan has fixtures and map winners but no player stats, and no sportsbook
   API covers these games, so it's team-level only: match winner, likeliest map score.
   - Elo ratings updated after every map, with new teams starting by event tier and moving faster for their
     first 10 maps. A best-of-N series chance comes from the per-map chance.
   - Ratings are updated incrementally (one document per game), so a run that hits the time limit
     continues on the next one.
   - Chosen on Apr–Aug 2026 and tested on Sep–Dec (tier S/A/B events): CS2 Brier 0.234 and 60%+ calls won
     68% (230); LoL 0.237 and 64% (81). Valorant (0.254) and Call of Duty (44 matches) weren't reliably
     better than a coin flip, so they show predictions only. Picks: favourites rated 62%+ in tier S–B events.
8. **Grading**: each pick is graded win, loss or push from the final box score, or void if the player didn't play.
   The record, daily win rate and per-prop breakdown are served by `/api/record`.

## Results so far

### Player props

Walk-forward backtest (`npm run backtest`), Nov 4 – Dec 10, 2026: every game is projected using only
games played before it.

| Measure | Model | Season average | Last-10 average |
|---|---|---|---|
| Mean absolute error (pts, reb, ast, PRA) | **3.64** | 3.65 | 3.68 |

**Calibration**: when the model says a pick hits X% of the time, it hits about X%:

| Predicted | 50–55% | 55–60% | 60–65% | 65–70% | 70–75% |
|---|---|---|---|---|---|
| Actual | 51.7% | 56.2% | 60.5% | 64.7% | 68.6% |
| Picks | 14,374 | 10,306 | 4,678 | 1,816 | 808 |

### Games

Walk-forward backtest (`npm run backtest:games`), Nov 1 – Dec 10, 2026, 267 games:

| Measure | Team model | Baseline |
|---|---|---|
| Margin, mean absolute error | **11.12** | 12.18 (home edge only) |
| Total, mean absolute error | **14.76** | 15.03 (league average) |
| Winners picked | **64.0%** | |

| Favourite's predicted chance | 50–60% | 60–70% | 70–80% | 80–90% |
|---|---|---|---|---|
| Actually won | 57.3% | 65.3% | 71.2% | 82.4% |

**What this means:** the model is well calibrated, but it is only slightly more accurate than a season
average. The backtest has no historical sportsbook lines, so it tests against a proxy line (the season
average rounded to .5). Hit rates of about 60% against those proxies would be much lower against real
lines, which are sharper. That gap is why live picks lean on the market and only post when both agree. The team model calls
winners well but is only slightly better than the league average on totals, so sportsbook lines (which
include injuries and rest) will usually be sharper than it.
The live record on the site is the honest measure.

## Architecture

| Piece | Where |
|---|---|
| Front end: static HTML, CSS and JS, no framework (the only files served as-is) | `public/` |
| API: one router that sends each `/api/*` route to its handler | `api/router.js`, `api/_routes/**` |
| Player model, team model, data sources, jobs, auth | `lib/` |
| Storage: JSON files locally, or one Supabase (Postgres) table in production | `lib/store.js`, `supabase/schema.sql` |
| Scheduling: Vercel cron in production, built-in scheduler on Docker | `vercel.json`, `lib/scheduler.js` |
| CLI and backtest | `scripts/` |

The admin page (`/admin`) is protected by a password. It uses an HMAC-signed, HttpOnly session cookie,
timing-safe password comparison, and a lockout after 5 failed attempts. Scheduled-job routes require a
`CRON_SECRET`.

## API

| Route | What it returns |
|---|---|
| `GET /api/board?sport=nba\|nfl&date=YYYY-MM-DD` | each game's projected score and market lines, plus every rotation player's projections |
| `GET /api/picks?date=` | posted game and player picks, with model, market and blended chances |
| `GET /api/record?sport=` | graded record, daily win rate, per-prop breakdown |
| `GET /api/results?sport=&date=` | each game's saved pregame prediction next to the final score, and every pick's result |
| `GET /api/games?date=` | scoreboard |
| `GET /api/health` | status and storage backend |
| `/api/cron/daily`, `/api/cron/generate` | scheduled jobs: sync + grade, and make picks (need `CRON_SECRET`) |
| `/api/admin/*` | login, lines, picks and job buttons for the admin page |

## Run it locally

Needs Node 20 or later. There's nothing to install.

```bash
cp .env.example .env       # set ADMIN_PASSWORD; ODDS_API_KEY is optional
npm run sync               # pull this season's box scores into ./data (~15s)
npm run dev                # http://localhost:3000
npm run backtest           # walk-forward accuracy check (player props)
npm run backtest:games     # same for the team model
```

Without an Odds API key you can add lines by hand on the admin page, or with
`npm run lines -- add 2026-12-10 "Jalen Brunson" pts 26.5`, then click **Re-score picks**.

## Deploy

**Vercel + Supabase** (how the live site runs):
1. Create a Supabase project and run `supabase/schema.sql`.
2. Set these Vercel environment variables: `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `ADMIN_PASSWORD`,
   `CRON_SECRET`, and optionally `ODDS_API_KEY`.
3. Run `npx vercel deploy --prod`, then log in at `/admin` and click **Sync results** to load the season.

**Docker** (for a home server or NAS): `docker compose up -d --build`, then open port 3080. Data is saved
in `./data`, and the built-in scheduler runs the daily jobs.

## Nightly lab (Mac mini)

`scripts/lab/` keeps improving the models on an always-on Mac, without touching the live site:

1. **Collect**: syncs NBA and NFL box scores (ESPN) and every esports match (PandaScore) into `~/LineLab-lab`.
2. **Score**: reads the live record and latest results from the public API.
3. **Re-tune**: every model (NBA and NFL team ratings, NBA and NFL player projections, the four esports
   ratings) is run walk-forward over its history for a grid of settings. The best settings on older games
   are then scored on recent games they weren't chosen on (last 4–6 weeks).
4. **Report**: `~/LineLab-lab/reports/latest.md`. A change is proposed only if it's at least 0.5% better
   and better in 95% of bootstrap resamples. Nothing is applied or deployed automatically.

```bash
npm run lab                 # run once now (about 3 minutes once data is downloaded)
npm run lab:install         # nightly run at 3:00 am + always-on dashboard + "LineLab Lab" app
bash scripts/lab/install.sh --uninstall
```

**Dashboard** (`http://localhost:4321`, this Mac only): each model's accuracy night by night, the live record,
and every pending proposal with **Approve** / **Reject**. Approve edits the setting in the code, re-runs the
experiment to prove the code now loads exactly what was tested, deploys to Vercel, commits and pushes. If any
step fails, the file is restored. Reject is remembered, so the same change isn't proposed again.
`LAB_DEPLOY=0` makes Approve commit locally without deploying (for testing).

**Game-day injury watcher** (installed by the same command): every 10 minutes from 11am ET, the Mac asks the
site (`POST /api/cron/watch`, `Authorization: Bearer $WATCH_SECRET`) to read ESPN's injury report for games that
haven't started. A pick on a player ruled out is pulled: it stays on the page struck through with the reason and
is never graded. When the report changes, the slate is re-scored with the saved lines, so teammates pick up the
missing minutes. It never buys new odds and never changes model settings. NBA pulls only "Out"; NFL also pulls
doubtful, IR and suspended. Questionable and day-to-day players are left alone. Each pull shows a Mac
notification and appears on the lab dashboard.

It uses its own local copy of the data, never the production database, and never spends Odds API credits.
To try a new idea, add an experiment (or candidates) in `scripts/lab/experiments.js`.

## Limits

- NBA and NFL regular season, plus four esports titles (team-level only). MLB and tennis are planned.
- The Odds API free tier (500 credits a month) covers about a week of nightly NBA pulls for 5 prop types;
  NFL game days add about 55 credits each.
- NFL projections don't yet adjust for teammates ruled out (for example a backup quarterback starting).
- The model doesn't know about late scratches announced after lines are pulled, minutes limits, or role
  changes from trades. The market blend is there to cover these.

For research and entertainment only. This is not betting advice.
