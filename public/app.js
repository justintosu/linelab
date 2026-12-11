// LineLab front end. Everything shown comes from /api/*; there is no sample data.
const ICONS = { NBA: "🏀", NFL: "🏈", CS2: "🔫", LOL: "🐉", VALORANT: "🎯", COD: "🎖️" };
const ESPORTS = { cs2: "CS2", lol: "LoL", valorant: "Valorant", cod: "Call of Duty" };
const SPORTS = ["nba", "nfl", ...Object.keys(ESPORTS)];
let SPORT = SPORTS.includes(new URLSearchParams(location.search).get("sport")) ? new URLSearchParams(location.search).get("sport") : "nba";
const isEs = () => Object.hasOwn(ESPORTS, SPORT);
const LG = () => ESPORTS[SPORT] || SPORT.toUpperCase();
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const api = async path => { const r = await fetch(path); if (!r.ok) throw new Error(path); return r.json(); };
const sideShort = s => (s === "over" || s === "O" ? "O" : "U");

// ---------------- latest results card ----------------
function renderResults(items, live) {
  const list = $("resultList");
  list.innerHTML = "";
  let w = 0, l = 0;
  items.forEach((r, i) => {
    const won = r.status ? r.status === "win" : (r.side === "over" ? r.actual > r.line : r.actual < r.line);
    won ? w++ : l++;
    const li = document.createElement("li");
    li.className = won ? "" : "loss";
    li.style.animationDelay = `${i * 80}ms`;
    li.innerHTML = `
      <span class="r-ico" title="${esc(r.lg || "NBA")}">${ICONS[r.lg || "NBA"]}</span>
      <span><div class="r-name">${esc(r.player)}</div><div class="r-prop">${esc(r.statLabel)}${r.kind === "game" ? ` · ${esc(r.game)}` : ""}</div></span>
      <span class="r-line">${r.kind === "game" ? esc((r.final || "").replace(r.game, "").trim()) : `${sideShort(r.side)} ${r.line} → <b>${r.actual}</b>`}</span>
      <span class="r-check" aria-label="${won ? "Win" : "Loss"}">${won ? "✓" : "✕"}</span>`;
    li.addEventListener("click", () => addToSlip(r));
    list.appendChild(li);
  });
  $("last36").textContent = `${w}–${l}`;
}

