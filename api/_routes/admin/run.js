// Run a job now: POST { job: "pull" | "generate" | "grade" | "sync", date?, sport? }
import * as nbaJobs from "../../../lib/jobs.js";
import { jobsFor, sportOf } from "../../../lib/sports.js";
import { handler, send, readBody, adminAllowed, isDate } from "../../../lib/http.js";
export default handler(async (req, res) => {
  if (!adminAllowed(req)) return send(res, 401, { error: "Log in first." });
  if (req.method !== "POST") return send(res, 405, { error: "POST only" });
  const body = await readBody(req);
  const { job, date } = body, jobs = jobsFor(body), sport = sportOf(body);
  const log = [], l = m => log.push(m);
  let result;
  const d = isDate(date) ? date : sport === "nba" ? nbaJobs.etDate() : undefined;
  if (job === "pull") result = await jobs.generate(d, { log: l, force: true });          // fresh Odds API lines (uses credits)
  else if (job === "generate") result = await jobs.generate(d, { log: l, pull: false }); // re-score saved lines (free)
  else if (job === "grade") result = await jobs.grade({ log: l });
  else if (job === "sync") {
    // Checks the whole season and fetches only games not stored yet; stops after ~45s (serverless limit).
    result = await jobs.sync({ from: jobs.SEASON_START, to: nbaJobs.etDate(-1), log: l, deadline: Date.now() + 45000 });
  }
  else return send(res, 400, { error: "job must be pull, generate, grade or sync" });
  send(res, 200, { ok: true, sport, log, picks: result?.picks?.length, remaining: result?.remaining });
});
