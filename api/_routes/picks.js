import { picks, etDate } from "../../lib/jobs.js";
import { handler, send, query, isDate } from "../../lib/http.js";
export default handler(async (req, res) => {
  const { date } = query(req);
  const d = isDate(date) ? date : etDate();
  send(res, 200, { date: d, picks: await picks(d) }, "s-maxage=60, stale-while-revalidate=300");
});