// ---------------- win-rate chart ----------------
const svg = $("chart");
const W = 600, H = 220, P = { l: 34, r: 8, t: 10, b: 24 };
let pts = [], lineP;
function drawChart(points) {
  pts = points;
  const rates = pts.map(p => p.rate);
  const yMin = Math.min(45, Math.floor(Math.min(...rates) / 5) * 5), yMax = Math.max(65, Math.ceil(Math.max(...rates) / 5) * 5);
  const x = i => P.l + (pts.length > 1 ? i / (pts.length - 1) : 0.5) * (W - P.l - P.r);
  const y = v => P.t + (1 - (v - yMin) / (yMax - yMin)) * (H - P.t - P.b);
  let s = `<defs><linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7c5cff" stop-opacity=".35"/><stop offset="1" stop-color="#7c5cff" stop-opacity="0"/></linearGradient></defs>`;
  s += `<rect x="${P.l}" y="${y(58)}" width="${W - P.l - P.r}" height="${y(54) - y(58)}" fill="rgba(74,222,128,.07)"/>`;
  for (let v = yMin; v <= yMax; v += 5) {
    s += `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" stroke="#262838" stroke-dasharray="3 4"/>`;
    s += `<text x="${P.l - 6}" y="${y(v) + 4}" fill="#6d6e83" font-size="10" text-anchor="end">${v}%</text>`;
  }
  const ticks = [...new Set([0, Math.round((pts.length - 1) / 4), Math.round((pts.length - 1) / 2), Math.round(3 * (pts.length - 1) / 4), pts.length - 1])];
  ticks.forEach(i => { s += `<text x="${x(i)}" y="${H - 6}" fill="#6d6e83" font-size="10" text-anchor="middle">${pts[i].d}</text>`; });
  const path = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.rate).toFixed(1)}`).join(" ");
  s += `<path d="${path} L${x(pts.length - 1)},${H - P.b} L${x(0)},${H - P.b} Z" fill="url(#area)"/>`;
  s += `<path id="lineP" d="${path}" fill="none" stroke="#a98bff" stroke-width="2.2" stroke-linejoin="round"/>`;
  s += `<circle id="dot" r="4.5" fill="#fff" stroke="#7c5cff" stroke-width="2" opacity="0"/>`;
  s += `<rect id="hit" x="${P.l}" y="0" width="${W - P.l - P.r}" height="${H}" fill="transparent"/>`;
  svg.innerHTML = s;
  lineP = $("lineP");
  const tip = $("chartTip"), dot = $("dot");
  $("hit").addEventListener("mousemove", e => {
    const rect = svg.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const i = Math.max(0, Math.min(pts.length - 1, Math.round(((px - P.l) / (W - P.l - P.r)) * (pts.length - 1))));
    const p = pts[i];
    dot.setAttribute("cx", x(i)); dot.setAttribute("cy", y(p.rate)); dot.setAttribute("opacity", 1);
    tip.innerHTML = `<b>${p.d}</b> · ${p.w}–${p.l} · ${p.rate.toFixed(1)}% to date`;
    tip.style.left = `${(x(i) / W) * rect.width}px`;
    tip.style.top = `${(y(p.rate) / H) * rect.height + 30}px`;
    tip.style.opacity = 1;
  });
  $("hit").addEventListener("mouseleave", () => { tip.style.opacity = 0; dot.setAttribute("opacity", 0); });
}
const fmtDay = iso => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function renderRecord(rec) {
  const total = rec.wins + rec.losses;
  drawChart(rec.daily.map(d => ({ d: fmtDay(d.date), w: d.w, l: d.l, rate: d.rate })));
  $("winRate").textContent = rec.winRate.toFixed(1);
  $("winPct").hidden = false;
  $("recordText").innerHTML = `of <b class="text">${total.toLocaleString()}</b> graded ${LG()} picks have won since ${fmtDay(rec.daily[0].date)}. Pick'em break-even is about 54–58%, depending on the entry.`;
  if (rec.marketAgreement) {
    $("marketPct").textContent = `${rec.marketAgreement.pct}%`;
    $("marketText").textContent = `of ${rec.marketAgreement.n.toLocaleString()} picks — the sportsbooks' no-vig odds favoured our side at our line.`;
  }
  const best = Object.entries(rec.byStat).filter(([, v]) => v.w + v.l >= 10).sort((a, b) => b[1].w / (b[1].w + b[1].l) - a[1].w / (a[1].w + a[1].l))[0];
  if (best) {
    $("bestProp").textContent = `${LG()} ${best[0]}`;
    $("bestPropText").innerHTML = `<b class="win">${best[1].w}–${best[1].l}</b> (${Math.round(100 * best[1].w / (best[1].w + best[1].l))}%)`;
  }
  $("recordNote").textContent = `Live record · ${rec.pending} pick${rec.pending === 1 ? "" : "s"} waiting to be graded.`;
}

// ---------------- NBA board ----------------
let boardData = null, picksData = [], gameFilter = null;
const today = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);

