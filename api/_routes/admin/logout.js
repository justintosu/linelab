import { clearSession } from "../../../lib/auth.js";
import { handler, send } from "../../../lib/http.js";
export default handler(async (req, res) => { clearSession(req, res); send(res, 200, { ok: true }); });
