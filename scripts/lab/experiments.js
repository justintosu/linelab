// The experiments the lab runs every night. Each one re-tunes one model's settings and checks them on recent
// games it wasn't tuned on. To try a new idea, add an experiment here (or new candidates to an existing one).
import fs from "node:fs";
import { ES_GAMES, esFile } from "./collect.js";

const ll = (p, y) => -Math.log(Math.min(1 - 1e-6, Math.max(1e-6, y ? p : 1 - p)));
const mean = a => a.reduce((x, y) => x + y, 0) / (a.length || 1);
const addDays = (d, n) => new Date(Date.parse(d + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const grid = spec => Object.entries(spec).reduce((acc, [k, vals]) => acc.flatMap(o => vals.map(v => ({ ...o, [k]: v }))), [{}]);
const show = v => (typeof v === "number" ? String(v) : JSON.stringify(v)); // keeps Infinity readable
const changed = (cur, cfg) => Object.fromEntries(Object.entries(cfg).filter(([k, v]) => show(cur[k]) !== show(v)));
const changes = (cur, cfg) => Object.entries(cfg).filter(([k, v]) => show(cur[k]) !== show(v)).map(([k, v]) => `${k}: ${show(cur[k])} → ${show(v)}`).join(", ");

export async function buildExperiments(LAB, today) {
  const store = await import("../../lib/store.js");
  const teams = await import("../../lib/teams.js");
  const nbaM = await import("../../lib/model.js");
  const nflM = await import("../../lib/nfl/model.js");
  const esM = await import("../../lib/esports/model.js");
  const { SEASON_START } = await import("../../lib/jobs.js");
  const nflStart = process.env.NFL_SEASON_START || "2026-09-01";
  const exps = [];

  // ---------- team models (NBA, NFL): win probability ----------
  for (const [id, col, cur, file, trainFrom, testDays, cands, minTest, src, obj] of [
    ["nba-team", "games", teams.TEAM_CONFIG, "lib/teams.js TEAM_CONFIG", addDays(SEASON_START, 12), 28,
      grid({ halfLifeDays: [20, 40, 80], shrink: [3, 6, 12], b2b: [0, 1, 2] }), 100, "lib/teams.js", "TEAM_CONFIG"],
    ["nfl-team", "nfl_games", nflM.NFL_TEAM_CONFIG, "lib/nfl/model.js NFL_TEAM_CONFIG", addDays(nflStart, 21), 35,
      grid({ halfLifeDays: [15, 30, 60, 120], shrink: [1, 3, 6] }), 40, "lib/nfl/model.js", "NFL_TEAM_CONFIG"],
  ]) {
    const games = (await store.list(col)).filter(g => g.final && g.seasonType !== 1 && g.home.score + g.away.score > 0);
    if (games.length < 50) continue;
    const dates = [...new Set(games.map(g => g.date))].sort().filter(d => d >= trainFrom);
    exps.push({
      id, title: `${id.startsWith("nba") ? "NBA" : "NFL"} team model (win chance)`, metric: "log loss of the home-win chance", file,
      current: cur, candidates: cands.map(c => ({ ...cur, ...c })), trainFrom, testFrom: addDays(today, -testDays), minGain: 0.005, minTest,
      describe: c => changes(cur, c) || "same as live",
      apply: c => `${file}: ${changes(cur, c)}`,
      patch: c => ({ file: src, object: obj, set: changed(cur, c) }),
      run: cfg => {
        const rows = [];
        for (const d of dates) {
          const R = teams.fitRatings(games, d, cfg);
          for (const g of games.filter(x => x.date === d)) {
            const p = teams.predict(R, { date: d, home: g.home, away: g.away }, cfg), y = g.home.score > g.away.score ? 1 : 0;
            rows.push({ date: d, key: g.id, loss: ll(p.homeWin, y), right: (p.homeWin >= 0.5) === (y === 1), mErr: Math.abs(p.margin - (g.home.score - g.away.score)) });
          }
        }
        return rows;
      },
      extra: rows => ({ winners: mean(rows.map(r => r.right)), marginMiss: mean(rows.map(r => r.mErr)) }),
    });
  }

  // ---------- NBA player projections: average miss on pts + reb + ast ----------
  {
    const rows = await store.list("boxscores");
    if (rows.length > 1000) {
      const index = nbaM.buildIndex(rows), cur = { ...nbaM.CONFIG };
      const keys = ["rateHalfLife", "rateShrinkGames", "oppWeight"];
      const trainFrom = addDays(SEASON_START, 14);
      const live = Object.fromEntries(keys.map(k => [k, cur[k]]));
      exps.push({
        id: "nba-player", title: "NBA player projections", metric: "average miss on points + rebounds + assists", file: "lib/model.js CONFIG",
        current: live, candidates: grid({ rateHalfLife: [10, 20, 40], rateShrinkGames: [10, 20, 40], oppWeight: [0.5, 0.8, 1] }),
        trainFrom, testFrom: addDays(today, -28), minGain: 0.005, minTest: 1000,
        describe: c => changes(live, c) || "same as live", apply: c => `lib/model.js CONFIG: ${changes(live, c)}`,
        patch: c => ({ file: "lib/model.js", object: "CONFIG", set: changed(live, c) }),
        run: cfg => {
          Object.assign(nbaM.CONFIG, cfg); nbaM.clearCache();
          const out = [];
          for (const r of rows) {
            if (r.date < trainFrom) continue;
            const p = nbaM.projectPlayer(index, { playerId: r.playerId, date: r.date, oppId: r.oppId, home: r.home });
            if (!p || p.minutes < 15) continue;
            const loss = ["pts", "reb", "ast"].reduce((s, k) => s + Math.abs(p.stats[k].mean - nbaM.STATS[k].f(r)), 0);
            out.push({ date: r.date, key: `${r.playerId}|${r.gameId}`, loss });
          }
          Object.assign(nbaM.CONFIG, cur); nbaM.clearCache();
          return out;
        },
      });
    }
  }

  // ---------- NFL player projections: average miss, each stat scaled by its typical size ----------
  {
    const rows = await store.list("nfl_boxscores");
    if (rows.length > 1000) {
      const index = nflM.buildIndex(rows), cur = { ...nflM.CONFIG };
      const scale = Object.fromEntries(Object.entries(nflM.STATS).map(([k, s]) => [k, mean(rows.filter(s.need).map(s.f)) || 1]));
      const live = { oppWeight: cur.oppWeight, oppShrinkGames: cur.oppShrinkGames, halfLife: cur.halfLife };
      const trainFrom = addDays(nflStart, 21);
      exps.push({
        id: "nfl-player", title: "NFL player projections", metric: "average miss, each stat relative to its typical value", file: "lib/nfl/model.js CONFIG",
        current: live, candidates: grid({ oppWeight: [0, 0.25, 0.5, 0.75, 1], oppShrinkGames: [3, 6, 12], halfLife: [Infinity, 8] }),
        trainFrom, testFrom: addDays(today, -35), minGain: 0.005, minTest: 300,
        describe: c => changes(live, c) || "same as live", apply: c => `lib/nfl/model.js CONFIG: ${changes(live, c)}`,
        patch: c => ({ file: "lib/nfl/model.js", object: "CONFIG", set: changed(live, c) }),
        run: cfg => {
          Object.assign(nflM.CONFIG, cfg); nflM.clearCache();
          const out = [];
          for (const r of rows) {
            if (r.date < trainFrom) continue;
            const p = nflM.projectPlayer(index, { playerId: r.playerId, date: r.date, oppId: r.oppId, home: r.home });
            if (!p) continue;
            const errs = Object.entries(nflM.STATS).filter(([k, s]) => s.need(r) && p.stats[k]).map(([k, s]) => Math.abs(p.stats[k].mean - s.f(r)) / scale[k]);
            if (errs.length) out.push({ date: r.date, key: `${r.playerId}|${r.gameId}`, loss: mean(errs) });
          }
          Object.assign(nflM.CONFIG, cur); nflM.clearCache();
          return out;
        },
      });
    }
  }

  // ---------- esports: series winner chance ----------
  const etOf = iso => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(iso));
  const bt = (halfLife, lambda, d) => ({ kind: "bt", halfLife, lambda, start: { s: 2 * d, a: 1.5 * d, b: d, c: 0, d: -d }, iters: 12, refitDays: 3, shrink: 1 });
  const elo = (k, d, shrink) => ({ ...esM.ELO, k, start: { s: 1500 + 2 * d, a: 1500 + 1.5 * d, b: 1500 + d, c: 1500, d: 1500 - d }, shrink });
  const label = c => c.kind === "bt" ? `Bradley–Terry half-life ${c.halfLife}d, pull ${c.lambda}, tier gap ${c.start.b}` : `Elo K ${c.k}, tier gap ${c.start.b - 1500}, shrink ${c.shrink}${c.decayDays ? `, decay after ${c.decayDays}d` : ""}`;
  for (const g of Object.keys(ES_GAMES)) {
    const f = esFile(LAB, g);
    if (!fs.existsSync(f)) continue;
    const ms = JSON.parse(fs.readFileSync(f, "utf8")).filter(m => m.teams?.length === 2 && m.begin && m.begin >= "2026-01-01");
    const cur = esM.GAME_ELO[g];
    const cands = [
      ...grid({ H: [60, 120, 240], L: [0.5, 1, 2], d: [0.4, 0.8] }).map(x => bt(x.H, x.L, x.d)),
      ...grid({ k: [12, 20, 32], d: [100, 150], s: [0.8, 1] }).map(x => elo(x.k, x.d, x.s)),
    ].filter(c => JSON.stringify(c) !== JSON.stringify(cur));
    exps.push({
      id: `esports-${g}`, title: `${{ cs2: "CS2", lol: "LoL", valorant: "Valorant", cod: "Call of Duty" }[g]} ratings (match winner)`,
      metric: "log loss of the series-win chance", file: "lib/esports/model.js GAME_ELO",
      current: cur, candidates: cands, trainFrom: "2026-04-01", testFrom: addDays(today, -42), minGain: 0.005, minTest: g === "cod" ? 30 : 80,
      describe: label, apply: c => `lib/esports/model.js GAME_ELO.${g} = ${JSON.stringify(c)}  (${label(c)})`,
      patch: c => ({ file: "lib/esports/model.js", object: "GAME_ELO", entry: g, value: c }),
      run: cfg => {
        const S = { teams: {}, maps: [] }, R = { get: id => S.teams[id] }, out = [];
        for (const m of ms) {
          if (cfg.kind === "bt" && (!S.fitAt || Date.parse(m.begin) - Date.parse(S.fitAt) > cfg.refitDays * 864e5)) esM.refit(S, m.begin, cfg);
          if ("sabc".includes(m.tier || "x") && m.winnerId && !m.forfeit && m.bestOf % 2 === 1) {
            const p = esM.predict(R, m, cfg), y = m.winnerId === m.teams[0].id ? 1 : 0;
            out.push({ date: etOf(m.begin), key: m.id, loss: ll(p.winA, y), right: (p.winA >= 0.5) === (y === 1) });
          }
          esM.apply(S, [m], cfg);
        }
        return out;
      },
      extra: rows => ({ winners: mean(rows.map(r => r.right)) }),
    });
  }
  return exps;
}
