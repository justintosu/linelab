// Predicted vs final for one date. Grades anything that has finished first (at most every 10 minutes).
import { etDate } from "../../lib/jobs.js";
import { jobsFor, sportOf } from "../../lib/sports.js";
import { handler, send, query, isDate } from "../../lib/http.js";
export default handler(async (req, res) => {
  const q = query(req), jobs = jobsFor(q);
  await jobs.gradeIfDue().catch(e => console.error("grade failed", e));
  const date = isDate(q.date) ? q.date : jobs.latestResultDate ? await jobs.latestResultDate() : etDate();
  send(res, 200, { sport: sportOf(q), ...(await jobs.results(date)) }, "s-maxage=60, stale-while-revalidate=300");
});
