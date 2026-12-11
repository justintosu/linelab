import { etDate } from "../../lib/jobs.js";
import { jobsFor, sportOf, ESPORTS } from "../../lib/sports.js";
import { handler, send, query, isDate } from "../../lib/http.js";
export default handler(async (req, res) => {
  const q = query(req), jobs = jobsFor(q);
  // Esports with no date: every pick not graded yet (matches run around the clock).
  const d = isDate(q.date) ? q.date : ESPORTS.includes(sportOf(q)) ? null : sportOf(q) === "nba" ? etDate() : await jobs.nextDate();
  send(res, 200, { sport: sportOf(q), date: d, picks: await jobs.picks(d || undefined) }, "s-maxage=60, stale-while-revalidate=300");
});
