// Built-in scheduler for always-on hosts (NAS, VPS, Docker). Times are US Eastern.
//   06:00        sync yesterday's box scores + grade picks
//   12:00, 17:00 refresh lines and generate picks (lines move during the day)
//   every 30 min 19:00–02:00  grade picks as games finish
import * as jobs from "./jobs.js";

const ran = new Set();
const log = m => console.log(`[scheduler ${new Date().toISOString()}] ${m}`);

async function once(key, fn) {
  if (ran.has(key)) return;
  ran.add(key);
  try { await fn(); } catch (e) { log(`${key} failed: ${e.message}`); ran.delete(key); }
}

async function tick() {
  const h = jobs.etHour(), d = jobs.etDate(), m = new Date().getMinutes();
  if (h >= 6) await once(`${d}|morning`, async () => {
    await jobs.sync({ from: jobs.etDate(-3), to: jobs.etDate(-1), log });
    await jobs.grade({ log });
  });
  // Lines are pulled once (at noon by default); the 5 pm run re-scores saved lines with the latest injury news.
  if (h >= 12) await once(`${d}|gen12`, () => jobs.generate(d, { log }));
  if (h >= 17) await once(`${d}|gen17`, () => jobs.generate(d, { log }));
  if (h >= 19 || h < 2) await once(`${d}|${h}|${m < 30 ? 0 : 30}|grade`, () => jobs.grade({ log }));
}

export async function start() {
  const store = await import("./store.js");
  if (!(await store.list("games")).length) {
    log("no data yet — syncing the season so far (first run only, ~1 min)");
    await jobs.sync({ log });
  }
  await tick();
  setInterval(() => tick().catch(e => log(e.message)), 5 * 60e3);
  log("running");
}
