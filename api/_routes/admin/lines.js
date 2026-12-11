// Admin line management.
//   GET    ?date=                      lines for a date
//   POST   { date, text }              bulk add: one "Player, stat, line" per row (commas or tabs)
//   DELETE ?id=<line id>               remove one line
import { getLines, addManualLines } from "../../../lib/lines.js";
import { etDate } from "../../../lib/jobs.js";
import * as store from "../../../lib/store.js";
import { STATS } from "../../../lib/model.js";
import { handler, send, query, readBody, adminAllowed, isDate } from "../../../lib/http.js";

const ALIASES = {
  pts: "pts", points: "pts", p: "pts",
  reb: "reb", rebs: "reb", rebounds: "reb", r: "reb",
  ast: "ast", asts: "ast", assists: "ast", a: "ast",
  fg3m: "fg3m", "3pm": "fg3m", "3pt": "fg3m", "3-pt made": "fg3m", "3pt made": "fg3m", threes: "fg3m", "3s": "fg3m",
  pra: "pra", "pts+rebs+asts": "pra", "p+r+a": "pra",
  pr: "pr", "pts+rebs": "pr", "p+r": "pr",
  pa: "pa", "pts+asts": "pa", "p+a": "pa",
  ra: "ra", "rebs+asts": "ra", "r+a": "ra",
  stocks: "stocks", "blks+stls": "stocks", "stl+blk": "stocks", "blk+stl": "stocks", "s+b": "stocks",
};

export function parseLines(text) {
  const ok = [], errors = [];
  for (const [i, raw] of String(text || "").split(/\r?\n/).entries()) {
    const row = raw.trim();
    if (!row || row.startsWith("#")) continue;
    const parts = row.split(/\t|,/).map(s => s.trim()).filter(Boolean);
    if (parts.length < 3) { errors.push(`Row ${i + 1}: need "Player, stat, line" — got "${row}"`); continue; }
    const line = Number(parts.at(-1));
    const stat = ALIASES[parts.at(-2).toLowerCase().replace(/\s+/g, " ")];
    const player = parts.slice(0, -2).join(" ");
    if (!stat) { errors.push(`Row ${i + 1}: unknown stat "${parts.at(-2)}"`); continue; }
    if (!Number.isFinite(line) || line < 0) { errors.push(`Row ${i + 1}: bad line "${parts.at(-1)}"`); continue; }
    ok.push({ player, stat, line });
  }
  return { ok, errors };
}

export default handler(async (req, res) => {
  if (!adminAllowed(req)) return send(res, 401, { error: "Log in first." });
  const q = query(req);
  if (req.method === "GET") {
    const date = isDate(q.date) ? q.date : etDate();
    return send(res, 200, { date, lines: (await getLines(date)).sort((a, b) => a.player.localeCompare(b.player)), stats: Object.fromEntries(Object.entries(STATS).map(([k, v]) => [k, v.label])) });
  }
  if (req.method === "POST") {
    const { date, text } = await readBody(req);
    if (!isDate(date)) return send(res, 400, { error: "Pick a date." });
    const { ok, errors } = parseLines(text);
    const saved = await addManualLines(date, ok);
    return send(res, 200, { saved: saved.length, errors });
  }
  if (req.method === "DELETE") {
    if (!q.id) return send(res, 400, { error: "id required" });
    await store.remove("lines", [q.id]);
    return send(res, 200, { ok: true });
  }
  send(res, 405, { error: "method not allowed" });
});
