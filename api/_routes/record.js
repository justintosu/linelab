import { record } from "../../lib/jobs.js";
import { handler, send } from "../../lib/http.js";
export default handler(async (req, res) => send(res, 200, await record(), "s-maxage=120, stale-while-revalidate=600"));
