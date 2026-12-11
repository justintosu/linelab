// Jobs: sync box scores, generate picks, grade picks, build the public record.
import * as espn from "./espn.js";
import * as store from "./store.js";
import { buildIndex, projectPlayer, evaluate, applyAbsences, blendedProjection, STATS, clearCache } from "./model.js";
import { getLines, getGameLines, normName, mascot } from "./lines.js";
import { fitRatings, predict, pHomeCovers, pOver } from "./teams.js";

export const SEASON_START = process.env.SEASON_START || "2026-10-20";

/** Today's date in US Eastern time (NBA game dates are Eastern). */
const ET = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
export function etDate(offsetDays = 0) {
  return ET.format(new Date(Date.now() + offsetDays * 864e5));
}
/** Current hour (0-23) in US Eastern time. */
export const etHour = () => Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(new Date()));
export function* dateRange(from, to) {
  for (let t = Date.parse(from); t <= Date.parse(to); t += 864e5) yield new Date(t).toISOString().slice(0, 10);
}
export async function pool(items, n, fn) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

// ---------- sync ----------
export async function sync({ from = SEASON_START, to = etDate(-1), log = () => {}, deadline = Infinity } = {}) {
  // A game counts as synced only if its player rows are actually stored. This also repairs games saved
  // earlier as "synced" with an empty box score (ESPN sometimes marks a game final before posting it).
  const withRows = new Set((await store.list("boxscores")).map(r => r.gameId));
  const synced = new Set((await store.list("games")).filter(g => g.synced && withRows.has(g.id)).map(g => g.id));
  const dates = [...dateRange(from, to)];
  const boards = await pool(dates, 6, d => espn.getScoreboard(d));
  const todo = boards.flat().filter(g => g.final && g.seasonType !== 1 && !synced.has(g.id));
  log(`${todo.length} new final games to sync (${dates.length} dates checked)`);
  let rows = 0, done = 0;
  const empty = [];
  await pool(todo, 6, async g => {
    if (Date.now() > deadline) return; // out of time (serverless limit): the rest syncs on the next run
    const game = await espn.getGame(g.id);
    if (!game?.final) return;
    if (!game.rows.length) { empty.push(g.name); return; } // box score not posted yet: leave unsynced so the next run retries
    await store.upsert("boxscores", game.rows.map(r => ({ ...r, id: `${r.gameId}|${r.playerId}`, date: g.date })));
    await store.upsert("games", [{ ...g, synced: true }]);
    rows += game.rows.length;
    done++;
  });
  log(`synced ${done} games, ${rows} player rows`);
  if (empty.length) log(`no box score posted yet for ${empty.join(", ")}: will retry on the next sync`);
  const remaining = todo.length - done - empty.length;
  if (remaining > 0) log(`${remaining} games left — run sync again to finish`);
  return { games: done, rows, remaining, waiting: empty.length };
}

export async function loadIndex() {
  clearCache();
  return buildIndex(await store.list("boxscores"));
}

// ---------- slate ----------
/** Games on a date with the players expected to play (recent rotation minus players ruled Out). */
/** Project every player on the slate, then adjust each team for teammates ruled out. Map playerId -> projection. */
export function projectSlate(index, games, date) {
  const out = new Map();
  for (const g of games) {
    const byTeam = {};
    for (const p of g.players) {
      const proj = projectPlayer(index, { ...p, date });
      if (!proj) continue;
      out.set(p.playerId, proj);
      (byTeam[p.teamId] ||= []).push(proj);
    }
    for (const [teamId, projs] of Object.entries(byTeam)) applyAbsences(projs, g.absent?.[teamId] || []);
  }
  return out;
}

