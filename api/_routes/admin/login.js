import { checkPassword, setSession, configured, rateLimited, recordFailure, clearFailures } from "../../../lib/auth.js";
import { handler, send, readBody } from "../../../lib/http.js";
export default handler(async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "POST only" });
  if (!configured()) return send(res, 503, { error: "Admin login isn't set up. Add ADMIN_PASSWORD to the .env file and restart." });
  if (await rateLimited(req)) return send(res, 429, { error: "Too many attempts. Try again later." });
  const { password } = await readBody(req);
  if (!checkPassword(password)) { await recordFailure(req); return send(res, 401, { error: "Wrong password." }); }
  await clearFailures(req);
  setSession(req, res);
  send(res, 200, { ok: true });
});
