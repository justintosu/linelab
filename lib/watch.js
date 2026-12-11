// Game-day injury watcher. Runs every ~10 minutes on game days (called by the Mac mini; see scripts/watch.js).
// For games that haven't started, it reads ESPN's official injury report. A posted pick on a player now ruled
// out is pulled (kept on the page, marked, never graded), and when the report changes, the slate is re-scored
// with the stored sportsbook lines, so teammates' projections take the extra minutes and touches into account.
// It never fetches new sportsbook lines (that costs Odds API credits) and never changes model settings.
import crypto from "node:crypto";
import * as store from "./store.js";
import * as espn from "./espn.js";
import * as nflEspn from "./nfl/espn.js";
import * as nba from "./jobs.js";
import * as nfl from "./nfl/jobs.js";

const SPORTS = {
  nba: { espn, jobs: nba, picks: "picks", lines: "lines", out: /out/i, date: async t => t },
  nfl: { espn: nflEspn, jobs: nfl, picks: "nfl_picks", lines: "nfl_lines", out: nfl.OUT, date: async t => ((await nfl.nextDate(t)) === t ? t : null) },
};
const now = () => new Date().toISOString();

async function watchSport(sport, { log }) {
  const S = SPORTS[sport], today = nba.etDate(), date = await S.date(today);
  if (!date) return { sport, skipped: "no games today" };
  const games = (await S.espn.getScoreboard(date)).filter(g => g.state === "pre" && g.seasonType !== 1);
  if (!games.length) return { sport, skipped: "no games left to start" };

  // Today's injury report for games that haven't started
  const report = [];
  await nba.pool(games, 6, async g => {
    const d = await S.espn.getGame(g.id).catch(() => null);
    for (const i of d?.injuries || []) report.push({ gameId: g.id, playerId: String(i.playerId), player: i.player, status: i.status || "" });
  });
  const out = new Map(report.filter(i => S.out.test(i.status)).map(i => [i.playerId, i]));
  const fingerprint = crypto.createHash("sha1").update(report.map(i => `${i.playerId}:${i.status}`).sort().join("|")).digest("hex");

  // Pull posted picks on players now ruled out
  const pre = new Set(games.map(g => g.id));
  const posted = (await store.list(S.picks, { date })).filter(p => p.status === "pending" && p.kind !== "game" && pre.has(p.gameId));
  const pulled = posted.filter(p => out.has(String(p.playerId))).map(p => {
    const i = out.get(String(p.playerId));
    return { ...p, status: "pulled", pulledReason: `${i.player || p.player} ruled ${i.status.toLowerCase()} on the injury report`, pulledAt: now() };
  });
  if (pulled.length) { await store.upsert(S.picks, pulled); pulled.forEach(p => log(`${sport}: pulled ${p.player} ${p.side} ${p.line} ${p.statLabel} (${p.pulledReason})`)); }

  // Re-score when the injury report changed since the last check
  const key = `watch:${sport}:${date}`;
  const prev = (await store.list("meta")).find(m => m.id === key);
  let rescored = false;
  // Re-scoring rebuilds the board from saved lines, so it's skipped when none are saved (it would remove every pick).
  const haveLines = (await store.list(S.lines, { date })).length > 0;
  if ((pulled.length || prev?.fingerprint !== fingerprint) && !haveLines) log(`${sport}: no saved lines for ${date} yet, so nothing to re-score`);
  else if (pulled.length || prev?.fingerprint !== fingerprint) {
    if (prev) log(`${sport}: injury report changed, re-scoring ${date} with stored lines`);
    await S.jobs.generate(date, { log: m => log(`${sport}: ${m}`), pull: false });
    rescored = true;
  }
  await store.upsert("meta", [{ id: key, fingerprint, at: now(), out: [...out.values()].map(i => i.player) }]);
  return { sport, date, games: games.length, ruledOut: out.size, pulled: pulled.length, rescored };
}

export async function watch({ log = () => {} } = {}) {
  const results = [];
  for (const sport of Object.keys(SPORTS)) {
    try { results.push(await watchSport(sport, { log })); }
    catch (e) { log(`${sport}: failed: ${e.message}`); results.push({ sport, error: e.message }); }
  }
  await store.upsert("meta", [{ id: "lastWatch", at: now(), results }]);
  return results;
}
