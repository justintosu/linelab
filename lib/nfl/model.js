// NFL player prop model.
//
// For a player and stat, using only games before the date:
//   1. Recent form: per-game values weighted toward recent games.
//   2. Opponent: how much of that stat the opponent gives up per game vs league average, shrunk toward
//      neutral and applied partially.
//   3. Spread around the mean: the player's own game-to-game spread, shrunk toward a typical spread for
//      that stat. Yards use a normal curve; counts (catches, completions, TDs) a negative binomial.
import { probabilities } from "../model.js";
import { cdf } from "../teams.js";

export const STATS = {
  passYds:    { label: "Pass Yards",      f: r => r.passYds,             kind: "yards", cv: 0.27, need: r => r.passAtt >= 10 },
  passTd:     { label: "Pass TDs",        f: r => r.passTd,              kind: "count", disp: 1.0, need: r => r.passAtt >= 10 },
  passCmp:    { label: "Completions",     f: r => r.passCmp,             kind: "count", disp: 1.0, need: r => r.passAtt >= 10 },
  rushYds:    { label: "Rush Yards",      f: r => r.rushYds,             kind: "yards", cv: 0.54, need: r => r.rushAtt >= 3 },
  rec:        { label: "Receptions",      f: r => r.rec,                 kind: "count", disp: 1.0, need: r => r.tgt >= 2 },
  recYds:     { label: "Receiving Yards", f: r => r.recYds,              kind: "yards", cv: 0.63, need: r => r.tgt >= 2 },
  rushRecYds: { label: "Rush+Rec Yards",  f: r => r.rushYds + r.recYds,  kind: "yards", cv: 0.50, need: r => r.rushAtt + r.tgt >= 4 },
};

export const CONFIG = {
  minGames: 3,
  halfLife: Infinity,   // plain average of his games in that role: recency didn't help on weeks 4-9
  oppShrinkGames: 6,
  oppWeight: 0.5,
  homeBoost: 0.015,
  varPriorGames: 6,     // how fast the player's own spread takes over from the typical spread
  calibration: 0.8,     // chosen on weeks 4-9 (with the spreads above); improved Brier on weeks 10-14
  marketWeight: 0.65,   // shown projection: 35% model, 65% the line's implied average (as for the NBA)
};

const mean = a => a.reduce((x, y) => x + y, 0) / (a.length || 1);
const variance = a => { const m = mean(a); return a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1); };
const wmean = (v, halfLife) => { let s = 0, ws = 0; v.forEach((x, i) => { const w = Math.pow(0.5, (v.length - 1 - i) / halfLife); s += w * x; ws += w; }); return ws ? s / ws : 0; };

export function buildIndex(rows) {
  const byPlayer = new Map(), allowed = new Map(); // teamId -> [{date, gameId, stat totals given up}]
  const byGame = new Map();
  for (const r of rows) {
    if (!byPlayer.has(r.playerId)) byPlayer.set(r.playerId, []);
    byPlayer.get(r.playerId).push(r);
    const k = `${r.gameId}|${r.oppId}`;
    if (!byGame.has(k)) byGame.set(k, { teamId: r.oppId, date: r.date, tot: Object.fromEntries(Object.keys(STATS).map(s => [s, 0])) });
    for (const [s, def] of Object.entries(STATS)) byGame.get(k).tot[s] += def.f(r);
  }
  for (const a of byPlayer.values()) a.sort((x, y) => x.date.localeCompare(y.date));
  for (const g of byGame.values()) { if (!allowed.has(g.teamId)) allowed.set(g.teamId, []); allowed.get(g.teamId).push(g); }
  for (const a of allowed.values()) a.sort((x, y) => x.date.localeCompare(y.date));
  return { byPlayer, allowed };
}