const NBA_STATS = $("nbaStat").innerHTML;
// ---------------- esports board ----------------
const RES_HEAD_SPORTS = $("resHead").innerHTML;
const RES_HEAD_ES = `<tr><th>Match</th><th class="num">Predicted</th><th class="num">Final</th><th class="num">Winner</th></tr>`;
const matchTime = iso => { if (!iso) return "time TBD"; const d = new Date(iso); return `${d.toLocaleDateString([], { weekday: "short" })} ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`; };
async function loadEsports() {
  $("esCards").innerHTML = `<p class="muted small">Loading matches…</p>`;
  try {
    const [b, p] = await Promise.all([api(`/api/board?sport=${SPORT}`), api(`/api/picks?sport=${SPORT}`)]);
    if (b.sport !== SPORT) return null;
    picksData = p.picks;
    $("boardTitle").textContent = `${LG()}: next 48 hours`;
    const nPicks = p.picks.length;
    $("nbaSub").textContent = `${b.matches.length} match${b.matches.length === 1 ? "" : "es"} · ${nPicks} pick${nPicks === 1 ? "" : "s"} · Elo team ratings from every map played this year`;
    $("esNote").innerHTML = !b.ready ? "Ratings are still loading for this game (first run). Predictions fill in within a few minutes."
      : b.picksEnabled ? "No sportsbook covers these matches, so picks are the model's alone: favourites it rates 62%+ in tier S, A or B events, where both teams have 8+ rated maps. In testing on Sep–Dec matches, its 60%+ calls won 64–68%."
      : `<b>Predictions only.</b> In testing on Sep–Dec matches the model wasn't reliably better than a coin flip for ${esc(LG())}, so it posts no picks here yet.`;
    $("esCards").innerHTML = b.matches.map(m => {
      const [a, c] = m.teams, pr = m.pred, live = m.status === "running";
      const row = (t, win, i) => `<span>${esc(t.acronym)} <span class="muted small">${esc(t.name)}</span></span>
        <span class="num">${live ? (m.scores[t.id] ?? 0) : pct(win)}<small>${live ? "maps" : `rating ${pr.ratings[i]}`}</small></span>`;
      const pick = picksData.find(x => x.gameId === m.id);
      const picks = pick ? `<span class="gc-pick ${pick.tier}" data-i="${picksData.indexOf(pick)}">${esc(pick.player)}<b>${pct(pick.prob)}</b></span>`
        : `<span class="gc-none">${b.picksEnabled ? `No pick: ${esc(m.skip || "match started")}.` : "Prediction only."}</span>`;
      return `<div class="card game-card">
        <div class="gc-head"><span>${esc(m.league)} <span class="tier-tag">${esc(m.tierLabel)}</span></span><span>${live ? '<b class="live-dot">LIVE</b>' : matchTime(m.begin)}</span></div>
        <div class="gc-model small">${esc(m.name)} · Bo${m.bestOf || "?"}</div>
        <div class="gc-teams">${row(a, pr.winA, 0)}${row(c, pr.winB, 1)}</div>
        <div class="gc-model">Likeliest score <b>${esc(pr.score || "—")}</b> · each map <b>${pct(Math.max(pr.pMap, 1 - pr.pMap))}</b> for ${esc((pr.pMap >= 0.5 ? a : c).acronym)}${pr.sweep != null ? ` · no deciding map <b>${pct(pr.sweep)}</b>` : ""}</div>
        <div class="gc-picks">${picks}</div></div>`;
    }).join("") || `<p class="muted small">No ${esc(LG())} matches in tier S–C events in the next 48 hours.</p>`;
    document.querySelectorAll("#esCards .gc-pick[data-i]").forEach(el => el.addEventListener("click", () => addToSlip(picksData[el.dataset.i])));
    return { picks: nPicks, live: b.matches.some(m => m.status === "running") };
  } catch {
    $("esCards").innerHTML = `<p class="muted small">Couldn't load matches right now. Try refreshing in a minute.</p>`;
    return null;
  }
}

async function loadBoard(date) {
  if (isEs()) return loadEsports();
  $("pickList").innerHTML = `<li class="empty muted small">Loading…</li>`;
  $("projBody").innerHTML = `<tr><td colspan="8" class="muted small">Running projections…</td></tr>`;
  try {
    // NFL with no date: the server picks the next game day.
    const b = await api(`/api/board?sport=${SPORT}${date ? `&date=${date}` : ""}`);
    const p = await api(`/api/picks?sport=${SPORT}&date=${b.date}`);
    if (b.sport !== SPORT) return null; // switched sport while loading
    boardData = b; picksData = p.picks; gameFilter = null;
    $("nbaDate").value = b.date;
    const statSel = $("nbaStat"), keep = statSel.value;
    statSel.innerHTML = SPORT === "nba" ? NBA_STATS : b.stats.map(s => `<option value="${s.key}">${esc(s.label)}</option>`).join("");
    statSel.value = [...statSel.options].some(o => o.value === keep) ? keep : statSel.options[0].value;
    $("minHead").textContent = SPORT === "nba" ? "Min" : "GP";
    const wk = b.games.find(g => g.week)?.week;
    $("boardTitle").textContent = SPORT === "nba" ? (b.date === today() ? "Tonight's NBA board" : `NBA board · ${fmtDay(b.date)}`) : `NFL board · ${wk ? `Week ${wk}, ` : ""}${fmtDay(b.date)}`;
    renderGames(); renderGameCards(); renderPicks(); renderTable();
    const nGame = p.picks.filter(x => x.kind === "game").length;
    $("nbaSub").textContent = `${b.games.length} game${b.games.length === 1 ? "" : "s"} · ${b.players.length} ${SPORT === "nba" ? "rotation players" : "key players"} · ${nGame} game pick${nGame === 1 ? "" : "s"} · ${p.picks.length - nGame} player pick${p.picks.length - nGame === 1 ? "" : "s"}`;
    return { picks: p.picks.length, live: b.games.some(g => g.state === "in") };
  } catch {
    $("pickList").innerHTML = `<li class="empty muted small">Couldn't load projections right now. Try refreshing in a minute.</li>`;
    $("projBody").innerHTML = `<tr><td colspan="8" class="muted small">No data.</td></tr>`;
    $("gameCards").innerHTML = "";
    return null;
  }
}

