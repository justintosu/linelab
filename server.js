// Server for local dev and always-on hosting (NAS/Docker): serves the static site (public/) and routes /api/* to the same handlers Vercel runs.
// Loads .env if present.  Run: npm run dev  →  http://localhost:3000
import http from "node:http";
import router from "./api/router.js";
import fs from "node:fs/promises";
import path from "node:path";
try { process.loadEnvFile?.(".env"); } catch {}

const PORT = process.env.PORT || 3000;
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };
const PUBLIC = new Set(["/index.html", "/styles.css", "/app.js", "/admin.html", "/admin.js"]);

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname.startsWith("/api/")) {
    try {
      return await router(req, res);
    } catch (e) {
      console.error(e);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: e.message }));
    }
  }
  const p = url.pathname === "/" ? "/index.html" : url.pathname === "/admin" ? "/admin.html" : url.pathname;
  if (!PUBLIC.has(p)) { res.statusCode = 404; return res.end("Not found"); }
  res.setHeader("Content-Type", TYPES[path.extname(p)] || "application/octet-stream");
  res.end(await fs.readFile(path.join(process.cwd(), "public", p)));
}).listen(PORT, () => {
  console.log(`LineLab server → http://localhost:${PORT}`);
  if (process.env.SCHEDULER !== "off") import("./lib/scheduler.js").then(s => s.start()).catch(e => console.error(e));
});
