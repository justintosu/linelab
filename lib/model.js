// NBA player prop projection model.
//
// For a player and stat on a given date, using only games before that date:
//   1. Project minutes: recency-weighted minutes, blended with season average,
//      trimmed on the second night of a back-to-back.
//   2. Project per-minute production: recency-weighted rate, shrunk toward the
//      season rate when the sample is small.
//   3. Adjust for the opponent: how much of that stat the opponent allows vs
//      league average, shrunk toward neutral early in the season.
//   4. Small home/away adjustment.
//   5. If rotation teammates are ruled out, hand part of their minutes to the players who are left
//      (applyAbsences, run by the caller for a whole team at once).
//   6. Turn the mean into a full distribution (negative binomial, with the
//      player's own game-to-game variance shrunk toward a per-stat prior) and
//      read off P(over), P(under), P(push) at the line.

export const STATS = {
  pts:    { label: "Points",        f: r => r.pts,                   disp: 2.0 },
  reb:    { label: "Rebounds",      f: r => r.reb,                   disp: 1.5 },
  ast:    { label: "Assists",       f: r => r.ast,                   disp: 1.5 },
  fg3m:   { label: "3-PT Made",     f: r => r.fg3m,                  disp: 1.2 },
  pra:    { label: "Pts+Rebs+Asts", f: r => r.pts + r.reb + r.ast,   disp: 2.2 },
  pr:     { label: "Pts+Rebs",      f: r => r.pts + r.reb,           disp: 2.1 },
  pa:     { label: "Pts+Asts",      f: r => r.pts + r.ast,           disp: 2.1 },
  ra:     { label: "Rebs+Asts",     f: r => r.reb + r.ast,           disp: 1.6 },
  stocks: { label: "Blks+Stls",     f: r => r.blk + r.stl,           disp: 1.15 },
};

export const CONFIG = {
  minGames: 6,          // need this many prior games to project a player
  minHalfLife: 6,       // games, for minutes
  rateHalfLife: 20,     // games, for per-minute rates
  rateShrinkGames: 20,  // pseudo-games pulling the recent rate toward season rate
  oppShrinkGames: 12,   // pseudo-games pulling opponent factor toward 1
  oppWeight: 0.8,       // how much of the (shrunk) opponent factor to apply
  homeBoost: 0.01,
  b2bMinutes: 0.97,
  pickThreshold: 0.57,  // minimum model probability to publish a pick
  strongThreshold: 0.63,
  absenceMinutes: 0.2,  // share of an absent teammate's minutes handed to the others (chosen on Nov 18-30, checked on Dec 1-10)
  marketWeight: 0.65,   // when a sportsbook line exists, the shown projection is 35% model, 65% market (same split as the picks)
  calibration: 0.9,     // backtest was well calibrated at 1.0 vs proxy lines; real lines are sharper, so shrink a little
};

// ---------- helpers ----------
const decayWeights = (n, halfLife) => Array.from({ length: n }, (_, i) => Math.pow(0.5, (n - 1 - i) / halfLife));
function wmean(vals, w) {
  let s = 0, ws = 0;
  for (let i = 0; i < vals.length; i++) { s += vals[i] * w[i]; ws += w[i]; }
  return ws ? s / ws : 0;
}
const mean = a => a.reduce((x, y) => x + y, 0) / (a.length || 1);
const variance = a => { const m = mean(a); return a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1); };