function renderGames() {
  $("gamesStrip").innerHTML = boardData.games.map(g => {
    const st = g.state === "pre" ? new Date(g.start).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      : `${g.away.abbr} ${g.away.score} – ${g.home.score} ${g.home.abbr} · ${g.detail}`;
    return `<button class="game-pill ${gameFilter === g.id ? "active" : ""}" data-id="${g.id}">${esc(g.name)}<span class="st ${g.state}">${esc(st)}</span></button>`;
  }).join("") || `<span class="muted small">No ${LG()} games on this date.${SPORT === "nfl" ? " NFL games are mostly on Thursday, Sunday and Monday." : ""}</span>`;
  document.querySelectorAll(".game-pill").forEach(b => b.addEventListener("click", () => {
    gameFilter = gameFilter === b.dataset.id ? null : b.dataset.id;
    renderGames(); renderTable();
  }));
}

const pct = x => `${Math.round(x * 100)}%`;
const signed = x => (x > 0 ? "+" : "") + x;
function renderGameCards() {
  const games = boardData.games;
  if (!games.length) { $("gameCards").innerHTML = `<p class="muted small">No ${LG()} games on this date.</p>`; return; }
  $("gameCards").innerHTML = games.map(g => {
    const m = g.model, l = g.line;
    const time = g.state === "pre" ? new Date(g.start).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : esc(g.detail);
    const score = (team, proj, actual) => `<span>${esc(team.abbr)} <span class="muted small">${esc(team.team || "")}</span></span>
      <span class="num">${g.state === "pre" ? (proj ?? "—") : actual}${proj != null ? `<small>${g.state === "pre" ? "proj" : `proj ${proj}`}</small>` : ""}</span>`;
    const fav = m ? (m.margin >= 0 ? g.home.abbr : g.away.abbr) : "";
    const model = m ? `Model: <b>${esc(fav)} by ${Math.abs(m.margin)}</b> · total <b>${m.total}</b> · ${esc(g.home.abbr)} wins <b>${pct(m.homeWin)}</b>` : "";
    const market = l ? `DraftKings: ${l.spread ? `<b>${esc(g.home.abbr)} ${signed(l.spread.point)}</b>` : ""}${l.total ? ` · total <b>${l.total.point}</b>` : ""}${l.ml ? ` · ${esc(g.home.abbr)} wins <b>${pct(l.ml.prob)}</b>` : ""}` : "No sportsbook lines yet";
    const posted = picksData.filter(p => p.kind === "game" && p.gameId === g.id);
    const picks = posted.length ? posted.map(p => {
      const i = picksData.indexOf(p);
      const res = p.status === "win" || p.status === "loss" ? `<span class="res-${p.status}">${p.status === "win" ? "✓" : "✕"}</span>` : p.status === "push" ? " push" : "";
      return `<span class="gc-pick ${p.tier}" data-i="${i}" title="Model ${pct(p.modelProb)} · market ${pct(p.marketProb)}">${esc(p.player)}<b>${pct(p.prob)}</b>${res}</span>`;
    }).join("") : `<span class="gc-none">${l ? "No pick: the model and the market don't disagree enough." : `Picks are posted once lines are out (around ${SPORT === "nfl" ? "6am ET on game days" : "1pm ET"}).`}</span>`;
    return `<div class="card game-card">
      <div class="gc-head"><span>${esc(g.name)}</span><span>${time}</span></div>
      <div class="gc-teams">${score(g.away, m?.awayScore, g.away.score)}${score(g.home, m?.homeScore, g.home.score)}</div>
      <div class="gc-model">${model}<br>${market}</div>
      <div class="gc-picks">${picks}</div></div>`;
  }).join("");
  document.querySelectorAll(".gc-pick[data-i]").forEach(el => el.addEventListener("click", () => addToSlip(picksData[el.dataset.i])));
}

