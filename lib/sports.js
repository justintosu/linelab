// Which jobs module serves a sport. NBA is the default. Esports titles share one module, bound per game.
import * as nba from "./jobs.js";
import * as nfl from "./nfl/jobs.js";
import { adapter, GAMES } from "./esports/jobs.js";
export const SPORT_JOBS = { nba, nfl, ...Object.fromEntries(Object.keys(GAMES).map(g => [g, adapter(g)])) };
export const ESPORTS = Object.keys(GAMES);
export const sportOf = q => (Object.hasOwn(SPORT_JOBS, q?.sport) ? q.sport : "nba");
export const jobsFor = q => SPORT_JOBS[sportOf(q)];
