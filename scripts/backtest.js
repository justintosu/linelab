// Walk-forward backtest: for every game from day 15 of the season, project each
// player using only earlier games and compare with what actually happened.
//
// We don't have historical sportsbook lines, so the "line" is a proxy: the
// player's season average before the game, rounded to x.5. Real lines are
// sharper than this, so treat hit rates here as an upper bound.
//
//   npm run backtest            (raw model, calibration = 1)
//   npm run backtest -- 0.8     (apply a calibration shrink)
import * as store from "../lib/store.js";
import { buildIndex, projectPlayer, evaluate, STATS, CONFIG, clearCache } from "../lib/model.js";

CONFIG.calibration = Number(process.argv[2] || 1);
const rows = await store.list("boxscores");
const index = buildIndex(rows);
const dates = [...new Set(rows.map(r => r.date))].sort();
const testDates = dates.slice(14);
clearCache();

const err = { model: [], season: [], last10: [] };
const byStat = {};
const buckets = {}; // calibration: predicted prob bucket -> [hits, n]
let picks = { w: 0, l: 0 }, strong = { w: 0, l: 0 };

for (const date of testDates) {
  for (const r of rows.filter(x => x.date === date)) {
    const proj = projectPlayer(index, { playerId: r.playerId, date, oppId: r.oppId, home: r.home });
    if (!proj || proj.minutes < 15) continue;
    const hist = index.byPlayer.get(r.playerId).filter(x => x.date < date);
    for (const [s, def] of Object.entries(STATS)) {
      const actual = def.f(r);
      const seasonAvg = hist.reduce((t, x) => t + def.f(x), 0) / hist.length;
      const last10 = hist.slice(-10).reduce((t, x) => t + def.f(x), 0) / Math.min(10, hist.length);
      if (s === "pts" || s === "reb" || s === "ast" || s === "pra") {
        err.model.push(Math.abs(proj.stats[s].mean - actual));
        err.season.push(Math.abs(seasonAvg - actual));
        err.last10.push(Math.abs(last10 - actual));
      }
      const line = Math.floor(seasonAvg) + 0.5;
      if (line < 1) continue;
      const ev = evaluate(proj, s, line);
      const hit = ev.side === "over" ? actual > line : actual < line;
      const b = (Math.floor(ev.prob * 20) / 20).toFixed(2);
      (buckets[b] ||= [0, 0]); buckets[b][0] += hit; buckets[b][1]++;
      if (ev.tier !== "pass") {
        hit ? picks.w++ : picks.l++;
        const st = (byStat[def.label] ||= { w: 0, l: 0 }); hit ? st.w++ : st.l++;
      }
      if (ev.tier === "strong") hit ? strong.w++ : strong.l++;
    }
  }
}

const mae = a => (a.reduce((x, y) => x + y, 0) / a.length).toFixed(2);
const pct = o => `${o.w}-${o.l} (${(100 * o.w / (o.w + o.l || 1)).toFixed(1)}%)`;
console.log(`\nBacktest: ${testDates[0]} → ${testDates.at(-1)}, calibration ${CONFIG.calibration}`);
console.log(`\nMean absolute error (pts, reb, ast, PRA combined):`);
console.log(`  model ${mae(err.model)}   season avg ${mae(err.season)}   last-10 avg ${mae(err.last10)}`);
console.log(`\nPicks vs proxy lines (threshold ${CONFIG.pickThreshold}): ${pct(picks)}`);
console.log(`Strong picks (≥ ${CONFIG.strongThreshold}): ${pct(strong)}`);
console.log(`\nBy prop:`); for (const [k, v] of Object.entries(byStat)) console.log(`  ${k.padEnd(14)} ${pct(v)}`);
console.log(`\nCalibration (predicted → actual hit rate):`);
for (const b of Object.keys(buckets).sort()) {
  const [h, n] = buckets[b];
  if (n >= 30) console.log(`  ${b}–${(+b + 0.05).toFixed(2)}  →  ${(100 * h / n).toFixed(1)}%  (n=${n})`);
}
