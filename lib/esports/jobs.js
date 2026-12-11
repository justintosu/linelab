// Esports jobs (CS2, Valorant, LoL, Call of Duty): sync results, team ratings, match predictions, picks,
// grading. Team-level only: PandaScore's plan has map winners but not player stats. No sportsbook covers
// these, so picks are the model's alone, and only for games where it beat a coin flip on held-out matches.
import * as ps from "./pandascore.js";
import * as store from "../store.js";
import { apply, refit, predict, GAME_ELO } from "./model.js";
import { etDate } from "../jobs.js";

export const GAMES = {
  cs2:      { ps: "csgo",     label: "CS2",           icon: "🔫", picks: true },
  valorant: { ps: "valorant", label: "Valorant",      icon: "🎯", picks: false },
  lol:      { ps: "lol",      label: "League of Legends", icon: "🐉", picks: true },
  cod:      { ps: "codmw",    label: "Call of Duty",  icon: "🎖️", picks: false },
};
export const START = process.env.ESPORTS_HISTORY_START || "2026-03-01T00:00:00Z";
const PICK = { minProb: 0.62, strongProb: 0.7, minMaps: 8, tiers: ["s", "a", "b"], maxPerDay: 8 };
const SHOW_TIERS = ["s", "a", "b", "c"];
const col = (game, n) => `es_${game}_${n}`; // per-game bookkeeping (grading timestamps)
const now = () => new Date().toISOString();
const etOf = iso => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(iso));

// ---------- sync + ratings ----------
// Ratings are kept as one document per game and updated incrementally: each run fetches finished matches
// since the last one it applied, so a first run that hits the time limit simply continues next time.
// Matches finished within LAG hours are left for the next run, in case results are still being corrected.
const LAG_HOURS = 3;
// A model's settings, as a key: when they change, that game's ratings and backtest rebuild from scratch.
const modelKey = game => JSON.stringify(GAME_ELO[game]);
const current = (doc, game) => (doc && doc.model === modelKey(game) ? doc : null);
const ratingsDoc = async game => current((await store.list("es_ratings")).find(r => r.id === game), game);
// Bradley–Terry keeps every map result (its own document, loaded only when updating ratings).
const mapsDoc = async (col, game) => (await store.list(col)).find(r => r.id === game && r.model === modelKey(game))?.maps || [];

export async function sync(game, { log = () => {}, deadline = Date.now() + 40000 } = {}) {
  const G = GAMES[game];
  const doc = (await ratingsDoc(game)) || { id: game, model: modelKey(game), through: START, teams: {}, applied: 0, ready: false };
  const to = new Date(Date.now() - LAG_HOURS * 3600e3).toISOString();
  if (doc.through >= to) return { game, fetched: 0, done: true, ready: doc.ready };
  // From one second after the last match applied (begin_at range is inclusive).
  const from = new Date(Date.parse(doc.through) + 1000).toISOString();
  const { matches, done, last } = await ps.finished(G.ps, game, from, to, { deadline });
  // Only apply whole pages up to `last`, so a match is never applied twice.
  const use = done ? matches : matches.filter(m => m.begin && m.begin <= last);
  const cfg = GAME_ELO[game], st = { teams: doc.teams, maps: cfg.kind === "bt" ? await mapsDoc("es_maps", game) : [], fitAt: doc.fitAt };
  apply(st, use, cfg);
  const through = done ? to : last;
  if (cfg.kind === "bt") { refit(st, through, cfg); await store.upsert("es_maps", [{ id: game, model: modelKey(game), maps: st.maps }]); }
  const next = { ...doc, teams: st.teams, fitAt: st.fitAt || null, through, applied: (doc.applied || 0) + use.length, ready: doc.ready || done, at: now() };
  await store.upsert("es_ratings", [next]);
  log(`${G.label}: applied ${use.length} matches (ratings through ${through.slice(0, 16)})${done ? "" : ", more next run"}`);
  return { game, fetched: use.length, done, ready: next.ready };
}

// ---------- visitor-triggered work is throttled ----------
// Public pages can't be allowed to call PandaScore on every request (anyone could add ?x=1 to skip the
// cache and use up the 1,000-requests-an-hour limit). Visitor requests reuse a stored copy of the
// schedule (refreshed at most every 5 minutes), and first-run loading and backtest steps run at most
// once a minute per game. Scheduled jobs always fetch fresh.
async function throttled(key, seconds) {
  const t = (await store.list("es_throttle")).find(d => d.id === key);
  if (t && Date.now() - Date.parse(t.at) < seconds * 1000) return true;
  await store.upsert("es_throttle", [{ id: key, at: now() }]);
  return false;
}
const UPCOMING_TTL = 5 * 60e3;
async function upcomingMatches(game, fresh) {
  const cached = (await store.list("es_upcoming")).find(d => d.id === game);
  if (!fresh && cached && Date.now() - Date.parse(cached.at) < UPCOMING_TTL) return { matches: cached.matches, fetched: false };
  if (!fresh && await throttled(`upcoming:${game}`, 30)) return { matches: cached?.matches || [], fetched: false };
  const matches = await ps.upcoming(GAMES[game].ps, game, 48);
  await store.upsert("es_upcoming", [{ id: game, at: now(), matches }]);
  return { matches, fetched: true };
}