export async function slate(date, index) {
  const games = (await espn.getScoreboard(date)).filter(g => g.seasonType !== 1);
  const latest = new Map(); // playerId -> latest row
  for (const [pid, arr] of index.byPlayer) {
    const prior = arr.filter(r => r.date < date);
    if (prior.length) latest.set(pid, prior[prior.length - 1]);
  }
  const cutoff = new Date(Date.parse(date) - 14 * 864e5).toISOString().slice(0, 10);
  const out = [];
  for (const g of games) {
    const detail = await espn.getGame(g.id);
    const out_ = new Set((detail?.injuries || []).filter(i => /out/i.test(i.status || "")).map(i => i.playerId));
    const players = [], absent = {};
    for (const side of [g.home, g.away]) {
      const opp = side === g.home ? g.away : g.home;
      const teamDates = (index.teamGames.get(side.id) || []).filter(x => x.date < date).slice(-5).map(x => x.date);
      absent[side.id] = [];
      for (const [pid, r] of latest) {
        if (r.teamId !== side.id || r.date < cutoff) continue;
        if (out_.has(pid)) {
          // ruled out: how many minutes he'd been playing, and for how much of the team's recent stretch
          const recent = index.byPlayer.get(pid).filter(x => x.date < date && x.teamId === side.id).slice(-10);
          const min = recent.reduce((t, x) => t + x.min, 0) / (recent.length || 1);
          const played = new Set(recent.map(x => x.date));
          const share = teamDates.length ? teamDates.filter(d => played.has(d)).length / teamDates.length : 0;
          if (recent.length >= 3 && min >= 12 && share > 0) absent[side.id].push({ playerId: pid, player: r.player, min, share });
          continue;
        }
        players.push({ playerId: pid, player: r.player, teamId: side.id, team: side.abbr, oppId: opp.id, opp: opp.abbr, home: side === g.home });
      }
    }
    out.push({ ...g, players, absent, injuries: detail?.injuries || [] });
  }
  return out;
}

// ---------- projections & picks ----------
/** Box-score rows for games that have tipped off: stored rows first, live from ESPN for the rest. */
async function actualRows(date, games) {
  const out = new Map();
  const started = games.filter(g => g.state !== "pre");
  if (!started.length) return out;
  const stored = await store.list("boxscores", { date });
  for (const r of stored) out.set(r.playerId, r);
  const have = new Set(stored.map(r => r.gameId));
  await pool(started.filter(g => !have.has(g.id)), 6, async g => {
    const d = await espn.getGame(g.id).catch(() => null);
    for (const r of d?.rows || []) out.set(r.playerId, r);
  });
  return out;
}

export async function board(date = etDate()) {
  const index = await loadIndex();
  const games = await slate(date, index);
  const lines = await getLines(date);
  const lineMap = new Map(lines.map(l => [`${normName(l.player)}|${l.stat}`, l]));
  const actuals = await actualRows(date, games);
  const projections = projectSlate(index, games, date);
  const players = [];
  for (const g of games) {
    for (const p of g.players) {
      const proj = projections.get(p.playerId);
      if (!proj || proj.minutes < 12) continue;
      const props = {};
      for (const s of Object.keys(STATS)) {
        const l = lineMap.get(`${normName(p.player)}|${s}`);
        let extra = {};
        if (l) {
          const ev = evaluate(proj, s, l.line), c = choose(ev, l.marketOver ?? null);
          extra = { line: l.line, side: c.side, prob: c.prob, tier: c.tier, modelProb: c.modelProb, marketProb: c.marketProb };
        }
        const a = actuals.get(p.playerId);
        if (a) extra.actual = +STATS[s].f(a).toFixed(1);
        props[s] = { projection: blendedProjection(proj, s, l?.line, l?.marketOver), modelProjection: +proj.stats[s].mean.toFixed(1), ...extra };
      }
      // after tip-off: what the player actually did (live while the game is on; DNP if final and he didn't play)
      const actual = g.state === "pre" ? null : actuals.has(p.playerId) ? { min: actuals.get(p.playerId).min, live: g.state === "in" } : g.state === "post" ? { dnp: true } : null;
      players.push({ ...p, gameId: g.id, game: g.name, start: g.start, state: g.state, actual, minutes: +proj.minutes.toFixed(1), props,
        last5: proj.last5.map(r => ({ date: r.date, opp: r.opp, min: r.min, pts: r.pts, reb: r.reb, ast: r.ast, fg3m: r.fg3m })) });
    }
  }
  const modelList = await gameModels(date, games);
  await savePredictions(date, modelList);
  const models = new Map(modelList.map(m => [m.game.id, m]));
  return {
    date, players,
    games: games.map(({ players: _p, injuries: _i, ...g }) => {
      const m = models.get(g.id);
      return { ...g, model: m?.pred || null, line: m?.line ? { ml: m.line.ml, spread: m.line.spread, total: m.line.total } : null,
        leans: (m?.options || []).map(({ market, label, prob, modelProb, marketProb, edge, tier }) => ({ market, label, prob, modelProb, marketProb, edge, tier })) };
    }),
  };
}

