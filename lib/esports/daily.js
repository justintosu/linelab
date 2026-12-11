// Scheduled esports work for every game: fetch new results, refit ratings, grade, and save predictions and
// picks for the next 48 hours. Stops starting new work at the deadline (serverless time limit).
import { GAMES, sync, grade, generate, backtest } from "./jobs.js";
export async function esportsDaily({ log = () => {}, deadline = Date.now() + 30000 } = {}) {
  const out = {};
  for (const game of Object.keys(GAMES)) {
    if (Date.now() > deadline) { log(`esports: out of time before ${GAMES[game].label}`); break; }
    try {
      const s = await sync(game, { log, deadline });
      await grade(game, { log });
      if (s.ready) await generate(game, { log });
      out[game] = s;
    } catch (e) { log(`${GAMES[game].label} failed: ${e.message}`); }
  }
  // Fill past days (backtest) with whatever time is left; stops for good once each game is complete.
  for (const game of Object.keys(GAMES)) {
    if (Date.now() > deadline - 5000) break;
    try { await backtest(game, { log, deadline }); } catch (e) { log(`${GAMES[game].label} backtest failed: ${e.message}`); }
  }
  return out;
}
