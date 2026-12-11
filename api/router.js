// One function for every /api/* route (Vercel's free plan allows only 12 functions).
// Handlers live in api/_routes/ — Vercel ignores "_" folders, so they are bundled here instead of deployed separately.
const ROUTES = {
  "admin/lines": () => import("./_routes/admin/lines.js"),
  "admin/login": () => import("./_routes/admin/login.js"),
  "admin/logout": () => import("./_routes/admin/logout.js"),
  "admin/me": () => import("./_routes/admin/me.js"),
  "admin/picks": () => import("./_routes/admin/picks.js"),
  "admin/run": () => import("./_routes/admin/run.js"),
  "board": () => import("./_routes/board.js"),
  "cron/daily": () => import("./_routes/cron/daily.js"),
  "cron/generate": () => import("./_routes/cron/generate.js"),
  "cron/grade": () => import("./_routes/cron/grade.js"),
  "cron/sync": () => import("./_routes/cron/sync.js"),
  "cron/watch": () => import("./_routes/cron/watch.js"),
  "games": () => import("./_routes/games.js"),
  "health": () => import("./_routes/health.js"),
  "lines": () => import("./_routes/lines.js"),
  "picks": () => import("./_routes/picks.js"),
  "record": () => import("./_routes/record.js"),
  "results": () => import("./_routes/results.js"),
};

export default async function router(req, res) {
  const url = new URL(req.url, "http://x");
  // On Vercel a rewrite passes the original path as ?__route=; the NAS server calls this directly.
  const route = (url.searchParams.get("__route") || url.pathname.replace(/^\/api\//, "")).replace(/\/$/, "");
  const load = Object.hasOwn(ROUTES, route) && ROUTES[route];
  if (!load) {
    res.statusCode = 404;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ error: `no API route /api/${route}` }));
  }
  return (await load()).default(req, res);
}
