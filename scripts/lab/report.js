// Step 4: the morning report (Markdown) plus a one-line-per-night history for tracking progress over time.
import fs from "node:fs";
import path from "node:path";

const pct = x => (x == null ? "—" : `${(x * 100).toFixed(1)}%`);
const num = x => (x == null || !Number.isFinite(x) ? "—" : x.toFixed(4));

// JSON can't hold Infinity (a setting value), so it's written as the string "Infinity" and read back.
export const toJSON = o => JSON.stringify(o, (k, v) => (v === Infinity ? "Infinity" : v === -Infinity ? "-Infinity" : v), 1);
export const fromJSON = s => JSON.parse(s, (k, v) => (v === "Infinity" ? Infinity : v === "-Infinity" ? -Infinity : v));

export function writeReport({ LAB, today, scorecard, results, collected, seconds, log }) {
  const proposals = results.filter(r => r.propose);
  fs.mkdirSync(path.join(LAB, "results"), { recursive: true });
  const doc = toJSON({ date: today, at: new Date().toISOString(), seconds, scorecard, results, log });
  fs.writeFileSync(path.join(LAB, "results", `${today}.json`), doc);
  fs.writeFileSync(path.join(LAB, "results", "latest.json"), doc);
  const histFile = path.join(LAB, "history.jsonl");
  if (!process.env.LAB_NO_HISTORY) fs.appendFileSync(histFile, JSON.stringify({ date: today, at: new Date().toISOString(),
    results: results.map(r => ({ id: r.id, live: r.live?.test, best: r.best?.test, gain: r.gain, p: r.pBetter, propose: r.propose, liveWinners: r.live?.extra?.winners })) }) + "\n");
  const history = (fs.existsSync(histFile) ? fs.readFileSync(histFile, "utf8") : "").trim().split("\n").map(l => JSON.parse(l)).slice(-14);

  const md = [];
  md.push(`# LineLab lab report — ${today}`, "");
  md.push(proposals.length
    ? `**${proposals.length} proposed improvement${proposals.length === 1 ? "" : "s"}.** Nothing has been changed: each needs your approval before it's applied and deployed.`
    : `**No proposals tonight.** No re-tuned setting beat the live models on recent games by enough to be sure it's real.`, "");

  if (proposals.length) {
    md.push("## Proposals", "");
    for (const r of proposals) {
      md.push(`### ${r.title}`,
        `- Change: \`${r.apply}\``,
        `- Recent games it wasn't tuned on (${r.testFrom} on, ${r.nTest} predictions): ${r.metric} ${num(r.live.test)} → **${num(r.best.test)}** (${(r.gain * 100).toFixed(1)}% better; better in ${(r.pBetter * 100).toFixed(0)}% of resamples)`,
        ...(r.live.extra?.winners != null ? [`- Winners right: ${pct(r.live.extra.winners)} → **${pct(r.best.extra.winners)}**`] : []),
        ...(r.live.extra?.marginMiss != null ? [`- Average margin miss: ${r.live.extra.marginMiss.toFixed(2)} → ${r.best.extra.marginMiss.toFixed(2)} pts`] : []),
        "");
    }
  }

  md.push("## Every experiment", "", "| Model | Test from | n | Live | Best candidate | Change | Sure? | Verdict |", "|---|---|---|---|---|---|---|---|");
  for (const r of results) {
    if (r.error) { md.push(`| ${r.title} | | | | | | | failed: ${r.error} |`); continue; }
    md.push(`| ${r.title} | ${r.testFrom} | ${r.nTest} | ${num(r.live.test)}${r.live.extra?.winners != null ? ` (${pct(r.live.extra.winners)})` : ""} | ${num(r.best.test)}${r.best.extra?.winners != null ? ` (${pct(r.best.extra.winners)})` : ""} — ${r.best.label} | ${r.best.cfg ? `${(r.gain * 100).toFixed(1)}%` : "—"} | ${r.best.cfg ? `${(r.pBetter * 100).toFixed(0)}%` : "—"} | ${r.propose ? "**propose**" : "keep live"} |`);
  }
  md.push("", "Lower is better for every metric. Settings are picked on older games only, then scored on the recent window. A proposal needs at least 0.5% improvement and 95% confidence.", "");

  md.push("## Live site record", "", "| Sport | Graded picks | Win rate | Pending | Latest results day | Winners right |", "|---|---|---|---|---|---|");
  for (const s of scorecard) md.push(s.error ? `| ${s.sport} | couldn't load | | | | |` : `| ${s.sport.toUpperCase()} | ${s.wins}–${s.losses} | ${s.winRate == null ? "—" : s.winRate + "%"} | ${s.pending} | ${s.lastDate} | ${s.lastWinners}${s.backtest ? " (backtest)" : ""} |`);
  md.push("");

  if (history.length > 1) {
    const ids = [...new Set(history.flatMap(h => h.results.map(r => r.id)))];
    md.push("## Last nights (live model's test score)", "", `| Night | ${ids.join(" | ")} |`, `|---|${ids.map(() => "---").join("|")}|`);
    for (const h of history) md.push(`| ${h.date} | ${ids.map(id => { const r = h.results.find(x => x.id === id); return r ? `${num(r.live)}${r.propose ? " ★" : ""}` : "—"; }).join(" | ")} |`);
    md.push("", "★ = a proposal that night.", "");
  }
  md.push(`<details><summary>Run log (${seconds}s)</summary>`, "", "```", ...log, "```", "</details>", "");

  const file = path.join(LAB, "reports", `${today}.md`);
  fs.writeFileSync(file, md.join("\n"));
  fs.copyFileSync(file, path.join(LAB, "reports", "latest.md"));
  return file;
}