async function ratings(game) {
  let doc = await ratingsDoc(game);
  if (!doc?.ready && !(await throttled(`ratings:${game}`, 60))) {
    // First run: load what fits in this request; on a rate limit, show what's there and continue next time.
    try { await sync(game, { deadline: Date.now() + 35000 }); } catch (e) { console.error(`${game} ratings sync:`, e.message); }
    doc = await ratingsDoc(game);
  }
  return { ready: !!doc?.ready, R: new Map(Object.entries(doc?.teams || {}).map(([id, t]) => [id, { id, ...t }])) };
}

// ---------- predictions + picks ----------
function shape(game, m, R) {
  const pred = predict(R, m, GAME_ELO[game]);
  const [a, b] = m.teams;
  const fav = pred.winA >= 0.5 ? 0 : 1, prob = Math.max(pred.winA, pred.winB);
  const enough = pred.maps[0] >= PICK.minMaps && pred.maps[1] >= PICK.minMaps;
  let skip = null;
  if (!GAMES[game].picks) skip = "model not proven for this game yet";
  else if (!PICK.tiers.includes(m.tier)) skip = "lower-tier event";
  else if (!enough) skip = "a team has too few rated maps";
  else if (!m.bestOf || m.bestOf % 2 === 0) skip = "even number of maps (draws possible)";
  else if (prob < PICK.minProb) skip = "too close to call";
  return { ...m, pred, fav: m.teams[fav], prob: +prob.toFixed(3), enough, skip,
    tierLabel: (m.tier || "?").toUpperCase(), label: `${(fav === 0 ? a : b).acronym} to win`,
    tierOk: SHOW_TIERS.includes(m.tier) };
}

/** Upcoming matches (next 48h) with predictions; saves predictions and picks for matches not started yet. */
export async function generate(game, { log = () => {}, fresh = true } = {}) {
  const { ready, R } = await ratings(game);
  const { matches: raw, fetched } = await upcomingMatches(game, fresh);
  const ups = raw.map(m => shape(game, m, R));
  if (!ready) { log(`${GAMES[game].label}: ratings still loading, nothing saved`); return { matches: ups, picks: [], ready }; }
  // A visitor's page view only saves when it brought a fresh schedule (at most every 5 minutes).
  if (!fetched) return { matches: ups, picks: [], ready };
  const pre = ups.filter(m => m.status === "not_started" && m.begin && Date.parse(m.begin) > Date.now() && m.tierOk);
  // predictions: saved until the match starts, then frozen
  await store.upsert("es_predictions", pre.map(m => ({
    id: `${game}|${m.id}`, game, date: etOf(m.begin), matchId: m.id, name: m.name, start: m.begin, bestOf: m.bestOf, tier: m.tier,
    league: m.league, teams: m.teams.map(t => ({ id: t.id, name: t.name, acronym: t.acronym })), pred: m.pred, status: "pending", savedAt: now(),
  })));
  const picks = pre.filter(m => !m.skip).sort((x, y) => y.prob - x.prob).slice(0, PICK.maxPerDay).map(m => ({
    id: `${game}|${m.id}`, sport: game, kind: "match", date: etOf(m.begin), gameId: m.id, game: m.name, start: m.begin,
    player: m.label, team: m.fav.acronym, teamId: m.fav.id, opp: m.teams.find(t => t.id !== m.fav.id).acronym,
    stat: "match", statLabel: `Match winner (Bo${m.bestOf})`, line: null, side: "win", league: m.league, eventTier: m.tier,
    projection: m.pred.score, prob: m.prob, modelProb: m.prob, marketProb: null, tier: m.prob >= PICK.strongProb ? "strong" : "pick",
    status: "pending", createdAt: now(),
  }));
  // keep the original createdAt for picks already posted
  const prev = new Map((await store.list("es_picks")).filter(p => p.sport === game).map(p => [p.id, p]));
  const keep = picks.map(p => (prev.get(p.id) ? { ...p, createdAt: prev.get(p.id).createdAt } : p));
  await store.upsert("es_picks", keep);
  log(`${GAMES[game].label}: ${pre.length} upcoming matches predicted, ${keep.length} picks`);
  return { matches: ups, picks: keep, ready };
}

