// Team model for game picks (moneyline, spread, total).
//
// Every team gets an offense and a defense rating, fit to this season's final scores:
//   home points = avg + homeEdge/2 + offense(home) − defense(away)
//   away points = avg − homeEdge/2 + offense(away) − defense(home)
// Recent games count more, and ratings are shrunk toward average so a few games can't swing them.
// The predicted margin and total, with a normal spread around each, give the chance of every outcome.

export const TEAM_CONFIG = {
  halfLifeDays: 40,  // a game this many days old counts half as much
  shrink: 6,         // ratings act as if every team also played this many perfectly average games
  b2b: 1,            // points lost by a team on the second night of a back-to-back
  sdMargin: 14.3,    // spread of the actual margin around the prediction (measured in the backtest)
  sdTotal: 18.6,     // same for the total
  iterations: 60,
};

const DAY = 864e5;

/** Fit ratings from final games played before `date`. */
export function fitRatings(games, date, cfg = TEAM_CONFIG) {
  const past = games.filter(g => g.final && g.date < date && g.seasonType !== 1 && g.home.score + g.away.score > 0);
  const t0 = Date.parse(date);
  const w = past.map(g => Math.pow(0.5, (t0 - Date.parse(g.date)) / DAY / cfg.halfLifeDays));
  const W = w.reduce((a, b) => a + b, 0) || 1;
  const avg = past.reduce((s, g, i) => s + w[i] * (g.home.score + g.away.score) / 2, 0) / W || (cfg.avgDefault ?? 113);
  const homeEdge = past.reduce((s, g, i) => s + w[i] * (g.home.score - g.away.score), 0) / W || 2;
  const off = {}, def = {}, names = {};
  for (const g of past) for (const t of [g.home, g.away]) { off[t.id] ??= 0; def[t.id] ??= 0; names[t.id] = t.abbr; }
  // Alternate between solving offense and defense; each is a weighted, shrunk average of residuals.
  for (let it = 0; it < cfg.iterations; it++) {
    for (const [ratings, solve] of [[off, "off"], [def, "def"]]) {
      const num = {}, den = {};
      past.forEach((g, i) => {
        for (const [me, them, sign] of [[g.home, g.away, 1], [g.away, g.home, -1]]) {
          const myBase = avg + sign * homeEdge / 2, theirBase = avg - sign * homeEdge / 2;
          // offense: how much more I scored than expected, given their defense
          // defense: how much less they scored than expected, given their offense
          const r = solve === "off" ? me.score - myBase + def[them.id] : theirBase + off[them.id] - them.score;
          num[me.id] = (num[me.id] || 0) + w[i] * r; den[me.id] = (den[me.id] || 0) + w[i];
        }
      });
      for (const id in ratings) ratings[id] = (num[id] || 0) / ((den[id] || 0) + cfg.shrink);
    }
  }
  // Last game date per team, for back-to-backs.
  const lastPlayed = {};
  for (const g of games.filter(g => g.date < date && g.seasonType !== 1)) for (const t of [g.home, g.away]) if (!lastPlayed[t.id] || g.date > lastPlayed[t.id]) lastPlayed[t.id] = g.date;
  return { avg, homeEdge, off, def, names, lastPlayed, games: past.length };
}

const prevDay = date => new Date(Date.parse(date) - DAY).toISOString().slice(0, 10);

/** Predicted score for one game. */
export function predict(R, { date, home, away }, cfg = TEAM_CONFIG) {
  const b2bH = R.lastPlayed[home.id] === prevDay(date) ? cfg.b2b : 0;
  const b2bA = R.lastPlayed[away.id] === prevDay(date) ? cfg.b2b : 0;
  const hs = R.avg + R.homeEdge / 2 + (R.off[home.id] || 0) - (R.def[away.id] || 0) - b2bH;
  const as = R.avg - R.homeEdge / 2 + (R.off[away.id] || 0) - (R.def[home.id] || 0) - b2bA;
  const margin = hs - as, total = hs + as;
  return {
    homeScore: +hs.toFixed(1), awayScore: +as.toFixed(1),
    margin: +margin.toFixed(1), total: +total.toFixed(1),
    homeWin: +cdf(margin / cfg.sdMargin).toFixed(3),
    sdMargin: cfg.sdMargin, sdTotal: cfg.sdTotal,
    b2b: { home: !!b2bH, away: !!b2bA },
  };
}

/** P(home margin > x), P(total > x). Half-point lines can't push; whole-number pushes are ignored (rare). */
export const pHomeCovers = (pred, homeSpread) => cdf((pred.margin + homeSpread) / (pred.sdMargin ?? TEAM_CONFIG.sdMargin));
export const pOver = (pred, line) => 1 - cdf((line - pred.total) / (pred.sdTotal ?? TEAM_CONFIG.sdTotal));

// Standard normal CDF (Abramowitz–Stegun 7.1.26).
export function cdf(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}
