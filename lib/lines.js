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

// Which prop types to request. Each one costs 1 credit per game, so keep this short on the free tier.
// ODDS_MARKETS=pts,reb,ast,fg3m,pra (default) — or "all".
function wantedMarkets() {
  const want = (process.env.ODDS_MARKETS || "pts,reb,ast,fg3m,pra").split(",").map(s => s.trim()).filter(Boolean);
  return Object.keys(MARKETS).filter(k => want.includes("all") || want.includes(MARKETS[k]));
}
// Which sportsbook's number to use as the line when it has one (falls back to the most common number).
const LINE_BOOK = (process.env.ODDS_LINE_BOOK || "draftkings").toLowerCase();
const etOf = iso => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(iso));

async function fromOddsApi(date, log) {
  const key = process.env.ODDS_API_KEY;
  if (!key) return [];
  const base = (process.env.ODDS_API_BASE || "https://api.the-odds-api.com/v4") + "/sports/basketball_nba";
  const evRes = await fetch(`${base}/events?apiKey=${encodeURIComponent(key)}`);
  if (evRes.status === 401) throw new Error("Odds API rejected the key (401) — check ODDS_API_KEY");
  if (!evRes.ok) throw new Error(`Odds API events ${evRes.status}: ${await evRes.text()}`);
  const now = Date.now();
  const events = (await evRes.json()).filter(e => etOf(e.commence_time) === date && Date.parse(e.commence_time) > now);
  const markets = wantedMarkets();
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
        const stat = MARKETS[m.key];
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

export async function getLines(date, { refresh = false, force = false, log = () => {} } = {}) {
  let stored = await store.list("lines", { date });
  if (refresh && process.env.ODDS_API_KEY) {
    const meta = (await store.list("oddsPulls", { date }))[0] || { id: date, date, count: 0 };
    if (!force && meta.count >= PULLS_PER_DAY) {
      log(`Odds API: already pulled ${meta.count}× today (ODDS_PULLS_PER_DAY=${PULLS_PER_DAY}) — using saved lines`);
      return stored;
    }
    const fresh = await fromOddsApi(date, log);
    await store.upsert("oddsPulls", [{ ...meta, count: meta.count + 1, last: new Date().toISOString() }]);
    const manual = new Set(stored.filter(l => l.source === "manual").map(l => l.id));
    const toSave = fresh.filter(l => !manual.has(l.id));
    await store.upsert("lines", toSave);
    stored = await store.list("lines", { date });
  }
  return stored;
}

export async function addManualLines(date, lines) {
  const docs = lines.map(l => ({
    id: `${date}|${normName(l.player)}|${l.stat}`,
    date, player: l.player, stat: l.stat, line: Number(l.line), source: "manual",
  }));
  await store.upsert("lines", docs);
  return docs;
}
