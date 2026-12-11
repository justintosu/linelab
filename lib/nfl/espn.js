// ESPN public NFL endpoints (no key required).
const SITE = "https://site.api.espn.com/apis/site/v2/sports/football/nfl";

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

const etOf = iso => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(iso));

/** Games on a date (YYYY-MM-DD, US Eastern). */
export async function getScoreboard(date) {
  const d = await getJSON(`${SITE}/scoreboard?dates=${date.replace(/-/g, "")}`);
  return (d?.events || []).map(e => {
    const c = e.competitions[0];
    const home = c.competitors.find(t => t.homeAway === "home");
    const away = c.competitors.find(t => t.homeAway === "away");
    return {
      id: e.id,
      date: etOf(e.date),
      start: e.date,
      name: e.shortName,
      week: e.week?.number ?? d.week?.number ?? null,
      state: e.status.type.state, // pre | in | post
      final: e.status.type.completed,
      detail: e.status.type.shortDetail,
      seasonType: e.season?.type, // 1 pre, 2 regular, 3 post
      home: { id: home.team.id, abbr: home.team.abbreviation, team: home.team.displayName, score: +home.score || 0 },
      away: { id: away.team.id, abbr: away.team.abbreviation, team: away.team.displayName, score: +away.score || 0 },
    };
  }).filter(g => g.date === date);
}

const num = v => (v === undefined || v === "" || v === "--" ? 0 : Number(v));

/** Player stat lines (passing, rushing, receiving) + final score + injuries for one game. */
export async function getGame(gameId) {
  const d = await getJSON(`${SITE}/summary?event=${gameId}`);
  if (!d) return null;
  const comp = d.header?.competitions?.[0];
  const final = !!comp?.status?.type?.completed;
  const teams = Object.fromEntries((comp?.competitors || []).map(t => [t.team.id, t]));
  const score = Object.fromEntries((comp?.competitors || []).map(t => [t.team.id, +t.score || 0]));
  const byPlayer = new Map();
  for (const side of d.boxscore?.players || []) {
    const teamId = side.team.id;
    const oppId = Object.keys(teams).find(id => id !== teamId);
    for (const cat of side.statistics || []) {
      const idx = Object.fromEntries((cat.keys || []).map((k, i) => [k, i]));
      for (const a of cat.athletes || []) {
        const s = a.stats || [];
        const id = a.athlete.id;
        if (!byPlayer.has(id)) byPlayer.set(id, {
          gameId: String(gameId), playerId: id, player: a.athlete.displayName, teamId, team: side.team.abbreviation,
          oppId, opp: teams[oppId]?.team?.abbreviation, home: teams[teamId]?.homeAway === "home",
          passAtt: 0, passCmp: 0, passYds: 0, passTd: 0, int: 0, rushAtt: 0, rushYds: 0, rushTd: 0, rec: 0, recYds: 0, recTd: 0, tgt: 0,
        });
        const r = byPlayer.get(id);
        if (cat.name === "passing") {
          const [c, att] = String(s[idx["completions/passingAttempts"]] || "0/0").split("/").map(num);
          Object.assign(r, { passCmp: c, passAtt: att, passYds: num(s[idx.passingYards]), passTd: num(s[idx.passingTouchdowns]), int: num(s[idx.interceptions]) });
        } else if (cat.name === "rushing") {
          Object.assign(r, { rushAtt: num(s[idx.rushingAttempts]), rushYds: num(s[idx.rushingYards]), rushTd: num(s[idx.rushingTouchdowns]) });
        } else if (cat.name === "receiving") {
          Object.assign(r, { rec: num(s[idx.receptions]), recYds: num(s[idx.receivingYards]), recTd: num(s[idx.receivingTouchdowns]), tgt: num(s[idx.receivingTargets]) });
        }
      }
    }
  }
  // Only skill-position lines: someone who threw, ran or was targeted.
  const rows = [...byPlayer.values()].filter(r => r.passAtt || r.rushAtt || r.tgt || r.rec);
  const injuries = [];
  for (const t of d.injuries || []) for (const i of t.injuries || []) {
    injuries.push({ teamId: t.team?.id, playerId: i.athlete?.id, player: i.athlete?.displayName, status: i.status, position: i.athlete?.position?.abbreviation });
  }
  return { gameId: String(gameId), final, rows, injuries, score };
}
