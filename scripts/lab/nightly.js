#!/usr/bin/env node
// LineLab nightly lab: collect new results, score the live site, re-tune every model on older games, test
// on recent games it wasn't tuned on, and write a morning report. It never changes the code or the live site:
// a winning change is written up as a proposal for you to approve.
//
//   node scripts/lab/nightly.js            full run
//   node scripts/lab/nightly.js --no-fetch skip data collection (re-run experiments on what's stored)
//   node scripts/lab/nightly.js --only esports-lol,nba-team
//
// Data, reports and logs go to LAB_DIR (default ~/LineLab-lab), outside the repo, so nothing in it can be
// deployed. Reads PANDASCORE_TOKEN from the repo's .env.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
process.chdir(REPO);
try { process.loadEnvFile(path.join(REPO, ".env")); } catch {}
const LAB = process.env.LAB_DIR || path.join(os.homedir(), "LineLab-lab");
const SITE = process.env.SITE_URL || "https://linelab-orpin.vercel.app";
// The lab always uses its own local files, never the production database.
process.env.DATA_DIR = path.join(LAB, "data");
delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SECRET_KEY; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.ODDS_API_KEY; // never spend Odds API credits from the lab
for (const d of ["data", "reports", "logs"]) fs.mkdirSync(path.join(LAB, d), { recursive: true });

const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1].split(",") : null;
const lines = [];
const log = m => { const s = `[${new Date().toISOString().slice(11, 19)}] ${m}`; lines.push(s); console.log(s); };

const { etDate } = await import("../../lib/jobs.js");
const today = etDate();
const t0 = Date.now();
log(`LineLab lab — ${today} — data in ${LAB}`);

// 1. collect
let collected = null;
if (!args.includes("--no-fetch")) {
  try { collected = await (await import("./collect.js")).collect(LAB, log); }
  catch (e) { log(`Collection failed (continuing with stored data): ${e.message}`); }
}

// 2. live scorecard (public API only)
const scorecard = [];
for (const sport of ["nba", "nfl", "cs2", "lol", "valorant", "cod"]) {
  try {
    const rec = await (await fetch(`${SITE}/api/record?sport=${sport}`)).json();
    const res = await (await fetch(`${SITE}/api/results?sport=${sport}`)).json();
    const fin = (res.games || []).filter(g => g.status === "final");
    scorecard.push({ sport, wins: rec.wins, losses: rec.losses, winRate: rec.winRate, pending: rec.pending, lastDate: res.date,
      lastWinners: fin.length ? `${fin.filter(g => g.winnerRight).length}/${fin.length}` : "—", backtest: fin.some(g => g.backtest) });
  } catch (e) { scorecard.push({ sport, error: e.message }); }
}
log(`Scorecard: ${scorecard.map(s => `${s.sport} ${s.wins ?? "?"}-${s.losses ?? "?"}`).join(", ")}`);

// 3. experiments
const { buildExperiments } = await import("./experiments.js");
const { runExperiment } = await import("./harness.js");
const results = [];
for (const exp of await buildExperiments(LAB, today)) {
  if (only && !only.includes(exp.id)) continue;
  try { results.push(await runExperiment(exp, { log })); }
  catch (e) { log(`${exp.id} failed: ${e.message}`); results.push({ id: exp.id, title: exp.title, error: e.message }); }
}

// 4. report
const { writeReport } = await import("./report.js");
const file = writeReport({ LAB, today, scorecard, results, collected, seconds: Math.round((Date.now() - t0) / 1000), log: lines });
const proposals = results.filter(r => r.propose);
log(`Report: ${file} — ${proposals.length} proposal${proposals.length === 1 ? "" : "s"}`);
if (process.platform === "darwin" && !process.env.LAB_QUIET) {
  const msg = proposals.length ? `${proposals.length} model improvement${proposals.length === 1 ? "" : "s"} to review` : "No changes beat the live models tonight";
  try { (await import("node:child_process")).execFileSync("osascript", ["-e", `display notification "${msg}" with title "LineLab lab"`]); } catch {}
}
