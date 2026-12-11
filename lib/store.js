// Storage: local JSON files in ./data (dev) or Supabase (production, when env is set).
// Everything lives in one generic table: docs(collection, id, date, data).
import fs from "node:fs/promises";
import path from "node:path";

const SB_URL = process.env.SUPABASE_URL;
// Server-only key: the legacy service_role JWT or a new-style secret key (sb_secret_...).
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
const useSupabase = !!(SB_URL && SB_KEY);
const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");

// ---------- file backend ----------
const cache = {};
async function load(col) {
  if (cache[col]) return cache[col];
  try {
    cache[col] = JSON.parse(await fs.readFile(path.join(DATA_DIR, `${col}.json`), "utf8"));
  } catch {
    cache[col] = {};
  }
  return cache[col];
}
async function save(col) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(path.join(DATA_DIR, `${col}.json`), JSON.stringify(cache[col]));
}

// ---------- supabase backend ----------
async function sb(method, query, body) {
  const r = await fetch(`${SB_URL}/rest/v1/docs${query}`, {
    method,
    headers: {
      apikey: SB_KEY,
      // New sb_secret_ keys go only in apikey; legacy JWT keys also go in Authorization.
      ...(SB_KEY.startsWith("eyJ") ? { Authorization: `Bearer ${SB_KEY}` } : {}),
      "Content-Type": "application/json",
      Prefer: method === "POST" ? "resolution=merge-duplicates,return=minimal" : "",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`Supabase ${method} ${r.status}: ${await r.text()}`);
  return method === "GET" ? r.json() : null;
}

// ---------- public API ----------
/** All docs in a collection, optionally only those with a given date. */
export async function list(col, { date } = {}) {
  if (useSupabase) {
    const out = [];
    const filter = `collection=eq.${col}${date ? `&date=eq.${date}` : ""}`;
    for (let from = 0; ; from += 1000) {
      const page = await sb("GET", `?select=data&${filter}&order=id&limit=1000&offset=${from}`);
      out.push(...page.map(p => p.data));
      if (page.length < 1000) break;
    }
    return out;
  }
  const all = Object.values(await load(col));
  return date ? all.filter(d => d.date === date) : all;
}

/** Insert or replace docs. Each needs an `id`; `date` is optional. */
export async function upsert(col, docs) {
  if (!docs.length) return;
  if (useSupabase) {
    for (let i = 0; i < docs.length; i += 500) {
      await sb("POST", "", docs.slice(i, i + 500).map(d => ({ collection: col, id: d.id, date: d.date || null, data: d })));
    }
    return;
  }
  const c = await load(col);
  for (const d of docs) c[d.id] = d;
  await save(col);
}

/** Delete docs by id. */
export async function remove(col, ids) {
  if (!ids.length) return;
  if (useSupabase) {
    const list = ids.map(i => `"${String(i).replace(/"/g, '\\"')}"`).join(",");
    await sb("DELETE", `?collection=eq.${col}&id=in.(${encodeURIComponent(list)})`);
    return;
  }
  const c = await load(col);
  for (const i of ids) delete c[i];
  await save(col);
}

export const backend = useSupabase ? "supabase" : "file";