// How picks are chosen. Sportsbook prices already include injury news and lineup changes the
// model can't see, so the market gets most of the weight and big disagreements are skipped.
export const SELECT = {
  modelWeight: Number(process.env.MODEL_WEIGHT || 0.35), // share of the model in the blended probability
  maxDisagree: 0.15,   // skip if model and market differ by more than this (model is probably missing news)
  minProb: 0.555,      // blended probability needed to post a pick
  strongProb: 0.59,
  noMarketShrink: 0.6, // manual lines have no market view: shrink the model harder toward 50%
  maxPicks: Number(process.env.MAX_PICKS || 15),
  maxPerPlayer: 2,
  maxPerStat: Number(process.env.MAX_PER_STAT || 5), // keep the board from being all one prop type
};

/** Combine the model with the market for one line. Returns null when it shouldn't be a pick. */
export function choose(ev, marketOver) {
  const modelOver = ev.side === "over" ? ev.prob : 1 - ev.prob;
  let over, skip = null;
  if (marketOver == null) {
    over = 0.5 + (modelOver - 0.5) * SELECT.noMarketShrink;
  } else {
    if (Math.abs(modelOver - marketOver) > SELECT.maxDisagree) skip = "disagrees with market";
    if ((modelOver - 0.5) * (marketOver - 0.5) < 0) skip = "market leans the other way";
    over = SELECT.modelWeight * modelOver + (1 - SELECT.modelWeight) * marketOver;
  }
  const side = over >= 0.5 ? "over" : "under";
  const prob = side === "over" ? over : 1 - over;
  if (!skip && prob < SELECT.minProb) skip = "edge too small";
  return {
    side, prob: +prob.toFixed(3),
    modelProb: +(side === "over" ? modelOver : 1 - modelOver).toFixed(3),
    marketProb: marketOver == null ? null : +(side === "over" ? marketOver : 1 - marketOver).toFixed(3),
    tier: skip ? "pass" : prob >= SELECT.strongProb ? "strong" : "pick",
    skip,
  };
}