function renderPicks() {
  const playerPicks = picksData.filter(p => p.kind !== "game");
  if (!playerPicks.length) {
    $("pickList").innerHTML = `<li class="empty muted small">No picks for this date yet. Picks are posted ${SPORT === "nfl" ? "around 6am ET on game days" : "around 1pm ET"} once sportsbook lines are out, and only when the model and the market agree.</li>`;
    return;
  }
  $("pickList").innerHTML = playerPicks.map(p => {
    const i = picksData.indexOf(p);
    if (p.status === "pulled") return `<li class="pulled" title="${esc(p.pulledReason || "")}">
      <span class="pl-name">${esc(p.player)} <span class="muted small">${esc(p.team)}</span></span>
      <span class="pl-prob">—</span>
      <span class="pl-sub"><s>${p.side.toUpperCase()} ${p.line} ${esc(p.statLabel)}</s></span>
      <span class="pl-sub pulled-note">Pulled: ${esc(p.pulledReason || "ruled out")}</span></li>`;
    const res = p.status === "win" || p.status === "loss" ? `<span class="res-${p.status}">${p.status === "win" ? "✓" : "✕"} ${p.actual}</span>` : p.status === "pending" ? "" : esc(p.status);
    return `<li class="${p.tier}" data-i="${i}">
      <span class="pl-name">${esc(p.player)} <span class="muted small">${esc(p.team)}</span></span>
      <span class="pl-prob">${Math.round(p.prob * 100)}%</span>
      <span class="pl-sub"><span class="tag-${p.side}">${p.side.toUpperCase()}</span> ${p.line} ${esc(p.statLabel)} · proj ${p.projection}</span>
      <span class="pl-sub">${p.tier === "strong" ? "Strong" : ""} ${res}</span></li>`;
  }).join("");
  document.querySelectorAll(".pick-list li[data-i]").forEach(li => li.addEventListener("click", () => addToSlip(picksData[li.dataset.i])));
}

// Actual stat next to the projection once the game has started. Green/red when there was a pick and it hit/missed;
// otherwise an arrow says whether he beat the projection.
function actualCell(p, s) {
  if (!p.actual) return `<td class="num muted">—</td>`;
  if (p.actual.dnp) return `<td class="num muted">DNP</td>`;
  const v = s.actual ?? 0, live = p.actual.live ? `<small class="muted"> live</small>` : "";
  let cls = "";
  if (!p.actual.live && s.line != null && s.side && s.tier !== "pass" && v !== s.line) cls = (s.side === "over") === (v > s.line) ? "act-hit" : "act-miss";
  const arrow = p.actual.live ? "" : v > s.projection ? `<small class="act-up">▲</small>` : v < s.projection ? `<small class="act-down">▼</small>` : "";
  return `<td class="num ${cls}"><b>${v}</b>${arrow}${live}</td>`;
}

function renderTable() {
  if (!boardData) return;
  const stat = $("nbaStat").value, q = $("nbaSearch").value.trim().toLowerCase();
  const rows = boardData.players
    .filter(p => !gameFilter || p.gameId === gameFilter)
    .filter(p => !q || p.player.toLowerCase().includes(q) || p.team.toLowerCase().includes(q) || p.opp.toLowerCase().includes(q))
    .filter(p => p.props[stat])
    .sort((a, b) => b.props[stat].projection - a.props[stat].projection);
  const pick = s => s.line == null ? `<span class="muted">—</span>`
    : s.tier === "pass" ? `<span class="muted">pass</span>` : `<span class="tag-${s.side}">${s.side === "over" ? "O" : "U"}</span> ${Math.round(s.prob * 100)}%`;
  const l5 = p => p.last5.map(g => g[stat] ?? "").filter(v => v !== "").join(" · ");
  $("projBody").innerHTML = rows.map(p => {
    const s = p.props[stat];
    return `<tr><td class="pname">${esc(p.player)} <span class="muted small">${esc(p.team)}</span></td>
      <td class="muted">${p.home ? "vs" : "@"} ${esc(p.opp)}</td><td class="num">${p.minutes ?? p.games ?? "—"}</td>
      <td class="num" title="${s.modelProjection != null && s.modelProjection !== s.projection ? `Box-score model ${s.modelProjection}, blended with the sportsbook line` : "Box-score model"}"><b>${s.projection}</b></td>${actualCell(p, s)}<td class="num">${s.line ?? "—"}</td><td class="num">${pick(s)}</td>
      <td class="num l5">${l5(p) || "—"}</td></tr>`;
  }).join("") || `<tr><td colspan="8" class="muted small">No players match.</td></tr>`;
}

