// Which jobs module serves a sport. NBA is the default.
import * as nba from "./jobs.js";
import * as nfl from "./nfl/jobs.js";
export const SPORT_JOBS = { nba, nfl };
export const sportOf = q => (Object.hasOwn(SPORT_JOBS, q?.sport) ? q.sport : "nba");
export const jobsFor = q => SPORT_JOBS[sportOf(q)];
