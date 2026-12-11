// PandaScore API (fixtures and results). Needs PANDASCORE_TOKEN. The free plan has schedules and map winners,
// not player stats, so esports here are team-level: match winner and number of maps.
const BASE = "https://api.pandascore.co";

async function get(path, deadline = Infinity) {
  const token = process.env.PANDASCORE_TOKEN;
  if (!token) throw new Error("PANDASCORE_TOKEN is not set");
  for (let i = 0; i < 4; i++) {
    const r = await fetch(BASE + path, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
    if (r.ok) return { data: await r.json(), total: Number(r.headers.get("x-total") || 0) };
    if (r.status === 429) {
      // Short-burst limit: wait as told (if it's brief), then retry. Hourly limit: give up.
      const wait = Number(r.headers.get("retry-after") || 0);
      if (Number(r.headers.get("x-rate-limit-remaining") || 0) <= 0 || !wait || wait > 30) throw new Error("PandaScore rate limit reached (1,000 requests an hour)");
      if (Date.now() + wait * 1000 > deadline) throw Object.assign(new Error("out of time"), { outOfTime: true });
      await new Promise(res => setTimeout(res, wait * 1000 + 200));
      continue;
    }
    if (r.status === 401 || r.status === 403) throw new Error(`PandaScore refused the request (${r.status}) — check PANDASCORE_TOKEN`);
    await new Promise(res => setTimeout(res, 500 * (i + 1)));
  }
  throw new Error(`PandaScore request failed: ${path}`);
}

/** Keep only what the model and the site need. */
export function slim(m, game) {
  const opp = (m.opponents || []).map(o => o.opponent).filter(Boolean);
  return {
    id: String(m.id), game, name: m.name, begin: m.begin_at || m.scheduled_at, end: m.end_at, status: m.status,
    bestOf: m.number_of_games, type: m.match_type, forfeit: !!m.forfeit, draw: !!m.draw,
    teams: opp.map(t => ({ id: String(t.id), name: t.name, acronym: t.acronym || t.name, image: t.image_url || null })),
    winnerId: m.winner_id != null ? String(m.winner_id) : null,
    scores: Object.fromEntries((m.results || []).map(r => [String(r.team_id), r.score])),
    maps: (m.games || []).filter(g => g.status === "finished" && !g.forfeit && g.winner?.id != null).sort((a, b) => a.position - b.position).map(g => String(g.winner.id)),
    league: m.league?.name || "", serie: m.serie?.full_name || "", tournament: m.tournament?.name || "", tier: m.tournament?.tier || null,
    stream: (m.streams_list || []).find(s => s.main)?.raw_url || null,
  };
}

/** Finished matches that began in [from, to), oldest first. Stops at the deadline; returns where it got to. */
export async function finished(psGame, game, from, to, { deadline = Infinity } = {}) {
  const out = [];
  let last = from;
  for (let page = 1; page <= 200; page++) {
    if (Date.now() > deadline) return { matches: out, done: false, last };
    let data;
    try { ({ data } = await get(`/${psGame}/matches/past?filter[status]=finished&range[begin_at]=${from},${to}&sort=begin_at&per_page=100&page=${page}`, deadline)); }
    catch (e) { if (e.outOfTime) return { matches: out, done: false, last }; throw e; }
    out.push(...data.map(m => slim(m, game)));
    if (data.length) last = data.at(-1).begin_at || last;
    if (data.length < 100) return { matches: out, done: true, last };
  }
  return { matches: out, done: false, last };
}

/** Upcoming and live matches starting within the next `hours`. */
export async function upcoming(psGame, game, hours = 48) {
  const now = new Date(), until = new Date(Date.now() + hours * 3600e3);
  const [{ data: run }, { data: up }] = await Promise.all([
    get(`/${psGame}/matches/running?per_page=50`),
    get(`/${psGame}/matches/upcoming?range[begin_at]=${now.toISOString()},${until.toISOString()}&sort=begin_at&per_page=100`),
  ]);
  return [...run, ...up].map(m => slim(m, game)).filter(m => m.teams.length === 2);
}

/** Specific matches by id (for grading). */
export async function byIds(psGame, game, ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const { data } = await get(`/${psGame}/matches?filter[id]=${ids.slice(i, i + 50).join(",")}&per_page=50`);
    out.push(...data.map(m => slim(m, game)));
  }
  return out;
}