const oppCache = new Map();
export const clearCache = () => oppCache.clear();
function oppFactors(index, oppId, date) {
  const k = `${oppId}|${date}`;
  if (oppCache.has(k)) return oppCache.get(k);
  const league = {}; let n = 0;
  for (const arr of index.allowed.values()) for (const g of arr) { if (g.date >= date) break; n++; for (const s in g.tot) league[s] = (league[s] || 0) + g.tot[s]; }
  const mine = (index.allowed.get(oppId) || []).filter(g => g.date < date);
  const out = {};
  for (const s of Object.keys(STATS)) {
    const lg = n ? league[s] / n : 0;
    if (!lg || !mine.length) { out[s] = 1; continue; }
    const raw = mean(mine.map(g => g.tot[s])) / lg;
    const shrunk = 1 + (raw - 1) * mine.length / (mine.length + CONFIG.oppShrinkGames);
    out[s] = 1 + (shrunk - 1) * CONFIG.oppWeight;
  }
  oppCache.set(k, out);
  return out;
}

/** @returns {null | {games, stats: {[stat]: {mean, var, games}}, last5}} */
export function projectPlayer(index, { playerId, date, oppId, home }) {
  const hist = (index.byPlayer.get(playerId) || []).filter(r => r.date < date);
  if (hist.length < CONFIG.minGames) return null;
  const opp = oppId ? oppFactors(index, oppId, date) : {};
  const stats = {};
  for (const [s, def] of Object.entries(STATS)) {
    // Only games where he had that role (a receiver's rare carry doesn't make him a runner).
    const rel = hist.filter(def.need);
    if (rel.length < 2) continue;
    // If he hasn't had the role lately, he probably doesn't have it now.
    if (!hist.slice(-3).some(def.need)) continue;
    const vals = rel.map(def.f);
    const mu = wmean(vals, def.halfLife ?? CONFIG.halfLife) * (opp[s] || 1) * (1 + (home ? CONFIG.homeBoost : -CONFIG.homeBoost));
    const emp = variance(vals) * (mean(vals) ? (mu / Math.max(mean(vals), 0.1)) ** 2 : 1);
    const prior = def.kind === "yards" ? (def.cv * Math.max(mu, 5)) ** 2 : def.disp * Math.max(mu, 0.3) * 1.3;
    const w = rel.length / (rel.length + CONFIG.varPriorGames);
    stats[s] = { mean: mu, var: Math.max(def.kind === "count" ? mu * 1.01 : 1, w * emp + (1 - w) * prior), games: rel.length };
  }
  if (!Object.keys(stats).length) return null;
  return { games: hist.length, stats, last5: hist.slice(-5) };
}

/** P(over) for a line. */
export function pOverRaw(st, kind, line) {
  if (kind === "yards") return 1 - cdf((line - st.mean) / Math.sqrt(st.var));
  const p = probabilities(st.mean, st.var, line);
  return p.over / (p.over + p.under);
}

export function evaluate(proj, stat, line) {
  const st = proj.stats[stat];
  const over = 0.5 + (pOverRaw(st, STATS[stat].kind, line) - 0.5) * CONFIG.calibration;
  const side = over >= 0.5 ? "over" : "under";
  const prob = side === "over" ? over : 1 - over;
  return { projection: +st.mean.toFixed(1), side, prob: +prob.toFixed(3), pPush: 0, edge: +(st.mean - line).toFixed(1) };
}

// inverse normal (for the market's implied average)
function invNorm(p) {
  let lo = -6, hi = 6;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (cdf(m) < p) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
export function blendedProjection(proj, stat, line, marketOver) {
  const st = proj.stats[stat];
  if (line == null || marketOver == null) return +st.mean.toFixed(1);
  const implied = Math.max(0, line + invNorm(Math.min(0.95, Math.max(0.05, marketOver))) * Math.sqrt(st.var));
  return +((1 - CONFIG.marketWeight) * st.mean + CONFIG.marketWeight * implied).toFixed(1);
}

// Chosen on weeks 4-9 of 2026; on weeks 10-14 it picked 64% of winners (Brier 0.224 vs 0.251 with no ratings).
export const NFL_TEAM_CONFIG = {
  halfLifeDays: 30,
  shrink: 3,
  b2b: 0,
  sdMargin: 12.3,   // measured on weeks 4-9
  sdTotal: 13.6,
  iterations: 60,
  avgDefault: 22,
};
