// Game-day injury check (see lib/watch.js). Called every ~10 minutes by the Mac mini with
// `Authorization: Bearer $WATCH_SECRET` (its own secret, so the Mac never needs CRON_SECRET).
import crypto from "node:crypto";
import { watch } from "../../../lib/watch.js";
import { handler, send, cronAllowed } from "../../../lib/http.js";
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
export default handler(async (req, res) => {
  const bearer = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const secret = process.env.WATCH_SECRET || "";
  if (!(secret && bearer && same(bearer, secret)) && !(process.env.CRON_SECRET && cronAllowed(req))) return send(res, 401, { error: "unauthorized" });
  const log = [];
  const results = await watch({ log: m => log.push(m) });
  send(res, 200, { ok: true, results, log });
});
