import * as jobs from "../../../lib/jobs.js";
import * as nfl from "../../../lib/nfl/jobs.js";
import { esportsDaily } from "../../../lib/esports/daily.js";
import { handler, send, cronAllowed } from "../../../lib/http.js";
export default handler(async (req, res) => {
  if (!cronAllowed(req)) return send(res, 401, { error: "unauthorized" });
  const t0 = Date.now(), log = [], l = m => log.push(m);
  const result = await jobs.generate(jobs.etDate(), { log: l });
  // NFL: re-score today's saved lines for games that haven't started (no new credits used).
  try { const t = jobs.etDate(); if ((await nfl.nextDate(t)) === t) await nfl.generate(t, { log: l, pull: false }); }
  catch (e) { l(`NFL failed: ${e.message}`); }
  const esports = await esportsDaily({ log: l, deadline: t0 + 45000 }); // leaves ~15s of the 60s limit
  send(res, 200, { ok: true, result, esports, log });
});