$("nbaStat").addEventListener("change", renderTable);
$("nbaSearch").addEventListener("input", renderTable);
$("nbaDate").value = today();
$("nbaDate").addEventListener("change", e => loadBoard(e.target.value));

// ---------------- results: predicted vs final ----------------
const etToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const etYesterday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(Date.now() - 864e5));
const mark = v => (v == null ? `<td class="num muted">—</td>` : `<td class="num ${v ? "ok" : "bad"}">${v ? "✓" : "✕"}</td>`);
async function loadResults(date, auto = false) {
  let r;
  $("resHead").innerHTML = isEs() ? RES_HEAD_ES : RES_HEAD_SPORTS;
  if (isEs()) return loadEsResults(date, auto);
  const nflAuto = auto && SPORT === "nfl"; // NFL: let the server pick the latest game day with predictions
  try { r = await api(`/api/results?sport=${SPORT}${nflAuto ? "" : `&date=${date}`}`); if (nflAuto) $("resDate").value = r.date; } catch { $("resGames").innerHTML = `<tr><td colspan="8" class="muted small">Couldn't load results.</td></tr>`; return; }
  // On first load, show today only once something has finished; otherwise yesterday.
  if (auto && !nflAuto && !r.games.some(g => g.status === "final") && !r.picks.some(p => p.status !== "pending")) {
    const y = etYesterday(); $("resDate").value = y; return loadResults(y);
  }
  $("resGames").innerHTML = r.games.map(g => {
    const pr = `${esc(g.away.abbr)} ${g.pred.awayScore} – ${g.pred.homeScore} ${esc(g.home.abbr)}<br><small>${esc(g.pred.homeWin >= 0.5 ? g.home.abbr : g.away.abbr)} ${pct(Math.max(g.pred.homeWin, 1 - g.pred.homeWin))} to win</small>`;
    if (g.status !== "final") return `<tr><td>${esc(g.game)}</td><td class="num">${pr}</td><td class="num muted" colspan="6">Not final yet</td></tr>`;
    const f = g.final;
    return `<tr><td>${esc(g.game)}${g.line?.spread != null ? `<br><small>DK ${esc(g.home.abbr)} ${signed(g.line.spread)} · ${g.line.total ?? "—"}</small>` : ""}</td>
      <td class="num">${pr}</td><td class="num"><b>${esc(g.away.abbr)} ${f.away} – ${f.home} ${esc(g.home.abbr)}</b><br><small>total ${f.total}</small></td>
      ${mark(g.winnerRight)}<td class="num">${Math.abs(g.marginMiss)}</td><td class="num">${Math.abs(g.totalMiss)}</td>${mark(g.coverRight)}${mark(g.totalRight)}</tr>`;
  }).join("") || `<tr><td colspan="8" class="muted small">No saved predictions for this date. Predictions are saved before each game starts.</td></tr>`;
  $("resPicks").innerHTML = r.picks.map(p => {
    const label = p.kind === "game" ? `${esc(p.player)} <small class="muted">${esc(p.game)}</small>` : `${esc(p.player)} <small class="muted">${p.side === "over" ? "Over" : "Under"} ${p.line}</small>`;
    const res = p.status === "pending" ? `<td class="num muted">pending</td>` : p.status === "win" ? `<td class="num ok">✓ win</td>` : p.status === "loss" ? `<td class="num bad">✕ loss</td>` : `<td class="num muted">${esc(p.status)}</td>`;
    const actual = p.kind === "game" ? (p.final ? esc(p.final.replace(p.game, "").trim()) : "—") : (p.actual ?? "—");
    return `<tr><td>${label}</td><td>${esc(p.statLabel)}</td><td class="num">${pct(p.prob)}</td><td class="num">${p.projection ?? "—"}</td><td class="num">${actual}</td>${res}</tr>`;
  }).join("") || `<tr><td colspan="6" class="muted small">No picks for this date.</td></tr>`;
  const fin = r.games.filter(g => g.status === "final"), done = r.picks.filter(p => p.status === "win" || p.status === "loss");
  const w = done.filter(p => p.status === "win").length;
  const avg = f => (fin.reduce((s, g) => s + Math.abs(f(g)), 0) / fin.length).toFixed(1);
  $("resSummary").innerHTML = [
    fin.length ? `<span class="pill-stat"><b>${fin.filter(g => g.winnerRight).length}/${fin.length}</b> winners right</span>` : "",
    fin.length ? `<span class="pill-stat"><b>${avg(g => g.marginMiss)}</b> pts avg margin miss</span>` : "",
    fin.length ? `<span class="pill-stat"><b>${avg(g => g.totalMiss)}</b> pts avg total miss</span>` : "",
    done.length ? `<span class="pill-stat"><b>${w}–${done.length - w}</b> picks</span>` : "",
  ].join("");
}
async function loadEsResults(date, auto) {
  let r;
  try { r = await api(`/api/results?sport=${SPORT}${auto ? "" : `&date=${date}`}`); if (auto) $("resDate").value = r.date; } catch { $("resGames").innerHTML = `<tr><td colspan="4" class="muted small">Couldn't load results.</td></tr>`; return; }
  if (r.sport !== SPORT) return;
  $("resGames").innerHTML = r.games.map(g => {
    const [a, b] = g.teams, favA = g.pred.winA >= 0.5;
    const pr = `${esc((favA ? a : b).acronym)} ${pct(Math.max(g.pred.winA, g.pred.winB))}<br><small>likeliest ${esc(g.pred.score || "—")}</small>`;
    if (g.status === "void") return `<tr><td>${esc(g.name)}</td><td class="num">${pr}</td><td class="num muted" colspan="2">Cancelled / forfeit</td></tr>`;
    if (g.status !== "final") return `<tr><td>${esc(g.name)}<br><small class="muted">${esc(g.league)} · ${matchTime(g.start)}</small></td><td class="num">${pr}</td><td class="num muted" colspan="2">Not final yet</td></tr>`;
    const bt = g.backtest ? ` <span class="bt-tag" title="Predicted from the ratings as they stood before this match, after the fact. Not a live pick.">backtest</span>` : "";
    const wp = g.wouldPick ? `<br><small class="muted">would have picked ${esc(g.wouldPick.team)} ${pct(g.wouldPick.prob)} ${g.wouldPick.win ? "✓" : "✕"}</small>` : "";
    return `<tr><td>${esc(g.name)}${bt}<br><small class="muted">${esc(g.league)} · ${esc((g.tier || "").toUpperCase())}</small></td><td class="num">${pr}${wp}</td><td class="num"><b>${esc(a.acronym)} ${g.final.scores[0]} – ${g.final.scores[1]} ${esc(b.acronym)}</b></td>${mark(g.winnerRight)}</tr>`;
  }).join("") || `<tr><td colspan="4" class="muted small">${r.backtestDone || r.date >= "2026-12-11" ? "No matches with predictions on this date." : `Past days are still being filled in (backtest reached ${esc(r.backtestThrough || "—")}). Check back in a few minutes.`}</td></tr>`;
  $("resPicks").innerHTML = r.picks.map(p => {
    const res = p.status === "pending" ? `<td class="num muted">pending</td>` : p.status === "win" ? `<td class="num ok">✓ win</td>` : p.status === "loss" ? `<td class="num bad">✕ loss</td>` : `<td class="num muted">${esc(p.status)}</td>`;
    return `<tr><td>${esc(p.player)} <small class="muted">${esc(p.game)}</small></td><td>${esc(p.statLabel)}</td><td class="num">${pct(p.prob)}</td><td class="num">${esc(p.projection ?? "—")}</td><td class="num">${esc(p.final || "—")}</td>${res}</tr>`;
  }).join("") || `<tr><td colspan="6" class="muted small">No picks for this date.</td></tr>`;
  const fin = r.games.filter(g => g.status === "final"), done = r.picks.filter(p => p.status === "win" || p.status === "loss"), w = done.filter(p => p.status === "win").length;
  const wp = fin.filter(g => g.wouldPick), wpw = wp.filter(g => g.wouldPick.win).length;
  $("resSummary").innerHTML = [
    fin.length ? `<span class="pill-stat"><b>${fin.filter(g => g.winnerRight).length}/${fin.length}</b> winners right</span>` : "",
    wp.length ? `<span class="pill-stat"><b>${wpw}–${wp.length - wpw}</b> backtest picks</span>` : "",
    fin.some(g => g.backtest) ? `<span class="pill-stat muted">Backtest rows: predicted from pre-match ratings after the fact; not in the record</span>` : "",
    done.length ? `<span class="pill-stat"><b>${w}–${done.length - w}</b> picks</span>` : "",
  ].join("");
}
$("resDate").addEventListener("change", e => loadResults(e.target.value));