export async function generate(date = etDate(), { log = () => {}, force = false, pull = true } = {}) {
  const lines = await getLines(date, { refresh: pull, force, log });
  if (!lines.length) log(`no prop lines for ${date} — add some on the admin page or set ODDS_API_KEY`);
  const index = await loadIndex();
  const games = await slate(date, index);
  const projections = projectSlate(index, games, date);
  const players = new Map();
  for (const g of games) for (const p of g.players) players.set(normName(p.player), { ...p, game: g });
  const started = new Set(games.filter(g => g.state !== "pre").map(g => g.id));
  const existing = await store.list("picks", { date });
  const prev = new Map(existing.map(p => [p.id, p]));
  const candidates = [], reasons = {};
  for (const l of lines) {
    const p = players.get(normName(l.player));
    if (!p || !STATS[l.stat]) { reasons["player not on tonight's slate (or ruled out)"] = (reasons["player not on tonight's slate (or ruled out)"] || 0) + 1; continue; }
    if (p.game.state !== "pre") { reasons["game already started"] = (reasons["game already started"] || 0) + 1; continue; }
    const proj = projections.get(p.playerId);
    if (!proj) { reasons["not enough games this season"] = (reasons["not enough games this season"] || 0) + 1; continue; }
    const ev = evaluate(proj, l.stat, l.line);
    const c = choose(ev, l.marketOver ?? null);
    if (c.skip) { reasons[c.skip] = (reasons[c.skip] || 0) + 1; continue; }
    const id = `${date}|${p.playerId}|${l.stat}`;
    candidates.push({
      ...(prev.get(id) || {}),
      id, kind: "prop", date, gameId: p.game.id, game: p.game.name, start: p.game.start,
      playerId: p.playerId, player: p.player, team: p.team, opp: p.opp,
      stat: l.stat, statLabel: STATS[l.stat].label, line: l.line, lineSource: l.source, lineBook: l.lineBook || l.source,
      marketOver: l.marketOver ?? null,
      projection: blendedProjection(proj, l.stat, l.line, l.marketOver ?? null), modelProjection: ev.projection, edge: ev.edge, pPush: ev.pPush,
      side: c.side, prob: c.prob, modelProb: c.modelProb, marketProb: c.marketProb, tier: c.tier,
      status: "pending", createdAt: prev.get(id)?.createdAt || new Date().toISOString(),
    });
  }
  // Best first, at most N per night and 2 per player.
  candidates.sort((a, b) => b.prob - a.prob);
  const perPlayer = {}, perStat = {}, picks = [];
  const why = r => (reasons[r] = (reasons[r] || 0) + 1);
  for (const c of candidates) {
    if (picks.length >= SELECT.maxPicks) { why("over the nightly cap"); continue; }
    if ((perPlayer[c.playerId] || 0) >= SELECT.maxPerPlayer) { why("already 2 picks on this player"); continue; }
    if ((perStat[c.stat] || 0) >= SELECT.maxPerStat) { why(`already ${SELECT.maxPerStat} picks of this prop type`); continue; }
    perPlayer[c.playerId] = (perPlayer[c.playerId] || 0) + 1;
    perStat[c.stat] = (perStat[c.stat] || 0) + 1;
    picks.push(c);
  }
  // Replace earlier ungraded picks for games that haven't started; picks for started games are locked in.
  const keep = new Set(picks.map(p => p.id));
  const drop = existing.filter(p => p.kind !== "game" && p.status === "pending" && !started.has(p.gameId) && !keep.has(p.id)).map(p => p.id);
  await store.remove("picks", drop);
  await store.upsert("picks", picks);
  log(`${lines.length} lines → ${picks.length} picks for ${date}${drop.length ? ` (replaced ${drop.length} earlier picks)` : ""}`);
  const summary = Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} ${k}`).join(", ");
  if (summary) log(`skipped: ${summary}`);
  const gamePicks = await generateGames(date, games, existing, { log });
  return { lines: lines.length, picks: [...picks, ...gamePicks] };
}

// ---------- game picks (moneyline, spread, total) ----------
// Same idea as props: the team model's chance is checked against the sportsbook's no-vig chance.
// A pick needs the model to rate its side clearly higher than the market does, without being so far
// off that it's probably missing news (injuries, rest). Moneyline picks are favourites only.
export const GAME_SELECT = {
  modelWeight: 0.35,
  minEdge: 0.04,      // model's chance minus the market's, on the picked side
  strongEdge: 0.08,
  maxDisagree: 0.15,
  maxPicks: Number(process.env.MAX_GAME_PICKS || 6),
};

/** Model prediction plus every market's lean for each game on a slate. */
export async function gameModels(date, games) {
  const R = fitRatings(await store.list("games"), date);
  const lines = await getGameLines(date);
  return games.map(g => {
    const pred = predict(R, { date, home: g.home, away: g.away });
    const line = lines.get(mascot(g.home.team || "")) || null;
    return { game: g, pred, line, options: line ? gameOptions(g, pred, line) : [] };
  });
}

export function gameOptions(g, pred, line) {
  const out = [];
  const add = (market, label, sideKey, pickLine, model, mkt, projection, extra = {}) => {
    const edge = model - mkt, prob = GAME_SELECT.modelWeight * model + (1 - GAME_SELECT.modelWeight) * mkt;
    let skip = null;
    if (Math.abs(edge) > GAME_SELECT.maxDisagree) skip = "disagrees with market";
    else if (edge < GAME_SELECT.minEdge) skip = "edge too small";
    else if (market === "ml" && prob < 0.5) skip = "underdog moneyline";
    out.push({ market, label, side: sideKey, line: pickLine, modelProb: +model.toFixed(3), marketProb: +mkt.toFixed(3),
      prob: +prob.toFixed(3), edge: +edge.toFixed(3), projection, skip,
      tier: skip ? "pass" : edge >= GAME_SELECT.strongEdge ? "strong" : "pick", ...extra });
  };
  const side = (homeP, mktHome) => homeP >= 0.5 ? ["home", homeP, mktHome] : ["away", 1 - homeP, 1 - mktHome];
  const nameOf = s => (s === "home" ? g.home : g.away);
  const margin = s => +(s === "home" ? pred.margin : -pred.margin).toFixed(1);
  if (line.ml) {
    const [s, m, k] = side(pred.homeWin, line.ml.prob);
    add("ml", `${nameOf(s).abbr} to win`, s, null, m, k, margin(s), { book: line.ml.book });
  }
  if (line.spread) {
    const homeP = pHomeCovers(pred, line.spread.point);
    const [s, m, k] = side(homeP, line.spread.prob);
    const l = s === "home" ? line.spread.point : -line.spread.point;
    add("spread", `${nameOf(s).abbr} ${l > 0 ? "+" : ""}${l}`, s, l, m, k, margin(s), { book: line.spread.book });
  }
  if (line.total) {
    const over = pOver(pred, line.total.point);
    const s = over >= 0.5 ? "over" : "under";
    add("total", `${s === "over" ? "Over" : "Under"} ${line.total.point}`, s, line.total.point,
      s === "over" ? over : 1 - over, s === "over" ? line.total.prob : 1 - line.total.prob, pred.total, { book: line.total.book });
  }
  return out;
}

export const MARKET_LABEL = { ml: "Moneyline", spread: "Spread", total: "Total" };

async function generateGames(date, games, existing, { log = () => {} } = {}) {
  const models = await gameModels(date, games.filter(g => g.state === "pre"));
  await savePredictions(date, models);
  if (!models.some(m => m.line)) { log(`no game lines for ${date} — game picks need ODDS_API_KEY`); }
  const candidates = [];
  for (const { game: g, options } of models) {
    const ok = options.filter(o => !o.skip);
    // Moneyline and spread on the same game are near-duplicates: keep the stronger one. Totals are separate.
    const side = ok.filter(o => o.market !== "total").sort((a, b) => b.edge - a.edge)[0];
    for (const o of [side, ok.find(o => o.market === "total")].filter(Boolean)) {
      const team = o.side === "home" ? g.home : o.side === "away" ? g.away : null;
      const opp = o.side === "home" ? g.away : o.side === "away" ? g.home : null;
      const id = `${date}|game|${g.id}|${o.market}`;
      const prev = existing.find(p => p.id === id);
      candidates.push({
        ...(prev || {}),
        id, kind: "game", market: o.market, date, gameId: g.id, game: g.name, start: g.start,
        homeId: g.home.id, awayId: g.away.id, player: o.label, team: team?.abbr || "", opp: opp?.abbr || "",
        stat: o.market, statLabel: MARKET_LABEL[o.market], line: o.line, lineBook: o.book, side: o.side,
        projection: o.projection, prob: o.prob, modelProb: o.modelProb, marketProb: o.marketProb, edge: o.edge, tier: o.tier,
        status: "pending", createdAt: prev?.createdAt || new Date().toISOString(),
      });
    }
  }
  candidates.sort((a, b) => b.edge - a.edge);
  const picks = candidates.slice(0, GAME_SELECT.maxPicks);
  const started = new Set(games.filter(g => g.state !== "pre").map(g => g.id));
  const keep = new Set(picks.map(p => p.id));
  const drop = existing.filter(p => p.kind === "game" && p.status === "pending" && !started.has(p.gameId) && !keep.has(p.id)).map(p => p.id);
  await store.remove("picks", drop);
  await store.upsert("picks", picks);
  const passed = models.flatMap(m => m.options).filter(o => o.skip).reduce((r, o) => ((r[o.skip] = (r[o.skip] || 0) + 1), r), {});
  log(`${models.length} games → ${picks.length} game picks${Object.keys(passed).length ? ` (skipped: ${Object.entries(passed).map(([k, v]) => `${v} ${k}`).join(", ")})` : ""}`);
  return picks;
}

// ---------- grading ----------
export async function grade({ log = () => {} } = {}) {
  const pending = (await store.list("picks")).filter(p => p.status === "pending" && p.date <= etDate());
  const byGame = Map.groupBy ? Map.groupBy(pending, p => p.gameId) : pending.reduce((m, p) => m.set(p.gameId, [...(m.get(p.gameId) || []), p]), new Map());
  const graded = [];
  for (const [gameId, picks] of byGame) {
    const g = await espn.getGame(gameId);
    if (!g?.final) continue;
    const teamPts = {};
    for (const r of g.rows) teamPts[r.teamId] = (teamPts[r.teamId] || 0) + (r.pts || 0);
    for (const p of picks) {
      if (p.kind === "game") {
        const home = teamPts[p.homeId], away = teamPts[p.awayId];
        if (home == null || away == null) continue;
        const margin = p.side === "away" ? away - home : home - away; // picked team's margin
        let actual, diff;
        if (p.market === "total") { actual = home + away; diff = p.side === "over" ? actual - p.line : p.line - actual; }
        else if (p.market === "spread") { actual = margin; diff = margin + p.line; }
        else { actual = margin; diff = margin; }
        graded.push({ ...p, status: diff === 0 ? "push" : diff > 0 ? "win" : "loss", actual, final: `${p.game} ${away}–${home}`, gradedAt: new Date().toISOString() });
        continue;
      }
      const row = g.rows.find(r => r.playerId === p.playerId);
      if (!row) { graded.push({ ...p, status: "void", actual: null, gradedAt: new Date().toISOString() }); continue; }
      const actual = STATS[p.stat].f(row);
      const status = actual === p.line ? "push" : (actual > p.line) === (p.side === "over") ? "win" : "loss";
      graded.push({ ...p, status, actual, gradedAt: new Date().toISOString() });
    }
  }
  await store.upsert("picks", graded);
  log(`graded ${graded.length} of ${pending.length} pending picks`);
  const predictions = await gradePredictions({ log });
  await store.upsert("meta", [{ id: "lastGrade", at: new Date().toISOString() }]);
  return { graded: graded.length, pending: pending.length - graded.length, predictions };
}

// ---------- game predictions vs final scores ----------
// Each game's predicted score is saved while the game hasn't started (updated until tip-off, then frozen),
// so the comparison with the final score only ever uses what was predicted beforehand.
async function savePredictions(date, models) {
  const saved = new Map((await store.list("predictions", { date })).map(p => [p.id, p]));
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
  await store.upsert("predictions", docs);
}

async function gradePredictions({ log = () => {} } = {}) {
  const pending = (await store.list("predictions")).filter(p => p.status === "pending" && p.date <= etDate());
  const graded = [];
  for (const date of [...new Set(pending.map(p => p.date))]) {
    const board = new Map((await espn.getScoreboard(date)).map(g => [g.id, g]));
    for (const p of pending.filter(x => x.date === date)) {
      const g = board.get(p.gameId);
      if (!g?.final) continue;
      const margin = g.home.score - g.away.score, total = g.home.score + g.away.score;
      const pickedHome = p.pred.homeWin >= 0.5;
      graded.push({ ...p, status: "final", final: { home: g.home.score, away: g.away.score, margin, total },
        winnerRight: pickedHome === (margin > 0), marginMiss: +(p.pred.margin - margin).toFixed(1), totalMiss: +(p.pred.total - total).toFixed(1),
        coverRight: p.line?.spread != null && margin + p.line.spread !== 0 ? (p.pred.margin + p.line.spread > 0) === (margin + p.line.spread > 0) : null,
        totalRight: p.line?.total != null && total !== p.line.total ? (p.pred.total > p.line.total) === (total > p.line.total) : null,
        gradedAt: new Date().toISOString() });
    }
  }
  await store.upsert("predictions", graded);
  if (graded.length) log(`compared ${graded.length} game predictions with final scores`);
  return graded.length;
}

/** Grade soon after games end (Vercel's free cron only runs daily). At most every 10 minutes, only when something is due. */
export async function gradeIfDue() {
  const last = (await store.list("meta")).find(m => m.id === "lastGrade");
  if (last && Date.now() - Date.parse(last.at) < 10 * 60e3) return false;
  const due = t => t && Date.parse(t) < Date.now() - 2 * 3600e3; // tip-off was 2+ hours ago
  const [picks, preds] = await Promise.all([store.list("picks"), store.list("predictions")]);
  if (!picks.some(p => p.status === "pending" && due(p.start)) && !preds.some(p => p.status === "pending" && due(p.start))) return false;
  await store.upsert("meta", [{ id: "lastGrade", at: new Date().toISOString() }]); // claim the slot first
  await grade();
  return true;
}

/** Everything for one date: each game's prediction next to the final score, and every pick with its result. */
export async function results(date) {
  const [preds, picks] = await Promise.all([store.list("predictions", { date }), store.list("picks", { date })]);
  return {
    date,
    games: preds.sort((a, b) => (a.start || "").localeCompare(b.start || "")),
    picks: picks.sort((a, b) => (a.kind === "game") - (b.kind === "game") || b.prob - a.prob),
  };
}

// ---------- public record ----------
export async function record() {
  const all = await store.list("picks");
  const done = all.filter(p => p.status === "win" || p.status === "loss");
  const wins = done.filter(p => p.status === "win").length;
  const byDay = {};
  for (const p of done) (byDay[p.date] ||= { w: 0, l: 0 })[p.status === "win" ? "w" : "l"]++;
  let cw = 0, cl = 0;
  const daily = Object.keys(byDay).sort().map(d => { cw += byDay[d].w; cl += byDay[d].l; return { date: d, ...byDay[d], rate: +(100 * cw / (cw + cl)).toFixed(1) }; });
  const byStat = {};
  for (const p of done) { const b = (byStat[p.statLabel] ||= { w: 0, l: 0 }); b[p.status === "win" ? "w" : "l"]++; }
  const withMarket = done.filter(p => p.marketProb != null || p.marketOver != null);
  const marketAgreed = withMarket.filter(p => p.marketProb != null ? p.marketProb > 0.5 : (p.side === "over") === (p.marketOver > 0.5)).length;
  const split = kind => { const d = done.filter(p => (p.kind === "game") === (kind === "game")); const w = d.filter(p => p.status === "win").length; return { wins: w, losses: d.length - w }; };
  return {
    wins, losses: done.length - wins,
    winRate: done.length ? +(100 * wins / done.length).toFixed(1) : null,
    pending: all.filter(p => p.status === "pending").length,
    daily, byStat, props: split("prop"), games: split("game"),
    predictions: await predictionSummary(),
    marketAgreement: withMarket.length ? { pct: Math.round(100 * marketAgreed / withMarket.length), n: withMarket.length } : null,
    latest: done.sort((a, b) => (b.gradedAt || "").localeCompare(a.gradedAt || "")).slice(0, 10),
  };
}

export async function picks(date = etDate()) {
  return (await store.list("picks", { date })).sort((a, b) => b.prob - a.prob);
}

async function predictionSummary() {
  const done = (await store.list("predictions")).filter(p => p.status === "final");
  if (!done.length) return null;
  const avg = f => +(done.reduce((s, p) => s + Math.abs(f(p)), 0) / done.length).toFixed(1);
  const rate = key => { const a = done.filter(p => p[key] != null); return a.length ? { right: a.filter(p => p[key]).length, n: a.length } : null; };
  return { games: done.length, winners: rate("winnerRight"), avgMarginMiss: avg(p => p.marginMiss), avgTotalMiss: avg(p => p.totalMiss),
    vsSpread: rate("coverRight"), vsTotal: rate("totalRight") };
}
