import { jobsFor, sportOf } from "../../lib/sports.js";
import { handler, send, query } from "../../lib/http.js";
export default handler(async (req, res) => {
  const q = query(req), jobs = jobsFor(q);
  await jobs.gradeIfDue().catch(e => console.error("grade failed", e));
  send(res, 200, { sport: sportOf(q), ...(await jobs.record()) }, "s-maxage=120, stale-while-revalidate=600");
});
