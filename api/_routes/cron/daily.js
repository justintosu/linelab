// Morning job (6am ET): pull recent box scores and grade, for every sport. NFL lines are pulled here on game
// days, since Sunday games start at 1pm ET, the same time as the afternoon job.
import * as jobs from "../../../lib/jobs.js";
import * as nfl from "../../../lib/nfl/jobs.js";
import { esportsDaily } from "../../../lib/esports/daily.js";
import { handler, send, cronAllowed } from "../../../lib/http.js";
export default handler(async (req, res) => {
  if (!cronAllowed(req)) return send(res, 401, { error: "unauthorized" });
  const t0 = Date.now(), log = [], l = m => log.push(m);
  const synced = await jobs.sync({ from: jobs.etDate(-3), to: jobs.etDate(-1), log: l });
  const graded = await jobs.grade({ log: l });
  let nflResult = null;
  try {
    await nfl.sync({ log: l, deadline: Date.now() + 25000 }); // whole season: only fetches games not stored yet
    await nfl.grade({ log: l });
    const today = jobs.etDate();
    if ((await nfl.nextDate(today)) === today) nflResult = await nfl.generate(today, { log: l });
  } catch (e) { l(`NFL failed: ${e.message}`); }
  const esports = await esportsDaily({ log: l, deadline: t0 + 45000 }); // leaves ~15s of the 60s limit
  send(res, 200, { ok: true, synced, graded, nfl: nflResult && { picks: nflResult.picks.length }, esports, log });
});