// ---------------- boot ----------------
// The chart, results and record keep their "nothing graded yet" text until real graded picks exist.
document.querySelector(".chart-wrap").hidden = true;
// Record section: remember the empty-state text so switching to a sport with no graded picks resets it.
const RECORD_IDS = ["winRate", "recordText", "marketPct", "marketText", "bestProp", "bestPropText", "recordNote", "resultList", "last36"];
const RECORD_EMPTY = Object.fromEntries(RECORD_IDS.filter(id => $(id)).map(id => [id, $(id).innerHTML]));
async function loadRecord() {
  const rec = await api(`/api/record?sport=${SPORT}`).catch(() => null);
  if (!rec || rec.sport !== SPORT) return;
  for (const [id, html] of Object.entries(RECORD_EMPTY)) $(id).innerHTML = html;
  $("winPct").hidden = true;
  document.querySelector(".chart-wrap").hidden = !(rec.wins + rec.losses > 0);
  if (rec.wins + rec.losses > 0) {
    renderResults(rec.latest.slice(0, 7).map(p => ({ ...p, lg: LG() })), true);
    renderRecord(rec);
  }
}
function setSport(s) {
  SPORT = s;
  document.querySelectorAll(".sport-tab").forEach(b => { const on = b.dataset.sport === s; b.classList.toggle("active", on); b.setAttribute("aria-selected", on); });
  const u = new URL(location.href); if (s === "nba") u.searchParams.delete("sport"); else u.searchParams.set("sport", s); history.replaceState(null, "", u);
  $("esBoard").hidden = !isEs();
  document.querySelector(".sports-only").hidden = isEs();
  ["nbaDate", "nbaSearch", "nbaStat"].forEach(id => ($(id).hidden = isEs()));
  loadBoard(s === "nba" ? today() : null);
  $("resDate").value = etToday(); loadResults(etToday(), true);
  loadRecord();
}
document.querySelectorAll(".sport-tab").forEach(b => b.addEventListener("click", () => b.dataset.sport !== SPORT && setSport(b.dataset.sport)));
setSport(SPORT);