function lgamma(x) { // Lanczos
  const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  x -= 1;
  let a = c[0];
  const t = x + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Probability mass for 0..K under negative binomial (or Poisson if var <= mean). */
function pmf(mu, v) {
  mu = Math.max(mu, 0.05);
  const K = Math.ceil(mu + 10 * Math.sqrt(Math.max(v, mu)) + 10);
  const out = new Array(K + 1);
  if (v <= mu * 1.0001) {
    for (let k = 0; k <= K; k++) out[k] = Math.exp(k * Math.log(mu) - mu - lgamma(k + 1));
  } else {
    const r = (mu * mu) / (v - mu), p = mu / v; // success prob p, size r
    for (let k = 0; k <= K; k++) out[k] = Math.exp(lgamma(k + r) - lgamma(k + 1) - lgamma(r) + r * Math.log(p) + k * Math.log(1 - p));
  }
  return out;
}

export function probabilities(mu, v, line) {
  const p = pmf(mu, v);
  let over = 0, under = 0, push = 0;
  p.forEach((pk, k) => { if (k > line) over += pk; else if (k < line) under += pk; else push += pk; });
  const tot = over + under + push;
  return { over: over / tot, under: under / tot, push: push / tot };
}

// ---------- index over box scores ----------
/** Build a lookup over box-score rows so projections can be made "as of" any date. */
export function buildIndex(rows) {
  const byPlayer = new Map();
  const teamGames = new Map(); // teamId -> [{date, allowed:{stat:val}}]
  const byGameTeam = new Map();
  for (const r of rows) {
    if (!byPlayer.has(r.playerId)) byPlayer.set(r.playerId, []);
    byPlayer.get(r.playerId).push(r);
    const k = `${r.gameId}|${r.oppId}`; // stats this row's opponent allowed
    if (!byGameTeam.has(k)) byGameTeam.set(k, { teamId: r.oppId, date: r.date, allowed: Object.fromEntries(Object.keys(STATS).map(s => [s, 0])) });
    const g = byGameTeam.get(k);
    for (const [s, def] of Object.entries(STATS)) g.allowed[s] += def.f(r);
  }
  for (const arr of byPlayer.values()) arr.sort((a, b) => a.date.localeCompare(b.date));
  for (const g of byGameTeam.values()) {
    if (!teamGames.has(g.teamId)) teamGames.set(g.teamId, []);
    teamGames.get(g.teamId).push(g);
  }
  for (const arr of teamGames.values()) arr.sort((a, b) => a.date.localeCompare(b.date));
  return { byPlayer, teamGames };
}

function oppFactors(index, oppId, date) {
  const league = {}, n = {};
  for (const arr of index.teamGames.values()) {
    for (const g of arr) {
      if (g.date >= date) break;
      for (const s in g.allowed) { league[s] = (league[s] || 0) + g.allowed[s]; n[s] = (n[s] || 0) + 1; }
    }
  }
  const games = (index.teamGames.get(oppId) || []).filter(g => g.date < date);
  const out = {};
  for (const s of Object.keys(STATS)) {
    const lg = n[s] ? league[s] / n[s] : 0;
    if (!lg || !games.length) { out[s] = 1; continue; }
    const raw = mean(games.map(g => g.allowed[s])) / lg;
    const shrunk = 1 + (raw - 1) * (games.length / (games.length + CONFIG.oppShrinkGames));
    out[s] = 1 + (shrunk - 1) * CONFIG.oppWeight;
  }
  return out;
}

/** Cache opponent factors per (opp, date) – they are reused for every player in a game. */
const oppCache = new Map();
function getOpp(index, oppId, date) {
  const k = `${oppId}|${date}`;
  if (!oppCache.has(k)) oppCache.set(k, oppFactors(index, oppId, date));
  return oppCache.get(k);
}
export function clearCache() { oppCache.clear(); }

/**
 * Project one player for a game.
 * @returns {null | {games, minutes, stats: {[stat]: {mean, var}}}}
 */
export function projectPlayer(index, { playerId, date, oppId, home }) {
  const hist = (index.byPlayer.get(playerId) || []).filter(r => r.date < date);
  if (hist.length < CONFIG.minGames) return null;
  const recent = hist.slice(-25);

  // minutes
  const mins = recent.map(r => r.min);
  let minutes = 0.7 * wmean(mins, decayWeights(mins.length, CONFIG.minHalfLife)) + 0.3 * mean(hist.map(r => r.min));
  const last = hist[hist.length - 1];
  const daysRest = (Date.parse(date) - Date.parse(last.date)) / 864e5;
  if (daysRest <= 1) minutes *= CONFIG.b2bMinutes;

  const opp = oppId ? getOpp(index, oppId, date) : {};
  const w = decayWeights(recent.length, CONFIG.rateHalfLife).map((x, i) => x * recent[i].min);
  const seasonMin = hist.reduce((s, r) => s + r.min, 0);
  const stats = {};
  for (const [s, def] of Object.entries(STATS)) {
    const vals = recent.map(def.f);
    const recentRate = wmean(vals.map((v, i) => v / Math.max(recent[i].min, 1)), w);
    const seasonRate = hist.reduce((t, r) => t + def.f(r), 0) / Math.max(seasonMin, 1);
    const k = CONFIG.rateShrinkGames;
    const rate = (recentRate * recent.length + seasonRate * k) / (recent.length + k);
    let mu = rate * minutes * (opp[s] || 1) * (1 + (home ? CONFIG.homeBoost : -CONFIG.homeBoost));
    // variance: player's own spread (scaled to projected mean) shrunk toward prior dispersion
    const empVar = variance(vals) * (mean(vals) ? mu / Math.max(mean(vals), 0.1) : 1);
    const prior = def.disp * Math.max(mu, 0.3);
    const wv = hist.length / (hist.length + 15);
    stats[s] = { mean: mu, var: Math.max(mu * 1.01, wv * empVar + (1 - wv) * prior) };
  }
  return { games: hist.length, minutes, stats, last5: hist.slice(-5) };
}

/**
 * Teammates ruled out: give the remaining players a share of the absent players' minutes, in proportion to
 * their own minutes, and scale their stats with it. `absent` = [{min, share}], where share is how much of the
 * team's recent games the absent player played (if he's already been out a while, the others' recent numbers
 * already reflect it).
 */
export function applyAbsences(projs, absent) {
  const vacated = absent.reduce((t, a) => t + a.share * a.min, 0);
  const total = projs.reduce((t, p) => t + p.minutes, 0);
  if (!vacated || !total) return;
  for (const p of projs) {
    const m = Math.min(42, p.minutes + CONFIG.absenceMinutes * vacated * p.minutes / total), k = m / p.minutes;
    for (const s of Object.values(p.stats)) { s.mean *= k; s.var *= k; }
    p.minutes = m;
  }
}

// inverse standard normal CDF (Acklam)
function invNorm(p) {
  const a = [-39.6968302866538, 220.946098424521, -275.928510446969, 138.357751867269, -30.6647980661472, 2.50662827745924];
  const b = [-54.4760987982241, 161.585836858041, -155.698979859887, 66.8013118877197, -13.2806815528857];
  const c = [-0.00778489400243029, -0.322396458041136, -2.40075827716184, -2.54973253934373, 4.37466414146497, 2.93816398269878];
  const d = [0.00778469570904146, 0.32246712907004, 2.445134137143, 3.75440866190742];
  const lo = 0.02425;
  if (p < lo) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - lo) return -invNorm(1 - p);
  const q = p - 0.5, r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/**
 * Projection that uses the sportsbook too. The market's implied average is the line moved by how far its
 * no-vig over chance is from 50%, in units of the player's spread. On Dec 10 that implied average missed
 * by 3.13 on average against 3.29 for the box-score model, so the shown projection leans on it.
 */
export function blendedProjection(proj, stat, line, marketOver) {
  const s = proj.stats[stat];
  if (line == null || marketOver == null) return +s.mean.toFixed(1);
  const implied = Math.max(0, line + invNorm(Math.min(0.95, Math.max(0.05, marketOver))) * Math.sqrt(s.var));
  return +((1 - CONFIG.marketWeight) * s.mean + CONFIG.marketWeight * implied).toFixed(1);
}

/** Evaluate a line: returns the pick side and calibrated probability. */
export function evaluate(proj, stat, line) {
  const s = proj.stats[stat];
  const p = probabilities(s.mean, s.var, line);
  const decisive = p.over + p.under;
  const rawOver = p.over / decisive;
  const over = 0.5 + (rawOver - 0.5) * CONFIG.calibration;
  const side = over >= 0.5 ? "over" : "under";
  const prob = side === "over" ? over : 1 - over;
  return {
    projection: +s.mean.toFixed(1),
    side,
    prob: +prob.toFixed(3),
    pPush: +p.push.toFixed(3),
    edge: +(s.mean - line).toFixed(1),
    tier: prob >= CONFIG.strongThreshold ? "strong" : prob >= CONFIG.pickThreshold ? "pick" : "pass",
  };
}
