// Small helpers shared by API handlers (work on Vercel and in the local dev server).
export function send(res, status, body, cache = "no-store") {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", cache);
  res.end(JSON.stringify(body));
}
export const query = req => Object.fromEntries(new URL(req.url, "http://x").searchParams);
export async function readBody(req) {
  if (req.body) return typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  let data = "";
  for await (const chunk of req) data += chunk;
  return data ? JSON.parse(data) : {};
}
import { isAdmin } from "./auth.js";
const bearer = req => (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
/** Cron routes: Vercel sends `Authorization: Bearer $CRON_SECRET`; a logged-in admin may also trigger them.
 *  With no CRON_SECRET set they stay open (local dev / private NAS). */
export const cronAllowed = req => !process.env.CRON_SECRET || bearer(req) === process.env.CRON_SECRET || isAdmin(req);
/** Admin-only routes: logged-in session or `Authorization: Bearer <ADMIN_PASSWORD>`. */
export const adminAllowed = req => isAdmin(req);
export const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || "");
export function handler(fn) {
  return async (req, res) => {
    try { await fn(req, res); }
    catch (e) { console.error(e); send(res, 500, { error: e.message }); }
  };
}
