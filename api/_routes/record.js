import { record, gradeIfDue } from "../../lib/jobs.js";
import { handler, send } from "../../lib/http.js";
export default handler(async (req, res) => {
  await gradeIfDue().catch(e => console.error("grade failed", e));
  send(res, 200, await record(), "s-maxage=120, stale-while-revalidate=600");
});
