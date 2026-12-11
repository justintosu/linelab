import { etDate } from "../../lib/jobs.js";
import { jobsFor, sportOf } from "../../lib/sports.js";
import { handler, send, query, isDate } from "../../lib/http.js";
export default handler(async (req, res) => {
  const q = query(req), jobs = jobsFor(q);
  const d = isDate(q.date) ? q.date : sportOf(q) === "nba" ? etDate() : await jobs.nextDate();
  send(res, 200, { sport: sportOf(q), date: d, picks: await jobs.picks(d) }, "s-maxage=60, stale-while-revalidate=300");
});
