// Admin login: one password (ADMIN_PASSWORD, or ADMIN_SECRET as a fallback).
// A successful login sets a signed, HttpOnly session cookie valid for 30 days.
// Changing the password signs everyone out.
import crypto from "node:crypto";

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

/** True if the request carries a valid session cookie or `Authorization: Bearer <password>`. */
export function isAdmin(req) {
  if (!configured()) return false;
  const bearer = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (bearer && safeEqual(bearer, password())) return true;
  const v = cookies(req)[COOKIE];
  if (!v) return false;
  const i = v.lastIndexOf(".");
  const payload = v.slice(0, i), sig = v.slice(i + 1);
  const exp = Number(payload.split(".")[1]);
  return safeEqual(sig, sign(payload)) && exp > Date.now() / 1000;
}

// Simple in-memory brute-force guard: 5 failed attempts per IP per 15 minutes.
const fails = new Map();
const ip = req => (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket?.remoteAddress || "?";
export function rateLimited(req) {
  const f = fails.get(ip(req));
  return !!f && f.count >= 5 && Date.now() - f.first < 15 * 60e3;
}
export function recordFailure(req) {
  const k = ip(req), f = fails.get(k);
  if (!f || Date.now() - f.first > 15 * 60e3) fails.set(k, { count: 1, first: Date.now() });
  else f.count++;
}
export function clearFailures(req) { fails.delete(ip(req)); }
