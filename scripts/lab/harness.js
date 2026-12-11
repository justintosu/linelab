// Tune-then-test harness shared by every experiment.
//
// An experiment runs its model walk-forward over all history for one set of settings and returns one row per
// prediction: { date, loss } (lower is better), plus any extra numbers for the report. The harness:
//   1. runs the live settings and every candidate,
//   2. picks the candidate with the lowest average loss on the TRAIN window (older dates),
//   3. compares it with the live settings on the TEST window (recent dates it wasn't chosen on),
//   4. proposes it only if it's better by at least `minGain` and a paired bootstrap says the gain is real
//      in at least 95% of resamples.
const mean = a => a.reduce((x, y) => x + y, 0) / (a.length || 1);

export function bootstrap(cur, cand, n = 2000) {
  // P(candidate's mean loss < current's), resampling prediction rows with replacement (paired).
  const d = cur.map((c, i) => c - cand[i]);
  let wins = 0;
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let b = 0; b < n; b++) {
    let s = 0;
    for (let i = 0; i < d.length; i++) s += d[(rnd() * d.length) | 0];
    if (s > 0) wins++;
  }
  return wins / n;
}

export async function runExperiment(exp, { log = () => {} } = {}) {
  const t0 = Date.now();
  const split = exp.testFrom;
  const runs = [];
  for (const cand of [{ label: "live", cfg: exp.current, live: true }, ...exp.candidates.map(cfg => ({ label: exp.describe(cfg), cfg }))]) {
    const rows = await exp.run(cand.cfg);
    const train = rows.filter(r => r.date >= exp.trainFrom && r.date < split), test = rows.filter(r => r.date >= split);
    runs.push({ ...cand, rows, train: mean(train.map(r => r.loss)), test: mean(test.map(r => r.loss)), nTrain: train.length, nTest: test.length });
  }
  const live = runs[0];
  const best = runs.slice().sort((a, b) => a.train - b.train)[0];
  const key = r => `${r.date}|${r.key}`;
  const liveTest = new Map(live.rows.filter(r => r.date >= split).map(r => [key(r), r.loss]));
  const paired = best.rows.filter(r => r.date >= split && liveTest.has(key(r)));
  const pBetter = best.live ? 0 : bootstrap(paired.map(r => liveTest.get(key(r))), paired.map(r => r.loss));
  const gain = (live.test - best.test) / live.test;
  const propose = !best.live && gain >= exp.minGain && pBetter >= 0.95 && live.nTest >= (exp.minTest || 50);
  const res = {
    id: exp.id, title: exp.title, metric: exp.metric, trainFrom: exp.trainFrom, testFrom: split, nTrain: live.nTrain, nTest: live.nTest,
    live: { test: live.test, train: live.train, extra: exp.extra?.(live.rows.filter(r => r.date >= split)) },
    best: { label: best.label, cfg: best.live ? null : best.cfg, test: best.test, train: best.train, extra: exp.extra?.(best.rows.filter(r => r.date >= split)) },
    gain, pBetter, propose, candidates: runs.length - 1, seconds: Math.round((Date.now() - t0) / 1000),
    file: exp.file, apply: propose ? exp.apply(best.cfg) : null, patch: propose ? exp.patch?.(best.cfg) ?? null : null,
    liveCfg: exp.current,
  };
  log(`${exp.id}: live ${live.test.toFixed(4)} vs best ${best.test.toFixed(4)} (${best.label}) on ${live.nTest} test rows; ` +
    `gain ${(gain * 100).toFixed(2)}%, P(better) ${(pBetter * 100).toFixed(0)}% → ${propose ? "PROPOSE" : "keep live"} [${res.seconds}s]`);
  return res;
}
