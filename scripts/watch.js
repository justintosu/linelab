#!/usr/bin/env node
// Game-day injury watcher, run every 10 minutes by the Mac mini (installed by scripts/lab/install.sh).
// Between 11am and midnight ET it asks the live site to check the injury reports (lib/watch.js); the site
// pulls picks on players ruled out and re-scores. Each pulled pick shows a Mac notification and is logged
// to ~/LineLab-lab/watch.jsonl, which the lab dashboard shows.
//   node scripts/watch.js [--force]      (--force: run outside game hours)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
try { process.loadEnvFile(path.join(REPO, ".env")); } catch {}
const LAB = process.env.LAB_DIR || path.join(os.homedir(), "LineLab-lab");
const SITE = process.env.WATCH_URL || "https://linelab-orpin.vercel.app";
const hourET = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(new Date()));
if (!process.argv.includes("--force") && hourET < 11) process.exit(0); // nothing to watch overnight
if (!process.env.WATCH_SECRET) { console.error("WATCH_SECRET is missing from .env"); process.exit(1); }

const notify = (title, msg) => { try { execFileSync("osascript", ["-e", `display notification ${JSON.stringify(msg)} with title ${JSON.stringify(title)}`]); } catch {} };
const t0 = Date.now();
let body;
try {
  const r = await fetch(`${SITE}/api/cron/watch`, { method: "POST", headers: { Authorization: `Bearer ${process.env.WATCH_SECRET}` }, signal: AbortSignal.timeout(70000) });
  body = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
} catch (e) { body = { ok: false, error: e.message }; }

fs.mkdirSync(LAB, { recursive: true });
fs.appendFileSync(path.join(LAB, "watch.jsonl"), JSON.stringify({ at: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), ...body }) + "\n");
for (const l of body.log || []) if (/pulled /.test(l)) notify("LineLab: pick pulled", l.replace(/^\w+: pulled /, ""));
console.log(body.ok ? (body.log?.length ? body.log.join("\n") : "no changes") : `failed: ${body.error}`);
if (!body.ok) process.exit(1);
