#!/usr/bin/env node
// LineLab lab dashboard: http://localhost:4321 (this Mac only).
// Shows each night's results and accuracy over time; Approve applies a proposal to the code, checks it,
// deploys and commits (see apply.js); Reject records it so the same proposal isn't shown again.
//   node scripts/lab/dashboard.js          LAB_DEPLOY=0 to approve without deploying or pushing (testing)
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fromJSON, toJSON } from "./report.js";
import { approve } from "./apply.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
try { process.loadEnvFile(path.join(REPO, ".env")); } catch {}
const LAB = process.env.LAB_DIR || path.join(os.homedir(), "LineLab-lab");
const PORT = Number(process.env.LAB_PORT || 4321);
const DEPLOY = process.env.LAB_DEPLOY !== "0";
const TOKEN = crypto.randomBytes(16).toString("hex"); // required on every action, only known to this page
const DECISIONS = path.join(LAB, "decisions.jsonl");
fs.mkdirSync(path.join(LAB, "results"), { recursive: true });

const readJSONL = f => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(l => fromJSON(l)) : []);
const keyOf = r => crypto.createHash("sha1").update(r.id + toJSON(r.patch)).digest("hex").slice(0, 12);
let job = null; // one action at a time: { kind, title, status, steps: [{t, msg}], startedAt }

function state() {
  const latestFile = path.join(LAB, "results", "latest.json");
  const latest = fs.existsSync(latestFile) ? fromJSON(fs.readFileSync(latestFile, "utf8")) : null;
  const decisions = readJSONL(DECISIONS);
  const decided = new Map(decisions.map(d => [d.key, d]));
  const results = (latest?.results || []).map(r => ({ ...r, key: r.propose ? keyOf(r) : null }));
  return {
    deploy: DEPLOY, lab: LAB, latest: latest && { date: latest.date, at: latest.at, seconds: latest.seconds, scorecard: latest.scorecard },
    results, pending: results.filter(r => r.propose && !decided.has(r.key)),
    history: readJSONL(path.join(LAB, "history.jsonl")).slice(-60), decisions: decisions.slice(-30).reverse(), job,
    watch: (() => { const w = readJSONL(path.join(LAB, "watch.jsonl")); return { last: w.at(-1) || null, events: w.filter(x => !x.ok || x.log?.some(l => /pulled |changed/.test(l))).slice(-25).reverse() }; })(),
  };
}

function startJob(kind, title, fn) {
  if (job?.status === "running") throw new Error("Another action is still running.");
  job = { kind, title, status: "running", steps: [], startedAt: new Date().toISOString() };
  const step = msg => job.steps.push({ t: new Date().toISOString(), msg });
  Promise.resolve().then(() => fn(step)).then(
    () => { job.status = "done"; },
    e => { job.status = "failed"; step(`Failed: ${e.message}`); });
}

const actions = {
  approve: ({ id, key }) => {
    const r = state().pending.find(p => p.id === id && p.key === key);
    if (!r) throw new Error("That proposal is no longer pending. Refresh the page.");
    startJob("approve", `Approve: ${r.title}`, async step => {
      const out = await approve({ REPO, LAB, proposal: r, deploy: DEPLOY, push: DEPLOY, step });
      fs.appendFileSync(DECISIONS, toJSON({ key, id, title: r.title, change: r.apply, decision: "approved", at: new Date().toISOString(), deployed: DEPLOY, url: out.url }).replace(/\n\s*/g, "") + "\n");
      step(DEPLOY ? "Done: live on the site." : "Done (test mode: not deployed or pushed).");
    });
  },
  reject: ({ id, key }) => {
    const r = state().pending.find(p => p.id === id && p.key === key);
    if (!r) throw new Error("That proposal is no longer pending.");
    fs.appendFileSync(DECISIONS, toJSON({ key, id, title: r.title, change: r.apply, decision: "rejected", at: new Date().toISOString() }).replace(/\n\s*/g, "") + "\n");
  },
  run: () => startJob("run", "Lab run (collect, re-tune, report)", step => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(HERE, "nightly.js")], { cwd: REPO, env: { ...process.env, LAB_DIR: LAB, LAB_QUIET: "1" } });
    let buf = "";
    const take = d => { buf += d; const lines = buf.split("\n"); buf = lines.pop(); lines.filter(Boolean).forEach(l => step(l.replace(/^\[[\d:]+\]\s*/, ""))); };
    p.stdout.on("data", take); p.stderr.on("data", take);
    p.on("close", code => (code === 0 ? resolve() : reject(new Error(`exit code ${code}`))));
  })),
};

http.createServer(async (req, res) => {
  const send = (code, body, type = "application/json") => { res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", "X-Frame-Options": "DENY" }); res.end(type === "application/json" ? JSON.stringify(body) : body); };
  try {
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && url.pathname === "/") return send(200, fs.readFileSync(path.join(HERE, "dashboard.html"), "utf8").replace("__TOKEN__", TOKEN), "text/html; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/api/state") return send(200, JSON.parse(toJSON(state())));
    if (req.method === "GET" && url.pathname === "/report") {
      const f = path.join(LAB, "reports", "latest.md");
      return send(200, fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "No report yet.", "text/plain; charset=utf-8");
    }
    if (req.method === "POST" && url.pathname.startsWith("/api/")) {
      // Only this page can act: it must send the per-run token, and come from this origin.
      const origin = req.headers.origin;
      if (req.headers["x-lab-token"] !== TOKEN || (origin && origin !== `http://localhost:${PORT}` && origin !== `http://127.0.0.1:${PORT}`)) return send(403, { error: "forbidden" });
      let body = ""; for await (const c of req) body += c;
      const fn = actions[url.pathname.slice(5)];
      if (!fn) return send(404, { error: "unknown action" });
      fn(body ? JSON.parse(body) : {});
      return send(200, { ok: true });
    }
    send(404, { error: "not found" });
  } catch (e) { send(400, { error: e.message }); }
}).listen(PORT, "127.0.0.1", () => console.log(`LineLab lab dashboard → http://localhost:${PORT}${DEPLOY ? "" : "  (test mode: approvals don't deploy)"}`));
