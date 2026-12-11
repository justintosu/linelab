// Projections for every rotation player on a date's slate (with model evaluation where a line exists).
import { board, etDate } from "../../lib/jobs.js";
import { handler, send, query, isDate } from "../../lib/http.js";
export default handler(async (req, res) => {
  const { date } = query(req);
  send(res, 200, await board(isDate(date) ? date : etDate()), "s-maxage=300, stale-while-revalidate=900");
});