// ---------------- animations ----------------
function countUp(el, target, dec = 1, dur = 1200) {
  const t0 = performance.now();
  const step = t => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = (target * e).toFixed(dec);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function animateRecord() {
  if (!lineP) return;
  const len = lineP.getTotalLength();
  lineP.style.strokeDasharray = len; lineP.style.strokeDashoffset = len;
  lineP.getBoundingClientRect();
  lineP.style.transition = "stroke-dashoffset 1.6s ease";
  lineP.style.strokeDashoffset = 0;
  const rate = parseFloat($("winRate").textContent);
  if (!isNaN(rate)) countUp($("winRate"), rate);
}
const io = new IntersectionObserver(entries => {
  entries.forEach(en => {
    if (!en.isIntersecting) return;
    en.target.classList.add("in");
    if (en.target.id === "record") animateRecord();
    io.unobserve(en.target);
  });
}, { threshold: 0.1 });
document.querySelectorAll(".reveal").forEach(el => io.observe(el));
setTimeout(() => document.querySelectorAll(".reveal:not(.in)").forEach(el => {
  if (el.getBoundingClientRect().top < innerHeight) el.classList.add("in");
}), 1500);

// ---------------- pick slip ----------------
const slip = [];
function toggleSlip() { $("slip").classList.toggle("open"); }
function addToSlip(r) {
  if (slip.includes(r)) return;
  slip.push(r);
  $("slipCount").textContent = slip.length;
  $("slipList").innerHTML = slip
    .map(p => p.kind === "game"
      ? `<li><span>${esc(p.game)} · ${esc(p.statLabel)}</span><b>${esc(p.player)}</b></li>`
      : `<li><span>${esc(p.player)} · ${esc(p.statLabel)}</span><b>${p.side === "over" ? "Over" : "Under"} ${p.line}</b></li>`)
    .join("");
  $("slip").classList.add("open");
}

document.addEventListener("keydown", e => {
  if (e.key === "/" && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); $("nbaSearch").focus(); }
});
