// Esports team model: Elo ratings fit to every map played, then series odds from the per-map chance.
//
//   P(win a map) = 1 / (1 + 10^((Rb − Ra) / 400))
//   After each map, both ratings move by K × (result − expected). New teams move faster, and start
//   from a rating based on the tier of event they first appear in.
//   Best-of-N: the chance of winning ceil(N/2) maps first, from the per-map chance.

export const ELO = {
  k: 16,
  newTeamMaps: 10,      // a team's first maps count double, so new teams find their level quickly
  start: { s: 1700, a: 1650, b: 1600, c: 1500, d: 1400 },
  decayDays: 0,         // after a break this long, pull the rating back toward its starting level
  decayKeep: 0.75,
  shrink: 1,            // < 1 softens every probability toward 50%
};

// Per game, chosen on Apr–Aug 2026 and tested on Sep–Dec (matches in tier S/A/B events, both teams 8+ maps):
//   CS2       Brier 0.234 (coin flip 0.25), picks rated 60%+ won 68% of 230 → picks on
//   LoL       Brier 0.237, picks rated 60%+ won 64% of 81              → picks on
//   CoD       Brier 0.240, but only 44 matches and overconfident        → predictions only
//   Valorant  Brier 0.254, no better than a coin flip                   → predictions only
export const GAME_ELO = {
  cs2: { ...ELO, k: 12 },
  lol: { ...ELO, k: 16 },
  cod: { ...ELO, k: 16, newTeamMaps: 20 },
  valorant: { ...ELO, k: 24, decayDays: 21, decayKeep: 0.75, shrink: 0.7 },
};

/**
 * Apply finished matches, oldest first, to a ratings state {teamId: {rating, start, maps, last, name, acronym}}.
 * Incremental: the state can be saved and later matches applied on top. Mutates and returns `state`.
 */
export function apply(state, matches, cfg = ELO) {
  const team = (t, tier) => {
    const X = (state[t.id] ||= { rating: cfg.start[tier] ?? 1500, start: cfg.start[tier] ?? 1500, maps: 0, last: null });
    X.name = t.name; X.acronym = t.acronym;
    return X;
  };
  const rest = (X, when) => {
    if (cfg.decayDays && X.last && (Date.parse(when) - Date.parse(X.last)) / 864e5 > cfg.decayDays) X.rating = X.start + (X.rating - X.start) * cfg.decayKeep;
  };
  const ms = matches.filter(m => m.status === "finished" && m.begin && m.teams.length === 2).sort((a, b) => a.begin.localeCompare(b.begin));
  for (const m of ms) {
    const [A, B] = m.teams.map(t => team(t, m.tier));
    rest(A, m.begin); rest(B, m.begin);
    for (const w of m.maps) {
      const ea = 1 / (1 + Math.pow(10, (B.rating - A.rating) / 400)), sa = w === m.teams[0].id ? 1 : w === m.teams[1].id ? 0 : null;
      if (sa == null) continue;
      const ka = cfg.k * (A.maps < cfg.newTeamMaps ? 2 : 1), kb = cfg.k * (B.maps < cfg.newTeamMaps ? 2 : 1);
      A.rating += ka * (sa - ea); B.rating -= kb * (sa - ea);
      A.maps++; B.maps++;
    }
    A.last = B.last = m.begin;
  }
  return state;
}

/** Ratings from finished matches before `beforeIso`, as a Map keyed by team id. */
export function fit(matches, beforeIso, cfg = ELO) {
  const st = apply({}, matches.filter(m => m.begin && m.begin < beforeIso), cfg);
  return new Map(Object.entries(st).map(([id, t]) => [id, { id, ...t }]));
}

const C = (n, k) => { let r = 1; for (let i = 1; i <= k; i++) r = r * (n - k + i) / i; return r; };
/** P(team A wins a best-of-n) given per-map chance p. Even n (a draw is possible) → chance of winning outright. */
export function seriesWin(p, n = 1) {
  if (!n || n === 1) return p;
  const need = Math.floor(n / 2) + 1;
  let s = 0;
  for (let k = 0; k < need && k <= n - need; k++) s += C(need - 1 + k, k) * Math.pow(p, need) * Math.pow(1 - p, k);
  return s;
}
/** Chance a best-of-n ends without going the distance (e.g. 2–0 in a Bo3). */
export function sweep(p, n) {
  if (!n || n % 2 === 0 || n === 1) return null;
  const need = Math.floor(n / 2) + 1;
  // the series ends before the last map if someone wins `need` maps out of n-1
  let s = 0;
  for (let k = 0; k < need - 1 + 1 && k <= n - 1 - need; k++) s += C(need - 1 + k, k) * (Math.pow(p, need) * Math.pow(1 - p, k) + Math.pow(1 - p, need) * Math.pow(p, k));
  return s;
}

/** Prediction for a match: per-map chance, series chance, likeliest score. */
export function predict(ratings, m, cfg = ELO) {
  const [a, b] = m.teams;
  const ra = ratings.get(a.id), rb = ratings.get(b.id);
  const Ra = ra?.rating ?? cfg.start[m.tier] ?? 1500, Rb = rb?.rating ?? cfg.start[m.tier] ?? 1500;
  const p = 1 / (1 + Math.pow(10, (Rb - Ra) * cfg.shrink / 400));
  const n = m.bestOf || 1;
  const winA = seriesWin(p, n);
  // likeliest final map score for the favourite
  const need = Math.floor(n / 2) + 1, fav = p >= 0.5 ? 0 : 1, q = fav === 0 ? p : 1 - p;
  let best = null;
  if (n % 2) for (let k = 0; k < need; k++) { const pr = C(need - 1 + k, k) * Math.pow(q, need) * Math.pow(1 - q, k); if (!best || pr > best.p) best = { k, p: pr }; }
  return {
    pMap: +p.toFixed(3), winA: +winA.toFixed(3), winB: +(n % 2 ? 1 - winA : seriesWin(1 - p, n)).toFixed(3),
    sweep: sweep(p, n) == null ? null : +sweep(p, n).toFixed(3),
    score: best ? (fav === 0 ? `${need}–${best.k}` : `${best.k}–${need}`) : null,
    ratings: [Math.round(Ra), Math.round(Rb)], maps: [ra?.maps || 0, rb?.maps || 0],
  };
}
