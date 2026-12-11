// NFL jobs: sync box scores, board, picks (props + games), grading, results, record.
// Same approach as the NBA (model checked against the sportsbook), stored in nfl_* collections.
import * as espn from "./espn.js";
import * as store from "../store.js";
import { buildIndex, projectPlayer, evaluate, blendedProjection, STATS, clearCache, NFL_TEAM_CONFIG } from "./model.js";
import { getLines, getGameLines, normName, mascot } from "../lines.js";
import { fitRatings, predict } from "../teams.js";
import { choose, gameOptions, GAME_SELECT, MARKET_LABEL, etDate, dateRange, pool } from "../jobs.js";

export const SEASON_START = process.env.NFL_SEASON_START || "2026-09-01";
const C = n => `nfl_${n}`;
export const OUT = /out|reserve|doubtful|suspend|physically unable|non-football/i;
export const SELECT = { maxPicks: Number(process.env.NFL_MAX_PICKS || 10), maxPerPlayer: 2, maxPerStat: 4 };

// ---------- sync ----------
export async function sync({ from = SEASON_START, to = etDate(-1), log = () => {}, deadline = Infinity } = {}) {
  const withRows = new Set((await store.list(C("boxscores"))).map(r => r.gameId));
  const synced = new Set((await store.list(C("games"))).filter(g => g.synced && withRows.has(g.id)).map(g => g.id));
  const dates = [...dateRange(from, to)];
  const boards = await pool(dates, 6, d => espn.getScoreboard(d));
  const todo = boards.flat().filter(g => g.final && g.seasonType !== 1 && !synced.has(g.id));
  log(`NFL: ${todo.length} new final games to sync (${dates.length} dates checked)`);
  let rows = 0, done = 0; const empty = [];
  await pool(todo, 6, async g => {
    if (Date.now() > deadline) return;
    const game = await espn.getGame(g.id);
    if (!game?.final) return;
    if (!game.rows.length) { empty.push(g.name); return; }
    await store.upsert(C("boxscores"), game.rows.map(r => ({ ...r, id: `${r.gameId}|${r.playerId}`, date: g.date })));
    await store.upsert(C("games"), [{ ...g, synced: true }]);
    rows += game.rows.length; done++;
  });
  log(`NFL: synced ${done} games, ${rows} player rows`);
  if (empty.length) log(`NFL: no box score yet for ${empty.join(", ")}: will retry`);
  return { games: done, rows, remaining: todo.length - done - empty.length, waiting: empty.length };
}

export async function loadIndex() {
  let rows = await store.list(C("boxscores"));
  // Fresh database: load the season first (one time, ~200 games; stops after 40s and finishes on the next visit).
  if (rows.length < 500) { await sync({ deadline: Date.now() + 40000 }); rows = await store.list(C("boxscores")); }
  clearCache();
  return buildIndex(rows);
}

/** The board's default date: today if there are NFL games, otherwise the next game day (within 8 days). */
export async function nextDate(from = etDate()) {
  for (let i = 0; i <= 8; i++) {
    const d = new Date(Date.parse(from) + i * 864e5).toISOString().slice(0, 10);
    if ((await espn.getScoreboard(d)).length) return d;
  }
  return from;
}

// ---------- slate ----------
export async function slate(date, index) {
  const games = (await espn.getScoreboard(date)).filter(g => g.seasonType !== 1);
  const latest = new Map();
  for (const [pid, arr] of index.byPlayer) { const prior = arr.filter(r => r.date < date); if (prior.length) latest.set(pid, prior.at(-1)); }
  const cutoff = new Date(Date.parse(date) - 24 * 864e5).toISOString().slice(0, 10); // played within ~3 weeks (byes)
  const out = [];
  for (const g of games) {
    const detail = await espn.getGame(g.id);
    const ruledOut = new Set((detail?.injuries || []).filter(i => OUT.test(i.status || "")).map(i => i.playerId));
    const players = [];
    for (const side of [g.home, g.away]) {
      const opp = side === g.home ? g.away : g.home;
      for (const [pid, r] of latest) {
        if (r.teamId !== side.id || r.date < cutoff || ruledOut.has(pid)) continue;
        players.push({ playerId: pid, player: r.player, teamId: side.id, team: side.abbr, oppId: opp.id, opp: opp.abbr, home: side === g.home });
      }
    }
    out.push({ ...g, players, injuries: detail?.injuries || [] });
  }
  return out;
}

