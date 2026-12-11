// Step 1: bring the lab's local copy of the data up to date. Everything lives in LAB_DIR (outside the repo):
//   data/      NBA and NFL box scores and games (ESPN), synced with the same code the site uses
//   esports/   every finished CS2, LoL, Valorant and CoD match since Jan 1 (PandaScore), one file per game
// Reads only public sources and the PandaScore token; never writes to the live site or its database.
import fs from "node:fs";
import path from "node:path";

export async function collect(LAB, log) {
  const jobs = await import("../../lib/jobs.js");
  const nfl = await import("../../lib/nfl/jobs.js");
  const out = {};
  const t = Date.now();
  out.nba = await jobs.sync({ from: jobs.SEASON_START, to: jobs.etDate(-1), log: () => {} });
  log(`NBA: synced through ${jobs.etDate(-1)} (${((Date.now() - t) / 1000).toFixed(0)}s)`);
  out.nfl = await nfl.sync({ log: () => {} });
  log(`NFL: synced`);
  if (process.env.PANDASCORE_TOKEN) out.esports = await esports(LAB, log);
  else log("Esports: skipped (PANDASCORE_TOKEN not set)");
  return out;
}

export const ES_GAMES = { cs2: "csgo", lol: "lol", valorant: "valorant", cod: "codmw" };
export const esFile = (LAB, g) => path.join(LAB, "esports", `${g}.json`);

async function esports(LAB, log) {
  const ps = await import("../../lib/esports/pandascore.js");
  fs.mkdirSync(path.join(LAB, "esports"), { recursive: true });
  const out = {};
  for (const [g, psg] of Object.entries(ES_GAMES)) {
    const f = esFile(LAB, g);
    const have = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : [];
    const last = have.map(m => m.begin).filter(Boolean).sort().at(-1);
    // Re-check the last 3 days (late results), or everything since Jan 1 on the first run.
    const from = last ? new Date(Date.parse(last) - 3 * 864e5).toISOString() : "2026-01-01T00:00:00Z";
    const { matches } = await ps.finished(psg, g, from, new Date().toISOString());
    const byId = new Map(have.map(m => [m.id, m]));
    for (const m of matches) byId.set(m.id, m);
    const all = [...byId.values()].sort((a, b) => (a.begin || "").localeCompare(b.begin || ""));
    fs.writeFileSync(f, JSON.stringify(all));
    out[g] = { total: all.length, fetched: matches.length };
    log(`${g}: ${matches.length} matches fetched, ${all.length} stored`);
  }
  return out;
}
