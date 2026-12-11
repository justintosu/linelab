import * as jobs from "../../../lib/jobs.js";
import { handler, send, cronAllowed } from "../../../lib/http.js";
export default handler(async (req, res) => {
  if (!cronAllowed(req)) return send(res, 401, { error: "unauthorized" });
  const log = [];
  const result = await jobs.sync({ from: jobs.etDate(-3), to: jobs.etDate(-1), log: m => log.push(m) });
  send(res, 200, { ok: true, result, log });
});