async function actualRows(date, games) {
  const out = new Map();
  const started = games.filter(g => g.state !== "pre");
  await pool(started, 6, async g => { const d = await espn.getGame(g.id).catch(() => null); for (const r of d?.rows || []) out.set(r.playerId, r); });
  return out;
}

/** Players worth showing: a QB, a runner or a pass-catcher with a real role. */
const relevant = proj => (proj.stats.passYds?.mean >= 120) || (proj.stats.rushYds?.mean >= 15) || (proj.stats.recYds?.mean >= 15);

// ---------- board ----------
export async function board(date) {
  date ||= await nextDate();
  const index = await loadIndex();
  const games = await slate(date, index);
  const lines = await getLines(date, { sport: "nfl" });
  const lineMap = new Map(lines.map(l => [`${normName(l.player)}|${l.stat}`, l]));
  const actuals = await actualRows(date, games);
  const players = [];
  for (const g of games) for (const p of g.players) {
    const proj = projectPlayer(index, { ...p, date });
    if (!proj || !relevant(proj)) continue;
    const props = {};
    for (const s of Object.keys(STATS)) {
      if (!proj.stats[s]) continue;
      const l = lineMap.get(`${normName(p.player)}|${s}`);
      let extra = {};
      if (l) {
        const ev = evaluate(proj, s, l.line), c = choose(ev, l.marketOver ?? null);
        extra = { line: l.line, side: c.side, prob: c.prob, tier: c.tier, modelProb: c.modelProb, marketProb: c.marketProb };
      }
      const a = actuals.get(p.playerId);
      if (a) extra.actual = STATS[s].f(a);
      props[s] = { projection: blendedProjection(proj, s, l?.line, l?.marketOver), modelProjection: +proj.stats[s].mean.toFixed(1), ...extra };
    }
    const actual = g.state === "pre" ? null : actuals.has(p.playerId) ? { live: g.state === "in" } : g.state === "post" ? { dnp: true } : null;
    players.push({ ...p, gameId: g.id, game: g.name, start: g.start, state: g.state, actual, games: proj.games, props,
      last5: proj.last5.map(r => ({ date: r.date, opp: r.opp, passYds: r.passYds, rushYds: r.rushYds, rec: r.rec, recYds: r.recYds })) });
  }
  const modelList = await gameModels(date, games);
  await savePredictions(date, modelList);
  const models = new Map(modelList.map(m => [m.game.id, m]));
  return {
    sport: "nfl", date, players,
    stats: Object.entries(STATS).map(([key, s]) => ({ key, label: s.label })),
    games: games.map(({ players: _p, injuries: _i, ...g }) => {
      const m = models.get(g.id);
      return { ...g, model: m?.pred || null, line: m?.line ? { ml: m.line.ml, spread: m.line.spread, total: m.line.total } : null,
        leans: (m?.options || []).map(({ market, label, prob, modelProb, marketProb, edge, tier }) => ({ market, label, prob, modelProb, marketProb, edge, tier })) };
    }),
  };
}

export async function gameModels(date, games) {
  const R = fitRatings(await store.list(C("games")), date, NFL_TEAM_CONFIG);
  const lines = await getGameLines(date, "nfl");
  return games.map(g => {
    const pred = predict(R, { date, home: g.home, away: g.away }, NFL_TEAM_CONFIG);
    const line = lines.get(mascot(g.home.team || "")) || null;
    return { game: g, pred, line, options: line ? gameOptions(g, pred, line) : [] };
  });
}

