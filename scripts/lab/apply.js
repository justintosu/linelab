// Apply an approved lab proposal to the model code, prove it's the setting that was tested, deploy, commit.
// Each step must pass before the next; if anything fails, the file is restored and nothing is deployed.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fromJSON } from "./report.js";

const lit = v => (v === Infinity ? "Infinity" : v === -Infinity ? "-Infinity" : JSON.stringify(v));
function objLit(o) { // object literal in the code's own style: { kind: "bt", halfLife: 240, ... }
  if (o && typeof o === "object" && !Array.isArray(o)) return `{ ${Object.entries(o).map(([k, v]) => `${k}: ${objLit(v)}`).join(", ")} }`;
  return lit(o);
}

/** Edit the source text. Returns the new text; throws if the target isn't found exactly once. */
export function patchSource(src, patch, note) {
  const start = src.indexOf(`export const ${patch.object} = {`);
  if (start < 0) throw new Error(`${patch.object} not found`);
  const end = src.indexOf("\n};", start);
  let block = src.slice(start, end);
  if (patch.set) {
    for (const [k, v] of Object.entries(patch.set)) {
      const re = new RegExp(`(^\\s*${k}:\\s*)([^,\\n]+),[^\\n]*`, "m");
      if (!re.test(block)) throw new Error(`${patch.object}.${k} not found`);
      block = block.replace(re, (_, pre, old) => `${pre}${lit(v)}, // was ${old.trim()}; ${note}`);
    }
  } else if (patch.entry) {
    const re = new RegExp(`^(\\s*)${patch.entry}:.*,\\s*(//.*)?$`, "m");
    if (!re.test(block)) throw new Error(`${patch.object}.${patch.entry} not found`);
    block = block.replace(re, `$1${patch.entry}: ${objLit(patch.value)}, // ${note}`);
  } else throw new Error("empty patch");
  return src.slice(0, start) + block + src.slice(end);
}

/** Run the whole approval. `step(msg)` reports progress. */
export async function approve({ REPO, LAB, proposal, deploy = true, push = true, step = () => {} }) {
  const file = path.join(REPO, proposal.patch.file);
  const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });
  const dirty = sh("git", ["status", "--porcelain", "--", proposal.patch.file]).trim();
  if (dirty) throw new Error(`${proposal.patch.file} has uncommitted changes; commit or discard them first`);
  const before = fs.readFileSync(file, "utf8");
  const restore = () => fs.writeFileSync(file, before);
  const today = new Date().toISOString().slice(0, 10);
  try {
    step(`Editing ${proposal.patch.file}`);
    fs.writeFileSync(file, patchSource(before, proposal.patch, `lab proposal approved ${today}`));
    sh(process.execPath, ["--check", file]);

    step("Re-running the experiment on the edited code (no new downloads)");
    sh(process.execPath, ["scripts/lab/nightly.js", "--no-fetch", "--only", proposal.id], { env: { ...process.env, LAB_DIR: LAB, LAB_QUIET: "1", LAB_NO_HISTORY: "1" }, timeout: 15 * 60e3 });
    const rerun = fromJSON(fs.readFileSync(path.join(LAB, "results", "latest.json"), "utf8")).results.find(r => r.id === proposal.id);
    const want = proposal.patch.set || proposal.patch.value;
    const have = proposal.patch.set ? Object.fromEntries(Object.keys(want).map(k => [k, rerun.liveCfg[k]])) : rerun.liveCfg;
    if (lit(JSON.parse(JSON.stringify(have, (k, v) => (v === Infinity ? "Infinity" : v)))) !== lit(JSON.parse(JSON.stringify(want, (k, v) => (v === Infinity ? "Infinity" : v)))))
      throw new Error("the edited code doesn't load the proposed settings");
    step(`Check passed: the live code now uses the proposed settings (score ${rerun.live.test.toFixed(4)}, was ${proposal.live.test.toFixed(4)})`);

    let url = null;
    if (deploy) {
      step("Deploying to Vercel (about a minute)");
      const out = sh("npx", ["-y", "vercel@latest", "deploy", "--prod", "--yes"], { timeout: 10 * 60e3 });
      url = (out.match(/https:\/\/[^\s"]+\.vercel\.app/g) || []).at(-1) || null;
      step(`Deployed${url ? `: ${url}` : ""}`);
    }
    step("Committing");
    sh("git", ["add", "--", proposal.patch.file]);
    sh("git", ["commit", "-m", `Lab: ${proposal.title} — ${proposal.apply}\n\nApproved in the lab dashboard. Test window ${proposal.testFrom} on (${proposal.nTest} predictions): ${proposal.metric} ${proposal.live.test.toFixed(4)} -> ${proposal.best.test.toFixed(4)}, better in ${(proposal.pBetter * 100).toFixed(0)}% of resamples.`]);
    if (push) { try { sh("git", ["push", "-q"]); step("Pushed to GitHub"); } catch (e) { step(`Committed, but push failed (${e.message.split("\n")[0]}); run git push later`); } }
    return { ok: true, url };
  } catch (e) {
    restore();
    const msg = (e.stderr || e.message || String(e)).toString().trim().split("\n").slice(-3).join(" ");
    throw new Error(`${msg} — the file was restored; nothing was committed${deploy ? "" : ""}.`);
  }
}
