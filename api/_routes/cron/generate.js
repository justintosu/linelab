import * as jobs from "../../../lib/jobs.js";
import * as nfl from "../../../lib/nfl/jobs.js";
import { handler, send, cronAllowed } from "../../../lib/http.js";
export default handler(async (req, res) => {
  if (!cronAllowed(req)) return send(res, 401, { error: "unauthorized" });
  const log = [], l = m => log.push(m);
  const result = await jobs.generate(jobs.etDate(), { log: l });
  // NFL: re-score today's saved lines for games that haven't started (no new credits used).
  try { const t = jobs.etDate(); if ((await nfl.nextDate(t)) === t) await nfl.generate(t, { log: l, pull: false }); }
  catch (e) { l(`NFL failed: ${e.message}`); }
  send(res, 200, { ok: true, result, log });
});
