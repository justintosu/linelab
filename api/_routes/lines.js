// GET  /api/lines?date=YYYY-MM-DD
// POST /api/lines  { "date": "2026-12-10", "lines": [{ "player": "Jalen Brunson", "stat": "pts", "line": 26.5 }] }
//      (admin only: logged-in session or Authorization: Bearer $ADMIN_PASSWORD)
import { getLines, addManualLines } from "../../lib/lines.js";
import { etDate } from "../../lib/jobs.js";
import { STATS } from "../../lib/model.js";
import { handler, send, query, readBody, adminAllowed, isDate } from "../../lib/http.js";
export default handler(async (req, res) => {
  if (req.method === "POST") {
    if (!adminAllowed(req)) return send(res, 401, { error: "unauthorized" });
    const { date, lines } = await readBody(req);
    if (!isDate(date) || !Array.isArray(lines)) return send(res, 400, { error: "need date and lines[]" });
    const bad = lines.find(l => !STATS[l.stat] || !l.player || isNaN(Number(l.line)));
    if (bad) return send(res, 400, { error: "bad line", line: bad, stats: Object.keys(STATS) });
    return send(res, 200, { saved: await addManualLines(date, lines) });
  }
  const { date } = query(req);
  send(res, 200, { lines: await getLines(isDate(date) ? date : etDate()) });
});