// ---------- picks ----------
export async function generate(date, { log = () => {}, force = false, pull = true } = {}) {
  date ||= await nextDate();
  const lines = await getLines(date, { refresh: pull, force, log, sport: "nfl" });
  const index = await loadIndex();
  const games = await slate(date, index);
  const players = new Map();
  for (const g of games) for (const p of g.players) players.set(normName(p.player), { ...p, game: g });
  const started = new Set(games.filter(g => g.state !== "pre").map(g => g.id));
  const existing = await store.list(C("picks"), { date });
  const prev = new Map(existing.map(p => [p.id, p]));
  const candidates = [], reasons = {};
  const why = r => (reasons[r] = (reasons[r] || 0) + 1);
  for (const l of lines) {
    const p = players.get(normName(l.player));
    if (!p || !STATS[l.stat]) { why("player not on the slate (or ruled out)"); continue; }
    if (p.game.state !== "pre") { why("game already started"); continue; }
    const proj = projectPlayer(index, { ...p, date });
    if (!proj?.stats[l.stat]) { why("not enough games in that role"); continue; }
    const ev = evaluate(proj, l.stat, l.line), c = choose(ev, l.marketOver ?? null);
    if (c.skip) { why(c.skip); continue; }
    const id = `${date}|${p.playerId}|${l.stat}`;
    candidates.push({
      ...(prev.get(id) || {}), id, sport: "nfl", kind: "prop", date, gameId: p.game.id, game: p.game.name, start: p.game.start,
      playerId: p.playerId, player: p.player, team: p.team, opp: p.opp,
      stat: l.stat, statLabel: STATS[l.stat].label, line: l.line, lineSource: l.source, lineBook: l.lineBook || l.source, marketOver: l.marketOver ?? null,
      projection: blendedProjection(proj, l.stat, l.line, l.marketOver ?? null), modelProjection: ev.projection, edge: ev.edge,
      side: c.side, prob: c.prob, modelProb: c.modelProb, marketProb: c.marketProb, tier: c.tier,
      status: "pending", createdAt: prev.get(id)?.createdAt || new Date().toISOString(),
    });
  }
  candidates.sort((a, b) => b.prob - a.prob);
  const perPlayer = {}, perStat = {}, picks = [];
  for (const c of candidates) {
    if (picks.length >= SELECT.maxPicks) { why("over the daily cap"); continue; }
    if ((perPlayer[c.playerId] || 0) >= SELECT.maxPerPlayer) { why("already 2 picks on this player"); continue; }
    if ((perStat[c.stat] || 0) >= SELECT.maxPerStat) { why("prop type cap"); continue; }
    perPlayer[c.playerId] = (perPlayer[c.playerId] || 0) + 1; perStat[c.stat] = (perStat[c.stat] || 0) + 1;
    picks.push(c);
  }
  // game picks
  const models = await gameModels(date, games.filter(g => g.state === "pre"));
  await savePredictions(date, models);
  const gameCands = [];
  for (const { game: g, options } of models) {
    const ok = options.filter(o => !o.skip);
    const side = ok.filter(o => o.market !== "total").sort((a, b) => b.edge - a.edge)[0];
    for (const o of [side, ok.find(o => o.market === "total")].filter(Boolean)) {
      const team = o.side === "home" ? g.home : o.side === "away" ? g.away : null, opp = o.side === "home" ? g.away : o.side === "away" ? g.home : null;
      const id = `${date}|game|${g.id}|${o.market}`;
      gameCands.push({ ...(prev.get(id) || {}), id, sport: "nfl", kind: "game", market: o.market, date, gameId: g.id, game: g.name, start: g.start,
        homeId: g.home.id, awayId: g.away.id, player: o.label, team: team?.abbr || "", opp: opp?.abbr || "",
        stat: o.market, statLabel: MARKET_LABEL[o.market], line: o.line, lineBook: o.book, side: o.side,
        projection: o.projection, prob: o.prob, modelProb: o.modelProb, marketProb: o.marketProb, edge: o.edge, tier: o.tier,
        status: "pending", createdAt: prev.get(id)?.createdAt || new Date().toISOString() });
    }
  }
  gameCands.sort((a, b) => b.edge - a.edge);
  const gamePicks = gameCands.slice(0, GAME_SELECT.maxPicks);
  const keep = new Set([...picks, ...gamePicks].map(p => p.id));
  const drop = existing.filter(p => p.status === "pending" && !started.has(p.gameId) && !keep.has(p.id)).map(p => p.id);
  await store.remove(C("picks"), drop);
  await store.upsert(C("picks"), [...picks, ...gamePicks]);
  log(`NFL ${date}: ${lines.length} lines → ${picks.length} prop picks, ${gamePicks.length} game picks`);
  const summary = Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} ${k}`).join(", ");
  if (summary) log(`NFL skipped: ${summary}`);
  return { date, lines: lines.length, picks: [...picks, ...gamePicks] };
}

// ---------- grading ----------
export async function grade({ log = () => {} } = {}) {
  const pending = (await store.list(C("picks"))).filter(p => p.status === "pending" && p.date <= etDate());
  const byGame = new Map(); for (const p of pending) byGame.set(p.gameId, [...(byGame.get(p.gameId) || []), p]);
  const graded = [], now = () => new Date().toISOString();
  for (const [gameId, picks] of byGame) {
    const g = await espn.getGame(gameId);
    if (!g?.final) continue;
    for (const p of picks) {
      if (p.kind === "game") {
        const home = g.score[p.homeId], away = g.score[p.awayId];
        if (home == null || away == null) continue;
        const margin = p.side === "away" ? away - home : home - away;
        let actual, diff;
        if (p.market === "total") { actual = home + away; diff = p.side === "over" ? actual - p.line : p.line - actual; }
        else if (p.market === "spread") { actual = margin; diff = margin + p.line; }
        else { actual = margin; diff = margin; }
        graded.push({ ...p, status: diff === 0 ? "push" : diff > 0 ? "win" : "loss", actual, final: `${p.game} ${away}–${home}`, gradedAt: now() });
        continue;
      }
      const row = g.rows.find(r => r.playerId === p.playerId);
      // No line in the box score: didn't play (or no touches). Void either way, like a scratch.
      if (!row) { graded.push({ ...p, status: "void", actual: null, gradedAt: now() }); continue; }
      const actual = STATS[p.stat].f(row);
      graded.push({ ...p, status: actual === p.line ? "push" : (actual > p.line) === (p.side === "over") ? "win" : "loss", actual, gradedAt: now() });
    }
  }
  await store.upsert(C("picks"), graded);
  const predictions = await gradePredictions();
  log(`NFL: graded ${graded.length} of ${pending.length} pending picks, ${predictions} game predictions`);
  return { graded: graded.length, pending: pending.length - graded.length, predictions };
}

async function savePredictions(date, models) {
  const saved = new Map((await store.list(C("predictions"), { date })).map(p => [p.id, p]));
  const docs = [];
  for (const { game: g, pred, line } of models) {
    if (g.state !== "pre") continue;
    const id = `${date}|${g.id}`, prev = saved.get(id);
    const snap = { homeScore: pred.homeScore, awayScore: pred.awayScore, margin: pred.margin, total: pred.total, homeWin: pred.homeWin };
    const lineSnap = line ? { spread: line.spread?.point ?? null, total: line.total?.point ?? null, homeWin: line.ml?.prob ?? null, book: line.spread?.book || line.total?.book || line.ml?.book || null } : null;
    if (prev && JSON.stringify(prev.pred) === JSON.stringify(snap) && JSON.stringify(prev.line) === JSON.stringify(lineSnap)) continue;
    docs.push({ id, date, gameId: g.id, game: g.name, start: g.start,
      home: { id: g.home.id, abbr: g.home.abbr, team: g.home.team }, away: { id: g.away.id, abbr: g.away.abbr, team: g.away.team },
      pred: snap, line: lineSnap, status: "pending", savedAt: new Date().toISOString() });
  }
  await store.upsert(C("predictions"), docs);
}

async function gradePredictions() {
  const pending = (await store.list(C("predictions"))).filter(p => p.status === "pending" && p.date <= etDate());
  const graded = [];
  for (const date of [...new Set(pending.map(p => p.date))]) {
    const board = new Map((await espn.getScoreboard(date)).map(g => [g.id, g]));
    for (const p of pending.filter(x => x.date === date)) {
      const g = board.get(p.gameId);
      if (!g?.final) continue;
      const margin = g.home.score - g.away.score, total = g.home.score + g.away.score;
      graded.push({ ...p, status: "final", final: { home: g.home.score, away: g.away.score, margin, total },
        winnerRight: margin === 0 ? null : (p.pred.homeWin >= 0.5) === (margin > 0), marginMiss: +(p.pred.margin - margin).toFixed(1), totalMiss: +(p.pred.total - total).toFixed(1),
        coverRight: p.line?.spread != null && margin + p.line.spread !== 0 ? (p.pred.margin + p.line.spread > 0) === (margin + p.line.spread > 0) : null,
        totalRight: p.line?.total != null && total !== p.line.total ? (p.pred.total > p.line.total) === (total > p.line.total) : null,
        gradedAt: new Date().toISOString() });
    }
  }
  await store.upsert(C("predictions"), graded);
  return graded.length;
}

/** Grade soon after games end, when someone visits (at most every 10 minutes). */
export async function gradeIfDue() {
  const last = (await store.list(C("meta"))).find(m => m.id === "lastGrade");
  if (last && Date.now() - Date.parse(last.at) < 10 * 60e3) return false;
  const due = t => t && Date.parse(t) < Date.now() - 3.5 * 3600e3; // NFL games run ~3.5 hours
  const [picks, preds] = await Promise.all([store.list(C("picks")), store.list(C("predictions"))]);
  if (!picks.some(p => p.status === "pending" && due(p.start)) && !preds.some(p => p.status === "pending" && due(p.start))) return false;
  await store.upsert(C("meta"), [{ id: "lastGrade", at: new Date().toISOString() }]);
  await grade();
  return true;
}

export async function picks(date) {
  date ||= await nextDate();
  return (await store.list(C("picks"), { date })).sort((a, b) => b.prob - a.prob);
}

/** Most recent game day that has saved predictions (for the results table's default). */
export async function latestResultDate(today = etDate()) {
  const dates = (await store.list(C("predictions"))).map(p => p.date).filter(d => d <= today).sort();
  return dates.at(-1) || today;
}

export async function results(date) {
  const [preds, picks] = await Promise.all([store.list(C("predictions"), { date }), store.list(C("picks"), { date })]);
  return { sport: "nfl", date, games: preds.sort((a, b) => (a.start || "").localeCompare(b.start || "")),
    picks: picks.sort((a, b) => (a.kind === "game") - (b.kind === "game") || b.prob - a.prob) };
}

export async function record() {
  const all = await store.list(C("picks"));
  const done = all.filter(p => p.status === "win" || p.status === "loss");
  const wins = done.filter(p => p.status === "win").length;
  const byDay = {};
  for (const p of done) (byDay[p.date] ||= { w: 0, l: 0 })[p.status === "win" ? "w" : "l"]++;
  let cw = 0, cl = 0;
  const daily = Object.keys(byDay).sort().map(d => { cw += byDay[d].w; cl += byDay[d].l; return { date: d, ...byDay[d], rate: +(100 * cw / (cw + cl)).toFixed(1) }; });
  const byStat = {};
  for (const p of done) { const b = (byStat[p.statLabel] ||= { w: 0, l: 0 }); b[p.status === "win" ? "w" : "l"]++; }
  const split = kind => { const d = done.filter(p => (p.kind === "game") === (kind === "game")); const w = d.filter(p => p.status === "win").length; return { wins: w, losses: d.length - w }; };
  const preds = (await store.list(C("predictions"))).filter(p => p.status === "final");
  const rate = key => { const a = preds.filter(p => p[key] != null); return a.length ? { right: a.filter(p => p[key]).length, n: a.length } : null; };
  const avg = f => preds.length ? +(preds.reduce((s, p) => s + Math.abs(f(p)), 0) / preds.length).toFixed(1) : null;
  return {
    sport: "nfl", wins, losses: done.length - wins, winRate: done.length ? +(100 * wins / done.length).toFixed(1) : null,
    pending: all.filter(p => p.status === "pending").length, daily, byStat, props: split("prop"), games: split("game"),
    predictions: preds.length ? { games: preds.length, winners: rate("winnerRight"), avgMarginMiss: avg(p => p.marginMiss), avgTotalMiss: avg(p => p.totalMiss), vsSpread: rate("coverRight"), vsTotal: rate("totalRight") } : null,
    marketAgreement: null,
    latest: done.sort((a, b) => (b.gradedAt || "").localeCompare(a.gradedAt || "")).slice(0, 10),
  };
}
