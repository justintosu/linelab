import { checkPassword, setSession, configured, rateLimited, recordFailure, clearFailures } from "../../../lib/auth.js";
import { handler, send, readBody } from "../../../lib/http.js";
export default handler(async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "POST only" });
  if (!configured()) return send(res, 503, { error: "Admin login isn't set up. Add ADMIN_PASSWORD to the .env file and restart." });
  if (rateLimited(req)) return send(res, 429, { error: "Too many attempts. Try again in 15 minutes." });
  const { password } = await readBody(req);
  if (!checkPassword(password)) { recordFailure(req); return send(res, 401, { error: "Wrong password." }); }
  clearFailures(req);
  setSession(req, res);
  send(res, 200, { ok: true });
});
