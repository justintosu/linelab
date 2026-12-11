// Predicted vs final for one date. Grades anything that has finished first (at most every 10 minutes).
import { results, gradeIfDue, etDate } from "../../lib/jobs.js";
import { handler, send, query, isDate } from "../../lib/http.js";
export default handler(async (req, res) => {
  const { date } = query(req);
  await gradeIfDue().catch(e => console.error("grade failed", e));
  send(res, 200, await results(isDate(date) ? date : etDate()), "s-maxage=60, stale-while-revalidate=300");
});
