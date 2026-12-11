import { backend } from "../../lib/store.js";
import { handler, send } from "../../lib/http.js";
export default handler(async (req, res) => send(res, 200, { ok: true, storage: backend, time: new Date().toISOString() }));
