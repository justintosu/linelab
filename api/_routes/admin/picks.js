// DELETE ?id=  — remove a pick that hasn't been graded yet (e.g. it came from a wrong line).
import * as store from "../../../lib/store.js";
import { handler, send, query, adminAllowed } from "../../../lib/http.js";
export default handler(async (req, res) => {
  if (!adminAllowed(req)) return send(res, 401, { error: "Log in first." });
  if (req.method !== "DELETE") return send(res, 405, { error: "DELETE only" });
  const { id } = query(req);
  const pick = (await store.list("picks")).find(p => p.id === id);
  if (!pick) return send(res, 404, { error: "No such pick." });
  if (pick.status !== "pending") return send(res, 409, { error: "Graded picks stay on the public record." });
  await store.remove("picks", [id]);
  send(res, 200, { ok: true });
});
