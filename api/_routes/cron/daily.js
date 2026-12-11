// Morning job: pull yesterday's box scores, then grade yesterday's picks.
import * as jobs from "../../../lib/jobs.js";
import { handler, send, cronAllowed } from "../../../lib/http.js";
export default handler(async (req, res) => {
  if (!cronAllowed(req)) return send(res, 401, { error: "unauthorized" });
  const log = [];
  const synced = await jobs.sync({ from: jobs.etDate(-3), to: jobs.etDate(-1), log: m => log.push(m) });
  const graded = await jobs.grade({ log: m => log.push(m) });
  send(res, 200, { ok: true, synced, graded, log });
});