export async function board(game) {
  const { matches, ready } = await generate(game, { fresh: false });
  const picks = (await store.list("es_picks")).filter(p => p.sport === game && p.status === "pending");
  const posted = new Set(picks.map(p => p.gameId));
  return {
    sport: game, kind: "esports", label: GAMES[game].label, picksEnabled: GAMES[game].picks, date: etDate(), ready,
    matches: matches.filter(m => m.tierOk || posted.has(m.id)).map(m => ({ ...m, posted: posted.has(m.id) })),
    players: [], games: [],
  };
}

// ---------- grading ----------
export async function grade(game, { log = () => {} } = {}) {
  const due = x => x.status === "pending" && x.start && Date.parse(x.start) < Date.now() - 45 * 60e3;
  const picks = (await store.list("es_picks")).filter(p => p.sport === game && due(p));
  const preds = (await store.list("es_predictions")).filter(p => p.game === game && due(p));
  const ids = [...new Set([...picks.map(p => p.gameId), ...preds.map(p => p.matchId)])];
  if (!ids.length) return { graded: 0 };
  const res = new Map((await ps.byIds(GAMES[game].ps, game, ids)).map(m => [m.id, m]));
  const g1 = [], g2 = [];
  for (const p of picks) {
    const m = res.get(p.gameId);
    if (!m || !["finished", "canceled"].includes(m.status)) continue;
    const final = m.teams.map(t => `${t.acronym} ${m.scores[t.id] ?? 0}`).join(" – ");
    const status = m.status === "canceled" || m.forfeit || m.draw || !m.winnerId ? "void" : m.winnerId === p.teamId ? "win" : "loss";
    g1.push({ ...p, status, final, actual: final, gradedAt: now() });
  }
  for (const p of preds) {
    const m = res.get(p.matchId);
    if (!m || !["finished", "canceled"].includes(m.status)) continue;
    if (m.status === "canceled" || !m.winnerId) { g2.push({ ...p, status: "void", gradedAt: now() }); continue; }
    const favA = p.pred.winA >= 0.5;
    g2.push({ ...p, status: "final", final: { scores: m.teams.map(t => m.scores[t.id] ?? 0), winnerId: m.winnerId, maps: m.maps.length },
      winnerRight: (favA ? p.teams[0].id : p.teams[1].id) === m.winnerId, gradedAt: now() });
  }
  await store.upsert("es_picks", g1);
  await store.upsert("es_predictions", g2);
  log(`${GAMES[game].label}: graded ${g1.length} picks, ${g2.length} predictions`);
  return { graded: g1.length, predictions: g2.length };
}

export async function gradeIfDue(game) {
  const meta = (await store.list(col(game, "meta"))).find(m => m.id === "lastGrade");
  if (meta && Date.now() - Date.parse(meta.at) < 10 * 60e3) return false;
  await store.upsert(col(game, "meta"), [{ id: "lastGrade", at: now() }]);
  await grade(game);
  return true;
}

// ---------- backtest (past days) ----------
// Live predictions are only saved from launch (BT_TO) on. For earlier days, replay every finished match in
// order: predict each from the ratings as they stood before it, then apply its result. Each row is marked
// backtest: true, kept in its own collection, and never counted in the pick record. Resumable like sync.
const BT_FROM = process.env.ESPORTS_BACKTEST_FROM || "2026-09-01T00:00:00Z";
const BT_TO = "2026-12-11T05:00:00Z";
const btState = async game => current((await store.list("es_bt_state")).find(d => d.id === game), game);

