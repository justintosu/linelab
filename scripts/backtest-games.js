// Walk-forward backtest of the team model: every game from Nov 1 is predicted using only earlier games.
//   npm run backtest:games
//   npm run backtest:games -- sweep     (try a few settings)
import * as store from "../lib/store.js";
import { fitRatings, predict, TEAM_CONFIG } from "../lib/teams.js";

const games = (await store.list("games")).filter(g => g.final && g.seasonType !== 1 && g.home.score + g.away.score > 0);
const dates = [...new Set(games.map(g => g.date))].sort().filter(d => d >= "2026-11-01");

function run() {
  const out = [];
  for (const date of dates) {
    const R = fitRatings(games, date);
    for (const g of games.filter(x => x.date === date)) {
      const p = predict(R, { date, home: g.home, away: g.away });
      out.push({ p, margin: g.home.score - g.away.score, total: g.home.score + g.away.score, base: { margin: R.homeEdge, total: 2 * R.avg } });
    }
  }
  const mae = f => out.reduce((s, x) => s + Math.abs(f(x)), 0) / out.length;
  const sd = f => Math.sqrt(out.reduce((s, x) => s + f(x) ** 2, 0) / out.length);
  const brier = out.reduce((s, x) => s + (x.p.homeWin - (x.margin > 0 ? 1 : 0)) ** 2, 0) / out.length;
  const right = out.filter(x => (x.p.homeWin > 0.5) === (x.margin > 0)).length;
  return { out, n: out.length, maeMargin: mae(x => x.p.margin - x.margin), baseMargin: mae(x => x.base.margin - x.margin),
    maeTotal: mae(x => x.p.total - x.total), baseTotal: mae(x => x.base.total - x.total),
    sdMargin: sd(x => x.p.margin - x.margin), sdTotal: sd(x => x.p.total - x.total), brier, winners: right / out.length };
}

if (process.argv[2] === "sweep") {
  for (const hl of [20, 40, 80]) for (const sh of [1, 3, 6]) for (const b2b of [0, 1.5]) {
    Object.assign(TEAM_CONFIG, { halfLifeDays: hl, shrink: sh, b2b });
    const r = run();
    console.log(`halfLife ${hl} shrink ${sh} b2b ${b2b}: margin MAE ${r.maeMargin.toFixed(2)}  total MAE ${r.maeTotal.toFixed(2)}  brier ${r.brier.toFixed(4)}`);
  }
} else {
  const r = run();
  console.log(`Team model backtest: ${dates[0]} → ${dates.at(-1)}, ${r.n} games\n`);
  console.log(`Margin MAE   model ${r.maeMargin.toFixed(2)}   home-edge only ${r.baseMargin.toFixed(2)}   (sd of misses ${r.sdMargin.toFixed(1)})`);
  console.log(`Total MAE    model ${r.maeTotal.toFixed(2)}   league average ${r.baseTotal.toFixed(2)}   (sd of misses ${r.sdTotal.toFixed(1)})`);
  console.log(`Winners picked ${(100 * r.winners).toFixed(1)}%   Brier ${r.brier.toFixed(4)} (0.25 = coin flip)\n`);
  console.log("Win-chance calibration (predicted favourite's chance → actual):");
  const b = {};
  for (const x of r.out) {
    const fav = Math.max(x.p.homeWin, 1 - x.p.homeWin), won = x.p.homeWin >= 0.5 ? x.margin > 0 : x.margin < 0;
    const k = Math.min(9, Math.floor(fav * 10)) / 10;
    (b[k] ||= [0, 0])[0] += won; b[k][1]++;
  }
  for (const k of Object.keys(b).sort()) console.log(`  ${(+k * 100).toFixed(0)}–${(+k * 100 + 10).toFixed(0)}%  →  ${(100 * b[k][0] / b[k][1]).toFixed(1)}%  (n=${b[k][1]})`);
}
