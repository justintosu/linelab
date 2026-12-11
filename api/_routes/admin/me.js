import { isAdmin, configured } from "../../../lib/auth.js";
import { handler, send } from "../../../lib/http.js";
export default handler(async (req, res) => send(res, 200, { admin: isAdmin(req), configured: configured() }));
