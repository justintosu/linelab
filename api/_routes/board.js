// Projections for every player on a date's slate (with model evaluation where a line exists). ?sport=nba|nfl
import { etDate } from "../../lib/jobs.js";
import { jobsFor, sportOf } from "../../lib/sports.js";
import { handler, send, query, isDate } from "../../lib/http.js";
export default handler(async (req, res) => {
  const q = query(req), jobs = jobsFor(q);
  const date = isDate(q.date) ? q.date : sportOf(q) === "nba" ? etDate() : undefined; // NFL: next game day
  send(res, 200, { sport: sportOf(q), ...(await jobs.board(date)) }, "s-maxage=300, stale-while-revalidate=900");
});
