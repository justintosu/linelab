// Usage:
//   npm run sync [-- 2026-10-20 2026-12-09]
//   npm run generate [-- 2026-12-10]
//   npm run grade
//   npm run lines -- add 2026-12-10 "Jalen Brunson" pts 26.5
//   npm run lines -- list 2026-12-10
import * as jobs from "../lib/jobs.js";
import { addManualLines, getLines } from "../lib/lines.js";

const [cmd, ...args] = process.argv.slice(2);
const log = m => console.log(m);

if (cmd === "sync") await jobs.sync({ from: args[0], to: args[1], log });
else if (cmd === "generate") {
  const { picks } = await jobs.generate(args[0], { log });
  for (const p of picks) console.log(`${p.tier.padEnd(6)} ${p.player} ${p.statLabel} ${p.side.toUpperCase()} ${p.line}  proj ${p.projection}  ${(p.prob * 100).toFixed(0)}%`);
} else if (cmd === "grade") await jobs.grade({ log });
else if (cmd === "lines" && args[0] === "add") {
  const [, date, player, stat, line] = args;
  console.log(await addManualLines(date, [{ player, stat, line }]));
} else if (cmd === "lines") console.table(await getLines(args[1] || jobs.etDate()));
else console.log("commands: sync | generate | grade | lines add|list");
