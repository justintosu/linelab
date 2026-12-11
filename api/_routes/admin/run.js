// Run a job now: POST { job: "pull" | "generate" | "grade" | "sync", date? }
import * as jobs from "../../../lib/jobs.js";
import { handler, send, readBody, adminAllowed, isDate } from "../../../lib/http.js";
export default handler(async (req, res) => {
  if (!adminAllowed(req)) return send(res, 401, { error: "Log in first." });
  if (req.method !== "POST") return send(res, 405, { error: "POST only" });
  const { job, date } = await readBody(req);
  const log = [], l = m => log.push(m);
  let result;
  const d = isDate(date) ? date : jobs.etDate();
  if (job === "pull") result = await jobs.generate(d, { log: l, force: true });          // fresh Odds API lines (uses credits)
  else if (job === "generate") result = await jobs.generate(d, { log: l, pull: false }); // re-score saved lines (free)
  else if (job === "grade") result = await jobs.grade({ log: l });
  else if (job === "sync") {
    // Checks the whole season and fetches only games not stored yet, so a fresh deploy fills itself.
    // Stops starting new games after ~45s to fit a serverless time limit; click again to continue.
    result = await jobs.sync({ from: jobs.SEASON_START, to: jobs.etDate(-1), log: l, deadline: Date.now() + 45000 });
  }
  else return send(res, 400, { error: "job must be pull, generate, grade or sync" });
  send(res, 200, { ok: true, log, picks: result?.picks?.length, remaining: result?.remaining });
});
