// Prop lines. Two sources:
//  1. Manual lines you enter (POST /api/lines or `npm run lines -- add ...`).
//  2. The Odds API (https://the-odds-api.com) if ODDS_API_KEY is set — consensus
//     sportsbook player-prop lines plus the market's no-vig over probability.
import * as store from "./store.js";

export const normName = s => (s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/[.'’-]/g, "").replace(/\b(jr|sr|ii|iii|iv)\b/g, "").replace(/\s+/g, " ").trim();

const MARKETS = {
  player_points: "pts", player_rebounds: "reb", player_assists: "ast", player_threes: "fg3m",
  player_points_rebounds_assists: "pra", player_points_rebounds: "pr", player_points_assists: "pa",
  player_rebounds_assists: "ra", player_blocks_steals: "stocks",
};

const americanToProb = o => (o > 0 ? 100 / (o + 100) : -o / (-o + 100));
const median = a => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

const NFL_MARKETS = {
  player_pass_yds: "passYds", player_pass_tds: "passTd", player_pass_completions: "passCmp",
  player_rush_yds: "rushYds", player_receptions: "rec", player_reception_yds: "recYds",
  player_rush_reception_yds: "rushRecYds",
};

// Per sport: Odds API key, prop markets, which ones to request by default, and where lines are stored.
export const SPORTS = {
  nba: { odds: "basketball_nba", markets: MARKETS, env: "ODDS_MARKETS", defaults: "pts,reb,ast,fg3m,pra", col: c => c },
  nfl: { odds: "americanfootball_nfl", markets: NFL_MARKETS, env: "NFL_ODDS_MARKETS", defaults: "passYds,rushYds,rec,recYds", col: c => `nfl_${c}` },
};

// Which prop types to request. Each one costs 1 credit per game, so keep this short on the free tier.
// ODDS_MARKETS=pts,reb,ast,fg3m,pra (NBA default), NFL_ODDS_MARKETS=passYds,rushYds,rec,recYds — or "all".
function wantedMarkets(sp) {
  const want = (process.env[sp.env] || sp.defaults).split(",").map(s => s.trim()).filter(Boolean);
  return Object.keys(sp.markets).filter(k => want.includes("all") || want.includes(sp.markets[k]));
}
// Which sportsbook's number to use as the line when it has one (falls back to the most common number).
const LINE_BOOK = (process.env.ODDS_LINE_BOOK || "draftkings").toLowerCase();
const etOf = iso => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(iso));

async function fromOddsApi(date, log, sp) {
  const key = process.env.ODDS_API_KEY;
  if (!key) return [];
  const base = (process.env.ODDS_API_BASE || "https://api.the-odds-api.com/v4") + `/sports/${sp.odds}`;
  const evRes = await fetch(`${base}/events?apiKey=${encodeURIComponent(key)}`);
  if (evRes.status === 401) throw new Error("Odds API rejected the key (401) — check ODDS_API_KEY");
  if (!evRes.ok) throw new Error(`Odds API events ${evRes.status}: ${await evRes.text()}`);
  const now = Date.now();
  const events = (await evRes.json()).filter(e => etOf(e.commence_time) === date && Date.parse(e.commence_time) > now);
  const markets = wantedMarkets(sp);
  log(`Odds API: ${events.length} upcoming games on ${date}, ${markets.length} prop types (≈${events.length * markets.length} credits)`);
  const out = [];
  let remaining = evRes.headers.get("x-requests-remaining");
  for (const e of events) {
    const r = await fetch(`${base}/events/${e.id}/odds?apiKey=${encodeURIComponent(key)}&regions=us&oddsFormat=american&markets=${markets.join(",")}`);
    remaining = r.headers.get("x-requests-remaining") ?? remaining;
    if (r.status === 429 || r.status === 402) { log(`Odds API: out of credits or rate limited (${r.status}) — stopping`); break; }
    if (!r.ok) { log(`Odds API: ${e.away_team} @ ${e.home_team} failed (${r.status})`); continue; }
    const odds = await r.json();
    const agg = new Map(); // player|stat -> {quotes: [{book, point, over}]}
    for (const bk of odds.bookmakers || []) {
      for (const m of bk.markets || []) {
        const stat = sp.markets[m.key];
        if (!stat) continue;
        const byPlayer = {};
        for (const o of m.outcomes) (byPlayer[o.description] ||= {})[o.name.toLowerCase()] = o;
        for (const [player, sides] of Object.entries(byPlayer)) {
          if (!sides.over || !sides.under || sides.over.point !== sides.under.point) continue;
          const po = americanToProb(sides.over.price), pu = americanToProb(sides.under.price);
          const k = `${player}|${stat}`;
          if (!agg.has(k)) agg.set(k, { player, stat, quotes: [] });
          agg.get(k).quotes.push({ book: bk.key, point: sides.over.point, over: po / (po + pu) }); // no-vig P(over)
        }
      }
    }
    for (const a of agg.values()) {
      // The line: the preferred book's number if it has one, otherwise the most common number across books.
      const pref = a.quotes.find(q => q.book === LINE_BOOK);
      let line, lineBook;
      if (pref) { line = pref.point; lineBook = LINE_BOOK; }
      else {
        const counts = {};
        for (const q of a.quotes) counts[q.point] = (counts[q.point] || 0) + 1;
        const mid = median(a.quotes.map(q => q.point));
        line = Number(Object.keys(counts).sort((x, y) => counts[y] - counts[x] || Math.abs(x - mid) - Math.abs(y - mid))[0]);
        lineBook = "consensus";
      }
      // Market view at that exact number: average no-vig P(over) of every book hanging the same line.
      const same = a.quotes.filter(q => q.point === line);
      out.push({
        id: `${date}|${normName(a.player)}|${a.stat}`,
        date, player: a.player, stat: a.stat, line, lineBook,
        marketOver: +(same.reduce((s, q) => s + q.over, 0) / same.length).toFixed(3),
        books: same.length,
        source: "odds-api",
      });
    }
  }
  if (remaining != null) log(`Odds API: ${remaining} credits left this month`);
  return out;
}

/** All lines for a date: stored manual lines plus fresh Odds API lines (manual wins on conflict). */
// Pulls per day (scheduled runs). Admin "Generate picks" can always force one more.
const PULLS_PER_DAY = Number(process.env.ODDS_PULLS_PER_DAY || 1);

export async function getLines(date, { refresh = false, force = false, log = () => {}, sport = "nba" } = {}) {
  const sp = SPORTS[sport], col = sp.col;
  let stored = await store.list(col("lines"), { date });
  if (refresh && process.env.ODDS_API_KEY) {
    const meta = (await store.list(col("oddsPulls"), { date }))[0] || { id: date, date, count: 0 };
    if (!force && meta.count >= PULLS_PER_DAY) {
      log(`Odds API: already pulled ${meta.count}× today (ODDS_PULLS_PER_DAY=${PULLS_PER_DAY}) — using saved lines`);
      return stored;
    }
    const fresh = await fromOddsApi(date, log, sp);
    try { await store.upsert(col("gameLines"), await gameLinesFromOddsApi(date, log, sp)); }
    catch (e) { log(`Odds API game lines failed: ${e.message}`); }
    await store.upsert(col("oddsPulls"), [{ ...meta, count: meta.count + 1, last: new Date().toISOString() }]);
    const manual = new Set(stored.filter(l => l.source === "manual").map(l => l.id));
    const toSave = fresh.filter(l => !manual.has(l.id));
    await store.upsert(col("lines"), toSave);
    stored = await store.list(col("lines"), { date });
  }
  return stored;
}

export async function addManualLines(date, lines, sport = "nba") {
  const docs = lines.map(l => ({
    id: `${date}|${normName(l.player)}|${l.stat}`,
    date, player: l.player, stat: l.stat, line: Number(l.line), source: "manual",
  }));
  await store.upsert(SPORTS[sport].col("lines"), docs);
  return docs;
}

// ---------- game lines (moneyline, spread, total) ----------
// One request covers every game: 3 markets × 1 region ≈ 3 credits.
const mascot = name => normName(name).split(" ").pop(); // "Los Angeles Clippers" → "clippers"

/** Pick the preferred book's quote, else the most common number; average no-vig chance across books at that number. */
function consensus(quotes) {
  if (!quotes.length) return null;
  const pref = quotes.find(q => q.book === LINE_BOOK);
  let point = pref ? pref.point : null;
  if (!pref && quotes[0].point != null) {
    const counts = {};
    for (const q of quotes) counts[q.point] = (counts[q.point] || 0) + 1;
    point = Number(Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0]);
  }
  const same = pref && pref.point == null ? [pref] : quotes.filter(q => q.point === point);
  return { point, prob: +(same.reduce((t, q) => t + q.prob, 0) / same.length).toFixed(3), book: pref ? LINE_BOOK : "consensus", books: same.length };
}

