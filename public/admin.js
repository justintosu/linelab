const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const etToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());

async function call(path, opts = {}) {
  const r = await fetch(path, { credentials: "same-origin", headers: { "Content-Type": "application/json" }, ...opts });
  const body = await r.json().catch(() => ({}));
  if (r.status === 401 && !path.includes("/login")) { show("login"); throw new Error("Logged out"); }
  if (!r.ok) throw new Error(body.error || `Request failed (${r.status})`);
  return body;
}

function show(view) {
  $("loginView").hidden = view !== "login";
  $("dashView").hidden = view !== "dash";
  $("logoutBtn").hidden = view !== "dash";
  if (view === "login") setTimeout(() => $("pw").focus(), 0);
}

// ---------- login ----------
$("loginForm").addEventListener("submit", async e => {
  e.preventDefault();
  $("loginErr").textContent = "";
  try {
    await call("/api/admin/login", { method: "POST", body: JSON.stringify({ password: $("pw").value }) });
    $("pw").value = "";
    show("dash");
    refresh();
  } catch (err) { $("loginErr").textContent = err.message; }
});
$("logoutBtn").addEventListener("click", async () => { await call("/api/admin/logout", { method: "POST" }); show("login"); });

// ---------- data ----------
const date = () => $("date").value;
async function refresh() {
  const [l, p] = await Promise.all([call(`/api/admin/lines?date=${date()}`), call(`/api/picks?date=${date()}`)]);
  $("linesCount").textContent = `· ${l.lines.length}`;
  $("linesBody").innerHTML = l.lines.map(x => `<tr><td>${esc(x.player)}</td><td>${esc(l.stats[x.stat] || x.stat)}</td><td class="num">${x.line}</td>
    <td class="muted small">${esc(x.lineBook || x.source)}</td><td><button class="x" data-del-line="${esc(x.id)}" title="Remove line">✕</button></td></tr>`).join("")
    || `<tr><td colspan="5" class="muted small">No lines for this date yet.</td></tr>`;
  $("picksCount").textContent = `· ${p.picks.length}`;
  $("picksBody").innerHTML = p.picks.map(x => `<tr><td>${esc(x.player)}</td><td>${x.kind === "game" ? `${esc(x.statLabel)} · ${esc(x.game)}` : `<span class="tag-${x.side}">${x.side === "over" ? "O" : "U"}</span> ${x.line} ${esc(x.statLabel)}`}</td>
    <td class="num">${x.projection}</td><td class="num">${x.modelProb != null ? Math.round(x.modelProb * 100) + "%" : "—"}</td>
    <td class="num">${x.marketProb != null ? Math.round(x.marketProb * 100) + "%" : "—"}</td><td class="num"><b>${Math.round(x.prob * 100)}%</b></td>
    <td class="small ${x.status === "win" ? "win" : x.status === "loss" ? "err" : "muted"}">${esc(x.status)}${x.actual != null ? ` (${x.actual})` : ""}</td>
    <td>${x.status === "pending" ? `<button class="x" data-del-pick="${esc(x.id)}" title="Remove pick">✕</button>` : ""}</td></tr>`).join("")
    || `<tr><td colspan="8" class="muted small">No picks yet. Pull fresh lines, or add lines and Re-score.</td></tr>`;
}

document.addEventListener("click", async e => {
  const line = e.target.closest("[data-del-line]"), pick = e.target.closest("[data-del-pick]");
  if (line) { await call(`/api/admin/lines?id=${encodeURIComponent(line.dataset.delLine)}`, { method: "DELETE" }); refresh(); }
  if (pick && confirm("Remove this pick? It hasn't been graded yet.")) {
    await call(`/api/admin/picks?id=${encodeURIComponent(pick.dataset.delPick)}`, { method: "DELETE" }); refresh();
  }
});

$("addBtn").addEventListener("click", async () => {
  $("addErr").textContent = "";
  $("addBtn").disabled = true;
  try {
    const r = await call("/api/admin/lines", { method: "POST", body: JSON.stringify({ date: date(), text: $("linesText").value }) });
    $("addErr").innerHTML = r.errors.length ? r.errors.map(esc).join("<br>") : `<span class="ok">Added ${r.saved} line${r.saved === 1 ? "" : "s"}.</span>`;
    if (!r.errors.length) $("linesText").value = "";
    refresh();
  } catch (err) { $("addErr").textContent = err.message; }
  $("addBtn").disabled = false;
});

document.querySelectorAll("[data-job]").forEach(b => b.addEventListener("click", async () => {
  const job = b.dataset.job;
  document.querySelectorAll("[data-job]").forEach(x => (x.disabled = true));
  $("log").textContent = `Running ${job}…`;
  try {
    const r = await call("/api/admin/run", { method: "POST", body: JSON.stringify({ job, date: date() }) });
    $("log").textContent = r.log.join("\n") || "Done.";
    refresh();
  } catch (err) { $("log").textContent = `Error: ${err.message}`; }
  document.querySelectorAll("[data-job]").forEach(x => (x.disabled = false));
}));

$("date").value = etToday();
$("date").addEventListener("change", refresh);

// ---------- boot ----------
(async () => {
  const me = await call("/api/admin/me").catch(() => ({ admin: false, configured: true }));
  if (!me.configured) {
    show("login");
    $("loginErr").textContent = "Admin login isn't set up yet: add ADMIN_PASSWORD to the .env file and restart.";
    return;
  }
  if (me.admin) { show("dash"); refresh(); } else show("login");
})();