export async function backtest(game, { log = () => {}, deadline = Date.now() + 30000 } = {}) {
  const G = GAMES[game], cfg = GAME_ELO[game];
  const st = (await btState(game)) || { id: game, model: modelKey(game), through: START, teams: {}, rows: 0, done: false };
  if (st.done) return { game, done: true, rows: st.rows };
  const bt = cfg.kind === "bt", S = { teams: st.teams, maps: bt ? await mapsDoc("es_bt_maps", game) : [], fitAt: st.fitAt };
  const from = new Date(Date.parse(st.through) + 1000).toISOString();
  const { matches, done, last } = await ps.finished(G.ps, game, from, BT_TO, { deadline });
  const use = (done ? matches : matches.filter(m => m.begin && m.begin <= last)).filter(m => m.begin).sort((a, b) => a.begin.localeCompare(b.begin));
  const R = { get: id => st.teams[id] };
  const rows = [];
  for (const m of use) {
    // Bradley–Terry: refit at most every few days, only on maps played before this match.
    if (bt && (!S.fitAt || Date.parse(m.begin) - Date.parse(S.fitAt) > cfg.refitDays * 864e5)) refit(S, m.begin, cfg);
    if (m.begin >= BT_FROM && m.teams.length === 2 && SHOW_TIERS.includes(m.tier) && m.winnerId && !m.forfeit && !m.draw) {
      const x = shape(game, { ...m, status: "not_started" }, R), favA = x.pred.winA >= 0.5;
      rows.push({ id: `${game}|${m.id}`, game, date: etOf(m.begin), matchId: m.id, name: m.name, start: m.begin, bestOf: m.bestOf, tier: m.tier,
        league: m.league, teams: m.teams.map(t => ({ id: t.id, name: t.name, acronym: t.acronym })), pred: x.pred, status: "final", backtest: true,
        final: { scores: m.teams.map(t => m.scores[t.id] ?? 0), winnerId: m.winnerId, maps: m.maps.length },
        winnerRight: (favA ? m.teams[0].id : m.teams[1].id) === m.winnerId,
        wouldPick: x.skip ? null : { team: x.fav.acronym, prob: x.prob, win: x.fav.id === m.winnerId } });
    }
    apply(S, [m], cfg);
  }
  await store.upsert("es_backtest", rows);
  if (bt) await store.upsert("es_bt_maps", [{ id: game, model: modelKey(game), maps: S.maps }]);
  const next = { ...st, teams: S.teams, fitAt: S.fitAt || null, through: done ? BT_TO : last, rows: (st.rows || 0) + rows.length, done, at: now() };
  await store.upsert("es_bt_state", [next]);
  log(`${G.label} backtest: ${rows.length} past predictions saved (through ${next.through.slice(0, 10)})${done ? ", complete" : ", more next run"}`);
  return { game, done, rows: next.rows };
}

export async function results(game, date) {
  // Past days: make sure the backtest has reached them (a step per request until it's complete).
  if (date && date < BT_TO.slice(0, 10) && !(await btState(game))?.done && !(await throttled(`backtest:${game}`, 60))) {
    try { await backtest(game, { deadline: Date.now() + 30000 }); } catch (e) { console.error(`${game} backtest:`, e.message); }
  }
  const [preds, bt, picks] = await Promise.all([store.list("es_predictions", { date }), store.list("es_backtest", { date }), store.list("es_picks", { date })]);
  const live = preds.filter(p => p.game === game), seen = new Set(live.map(p => p.matchId));
  const games = [...live, ...bt.filter(p => p.game === game && !seen.has(p.matchId))];
  const st = await btState(game);
  return { sport: game, kind: "esports", date, backtestDone: !!st?.done, backtestThrough: st?.through?.slice(0, 10) || null,
    games: games.sort((a, b) => (a.start || "").localeCompare(b.start || "")),
    picks: picks.filter(p => p.sport === game).sort((a, b) => b.prob - a.prob) };
}

export async function latestResultDate(game) {
  const [live, bt] = await Promise.all([store.list("es_predictions"), store.list("es_backtest")]);
  const dates = [...live, ...bt].filter(p => p.game === game && p.status === "final").map(p => p.date).sort();
  return dates.at(-1) || etDate();
}

export async function record(game) {
  const all = (await store.list("es_picks")).filter(p => p.sport === game);
  const done = all.filter(p => p.status === "win" || p.status === "loss");
  const wins = done.filter(p => p.status === "win").length;
  const byDay = {};
  for (const p of done) (byDay[p.date] ||= { w: 0, l: 0 })[p.status === "win" ? "w" : "l"]++;
  let cw = 0, cl = 0;
  const daily = Object.keys(byDay).sort().map(d => { cw += byDay[d].w; cl += byDay[d].l; return { date: d, ...byDay[d], rate: +(100 * cw / (cw + cl)).toFixed(1) }; });
  const preds = (await store.list("es_predictions")).filter(p => p.game === game && p.status === "final");
  return { sport: game, wins, losses: done.length - wins, winRate: done.length ? +(100 * wins / done.length).toFixed(1) : null,
    pending: all.filter(p => p.status === "pending").length, daily, byStat: {}, props: { wins: 0, losses: 0 }, games: { wins, losses: done.length - wins },
    predictions: preds.length ? { games: preds.length, winners: { right: preds.filter(p => p.winnerRight).length, n: preds.length } } : null,
    marketAgreement: null, latest: done.sort((a, b) => (b.gradedAt || "").localeCompare(a.gradedAt || "")).slice(0, 10) };
}

/** The same interface as the NBA/NFL jobs modules, bound to one game. */
export function adapter(game) {
  return {
    board: () => board(game), picks: async date => (await store.list("es_picks", date ? { date } : {})).filter(p => p.sport === game && (date ? true : p.status === "pending")).sort((a, b) => b.prob - a.prob),
    nextDate: async () => etDate(), results: date => results(game, date), latestResultDate: () => latestResultDate(game),
    record: () => record(game), gradeIfDue: () => gradeIfDue(game), grade: o => grade(game, o), generate: (_d, o) => generate(game, o),
    sync: o => sync(game, o), SEASON_START: START,
  };
}