async function gameLinesFromOddsApi(date, log, sp = SPORTS.nba) {
  const key = process.env.ODDS_API_KEY;
  if (!key) return [];
  const base = (process.env.ODDS_API_BASE || "https://api.the-odds-api.com/v4") + `/sports/${sp.odds}`;
  const r = await fetch(`${base}/odds?apiKey=${encodeURIComponent(key)}&regions=us&oddsFormat=american&markets=h2h,spreads,totals`);
  if (r.status === 429 || r.status === 402) { log(`Odds API: out of credits or rate limited (${r.status})`); return []; }
  if (!r.ok) throw new Error(`Odds API game odds ${r.status}: ${await r.text()}`);
  const now = Date.now();
  const events = (await r.json()).filter(e => etOf(e.commence_time) === date && Date.parse(e.commence_time) > now);
  const out = [];
  for (const e of events) {
    const q = { ml: [], spread: [], total: [] };
    for (const bk of e.bookmakers || []) for (const m of bk.markets || []) {
      const by = Object.fromEntries(m.outcomes.map(o => [o.name, o]));
      if (m.key === "h2h") {
        const h = by[e.home_team], a = by[e.away_team]; if (!h || !a) continue;
        const ph = americanToProb(h.price), pa = americanToProb(a.price);
        q.ml.push({ book: bk.key, point: null, prob: ph / (ph + pa) });           // home win
      } else if (m.key === "spreads") {
        const h = by[e.home_team], a = by[e.away_team]; if (!h || !a || h.point !== -a.point) continue;
        const ph = americanToProb(h.price), pa = americanToProb(a.price);
        q.spread.push({ book: bk.key, point: h.point, prob: ph / (ph + pa) });    // home covers home.point
      } else if (m.key === "totals") {
        const o = by.Over, u = by.Under; if (!o || !u || o.point !== u.point) continue;
        const po = americanToProb(o.price), pu = americanToProb(u.price);
        q.total.push({ book: bk.key, point: o.point, prob: po / (po + pu) });     // over
      }
    }
    out.push({
      id: `${date}|${mascot(e.home_team)}`, date, start: e.commence_time,
      homeTeam: e.home_team, awayTeam: e.away_team, home: mascot(e.home_team), away: mascot(e.away_team),
      ml: consensus(q.ml), spread: consensus(q.spread), total: consensus(q.total), source: "odds-api",
    });
  }
  log(`Odds API: game lines for ${out.length} games${r.headers.get("x-requests-remaining") ? ` (${r.headers.get("x-requests-remaining")} credits left)` : ""}`);
  return out;
}

/** Saved game lines for a date, keyed by home team mascot. */
export async function getGameLines(date, sport = "nba") {
  return new Map((await store.list(SPORTS[sport].col("gameLines"), { date })).map(l => [l.home, l]));
}
export { mascot };
