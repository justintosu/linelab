// ESPN public NBA endpoints (no key required).
const SITE = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba";

async function getJSON(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": "linelab/0.1" } });
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
    } catch (e) {
      if (i === tries - 1) throw e;
    }
    await new Promise(res => setTimeout(res, 400 * (i + 1)));
  }
  throw new Error(`ESPN request failed: ${url}`);
}

export const ymd = d => d.toISOString().slice(0, 10).replace(/-/g, "");
export const isoDate = d => d.toISOString().slice(0, 10);

/** Games on a date (YYYY-MM-DD, US Eastern game date). */
export async function getScoreboard(date) {
  const d = await getJSON(`${SITE}/scoreboard?dates=${date.replace(/-/g, "")}`);
  return (d?.events || []).map(e => {
    const c = e.competitions[0];
    const home = c.competitors.find(t => t.homeAway === "home");
    const away = c.competitors.find(t => t.homeAway === "away");
    return {
      id: e.id,
      date,
      start: e.date,
      name: e.shortName,
      state: e.status.type.state, // pre | in | post
      final: e.status.type.completed,
      detail: e.status.type.shortDetail,
      seasonType: e.season?.type, // 1 pre, 2 regular, 3 post
      home: { id: home.team.id, abbr: home.team.abbreviation, team: home.team.displayName, score: +home.score || 0 },
      away: { id: away.team.id, abbr: away.team.abbreviation, team: away.team.displayName, score: +away.score || 0 },
    };
  });
}

const num = v => (v === undefined || v === "" || v === "--" ? 0 : Number(v));
const made = v => num(String(v || "0-0").split("-")[0]);

/** Player box score rows + injuries for one game. */
export async function getGame(gameId) {
  const d = await getJSON(`${SITE}/summary?event=${gameId}`);
  if (!d) return null;
  const comp = d.header?.competitions?.[0];
  const final = !!comp?.status?.type?.completed;
  const teams = Object.fromEntries((comp?.competitors || []).map(t => [t.team.id, t]));
  const rows = [];
  for (const side of d.boxscore?.players || []) {
    const teamId = side.team.id;
    const oppId = Object.keys(teams).find(id => id !== teamId);
    const isHome = teams[teamId]?.homeAway === "home";
    const st = side.statistics?.[0];
    if (!st) continue;
    const idx = Object.fromEntries(st.names.map((n, i) => [n, i]));
    for (const a of st.athletes || []) {
      const s = a.stats || [];
      const min = num(s[idx.MIN]);
      if (!s.length || a.didNotPlay || !min) continue;
      rows.push({
        gameId: String(gameId),
        date: comp?.date?.slice(0, 10),
        playerId: a.athlete.id,
        player: a.athlete.displayName,
        teamId,
        team: side.team.abbreviation,
        oppId,
        opp: teams[oppId]?.team?.abbreviation,
        home: isHome,
        starter: !!a.starter,
        min,
        pts: num(s[idx.PTS]),
        reb: num(s[idx.REB]),
        ast: num(s[idx.AST]),
        stl: num(s[idx.STL]),
        blk: num(s[idx.BLK]),
        tov: num(s[idx.TO]),
        fg3m: made(s[idx["3PT"]]),
      });
    }
  }
  const injuries = [];
  for (const t of d.injuries || []) {
    for (const i of t.injuries || []) {
      injuries.push({
        teamId: t.team?.id,
        playerId: i.athlete?.id,
        player: i.athlete?.displayName,
        status: i.status, // Out, Day-To-Day, Questionable...
      });
    }
  }
  return { gameId: String(gameId), final, rows, injuries };
}
