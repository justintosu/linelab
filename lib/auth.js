// Admin login: one password (ADMIN_PASSWORD, or ADMIN_SECRET as a fallback).
// A successful login sets a signed, HttpOnly session cookie valid for 30 days.
// Changing the password signs everyone out.
import crypto from "node:crypto";
import * as store from "./store.js";

const COOKIE = "ll_admin";
const MAX_AGE = 30 * 864e2; // seconds
const password = () => process.env.ADMIN_PASSWORD || process.env.ADMIN_SECRET || "";
export const configured = () => password().length > 0;

const key = () => crypto.createHash("sha256").update(`linelab-session|${password()}`).digest();
const sign = payload => crypto.createHmac("sha256", key()).update(payload).digest("base64url");
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function cookies(req) {
  return Object.fromEntries((req.headers.cookie || "").split(";").map(c => c.trim().split("=")).filter(p => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join("="))]));
}
const isHttps = req => req.headers["x-forwarded-proto"] === "https" || !!req.socket?.encrypted;

export function checkPassword(given) {
  return configured() && safeEqual(given || "", password());
}

export function setSession(req, res) {
  const exp = Math.floor(Date.now() / 1000) + MAX_AGE;
  const payload = `admin.${exp}`;
  res.setHeader("Set-Cookie", `${COOKIE}=${payload}.${sign(payload)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${MAX_AGE}${isHttps(req) ? "; Secure" : ""}`);
}

export function clearSession(req, res) {
  res.setHeader("Set-Cookie", `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${isHttps(req) ? "; Secure" : ""}`);
}

/** True if the request carries a valid session cookie. (The password itself is only accepted by the
 *  rate-limited login route, so it can't be guessed through other routes.) */
export function isAdmin(req) {
  if (!configured()) return false;
  const v = cookies(req)[COOKIE];
  if (!v) return false;
  const i = v.lastIndexOf(".");
  const payload = v.slice(0, i), sig = v.slice(i + 1);
  const exp = Number(payload.split(".")[1]);
  return safeEqual(sig, sign(payload)) && exp > Date.now() / 1000;
}

// Brute-force guard, stored in the database so it survives restarts and is shared by every server instance:
//   - 5 failed attempts per IP per 15 minutes
//   - 30 failed attempts per hour from all IPs together (stops guessing spread over many addresses)
// IPs are stored hashed. On Vercel, x-forwarded-for is set by Vercel's edge, so clients can't fake it.
const PER_IP = 5, IP_WINDOW = 15 * 60e3, GLOBAL = 30, GLOBAL_WINDOW = 60 * 60e3;
const ipKey = req => "ip:" + crypto.createHash("sha256").update((req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket?.remoteAddress || "?").digest("hex").slice(0, 32);
const get = async id => (await store.list("auth_fails")).find(f => f.id === id);
const live = (f, win) => f && Date.now() - f.first < win;
export async function rateLimited(req) {
  const [mine, all] = await Promise.all([get(ipKey(req)), get("global")]);
  return (live(mine, IP_WINDOW) && mine.count >= PER_IP) || (live(all, GLOBAL_WINDOW) && all.count >= GLOBAL);
}
export async function recordFailure(req) {
  const bump = (f, id, win) => (live(f, win) ? { ...f, count: f.count + 1 } : { id, count: 1, first: Date.now() });
  const id = ipKey(req), [mine, all] = await Promise.all([get(id), get("global")]);
  await store.upsert("auth_fails", [bump(mine, id, IP_WINDOW), bump(all, "global", GLOBAL_WINDOW)]);
}
export async function clearFailures(req) { await store.remove("auth_fails", [ipKey(req)]); }
