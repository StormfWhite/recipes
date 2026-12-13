"use strict";
// Recipes — one page, shared by the laptop window and the Pixel app.
// Sites + saved recipes live on the Recipes server (jorm); shells add cross-site fetch, an offline copy and sharing in.

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ── shell bridge ──────────────────────────────────────────────────────────────
const AND = window.RecipesAndroid;
const cbs = {};
window.__cb = (id, payload) => { const f = cbs[id]; delete cbs[id]; if (f) f(payload); };
function viaAndroid(method, ...args) {
  return new Promise(res => { const id = Math.random().toString(36).slice(2); cbs[id] = res; AND[method](...args, id); });
}
async function fetchPage(url) {
  if (AND) return JSON.parse(await viaAndroid("fetch", url));
  return (await call("/api/fetch?url=" + encodeURIComponent(url), "GET", null, 25000)).json();
}
// ── the one shared copy (Recipes server on jorm) ─────────────────────────────
// Every device reads and writes THIS copy. A saved recipe goes up on its own (add / change / delete), so two
// people never write over each other. Off the tailnet: the last copy seen is shown and changes wait in line.
const SERVER = "https://jorm.tail74ab32.ts.net:10008";
const API = AND || /github\.io$/.test(location.hostname) ? SERVER : "";
const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } };
const WHO = (() => {                                       // whose device: marks who saved a recipe
  const q = new URLSearchParams(location.search).get("who");
  if (q === "storm" || q === "joanna") lsSet("recipes.who", q);
  return lsGet("recipes.who", !AND && /iPhone|iPad/.test(navigator.userAgent) ? "joanna" : "storm");
})();
async function call(path, method = "GET", body, ms = 8000) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try { return await fetch(API + path, { method, signal: c.signal, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined }); }
  finally { clearTimeout(t); }
}
let outbox = lsGet("recipes.outbox", []), sending = Promise.resolve();
function queue(method, path, body) {
  if (method === "PUT") outbox = outbox.filter(o => !(o.method === "PUT" && o.path === path));
  outbox.push({ method, path, body }); lsSet("recipes.outbox", outbox); flush();
}
function flush() {
  return sending = sending.then(async () => {
    while (outbox.length) {
      const o = outbox[0];
      let r; try { r = await call(o.path, o.method, o.body, 20000); } catch { return false; }
      if (r.status >= 500) return false;
      outbox = outbox.filter(x => x !== o); lsSet("recipes.outbox", outbox);
    }
    return true;
  });
}
let base = new Map(), baseSites = "", baseIndex = new Set();       // what the server was last known to hold
function remember() {
  base = new Map(S.saved.map(r => [r.url, JSON.stringify(r)]));
  baseSites = JSON.stringify(S.sites); baseIndex = new Set(Object.keys(S.index));
}
function saveState() {
  S.saved.forEach((r, at) => {
    r.by = r.by || WHO;
    if (base.get(r.url) !== JSON.stringify(r)) queue("POST", "/api/saved", { recipe: JSON.parse(JSON.stringify(r)), at });
  });
  const now = new Set(S.saved.map(r => r.url));
  for (const url of base.keys()) if (!now.has(url)) queue("DELETE", "/api/saved?url=" + encodeURIComponent(url));
  const fresh = Object.keys(S.index).filter(k => !baseIndex.has(k));
  if (fresh.length || baseSites !== JSON.stringify(S.sites))
    queue("PUT", "/api/state", { data: { sites: S.sites, index: Object.fromEntries(fresh.slice(-4000).map(k => [k, S.index[k]])) } });
  remember(); cacheState();
}
// the last copy seen, kept for when jorm is out of reach
async function cacheState() {
  const keys = Object.keys(S.index).slice(-4000);
  const data = { sites: S.sites, saved: S.saved, channels: S.channels, index: Object.fromEntries(keys.map(k => [k, S.index[k]])) };
  if (AND) return viaAndroid("save", JSON.stringify(data));
  if (API) lsSet("recipes.cache", data);
}
async function cachedState() {
  try { return AND ? JSON.parse(await viaAndroid("load")) : lsGet("recipes.cache", {}); } catch { return {}; }
}
async function fetchState() {
  try { const r = await call("/api/state"); return r.ok ? await r.json() : null; } catch { return null; }
}
function apply(st) {
  if (st.sites && st.sites.length) S.sites = st.sites;
  S.saved = st.saved || []; S.index = { ...S.index, ...(st.index || {}) }; S.jobs = st.jobs || []; S.channels = st.channels || [];
  remember();
}
// take in what changed elsewhere; never while something here is still waiting to go up
async function refresh() {
  if (!await flush()) return;
  const st = await fetchState();
  if (!st) return;
  if (outbox.length) return refresh();
  const wasOpen = S.open && S.open.url, before = wasOpen && JSON.stringify(S.saved.find(r => r.url === wasOpen));
  const hadJobs = (S.jobs || []).map(j => j.url);
  apply(st); cacheState();
  const typing = document.activeElement && document.activeElement.matches("input,textarea");
  if (!typing) renderSites();
  renderSaved();
  if (wasOpen) {
    const now = S.saved.find(r => r.url === wasOpen);
    if (now) { S.open = now; if (!typing && before !== JSON.stringify(now)) drawDetail(); }
    else if (before) closeDetail();
  }
  const done = hadJobs.find(u => S.saved.some(r => r.url === u));
  if (done) toast("Video recipe ready");
}
function listen() {
  const es = new EventSource(API + "/api/events");
  es.onmessage = () => refresh();                            // "hello" too: catches up after a dropped link
}
// The one shared Meal Planner server (jorm, on the tailnet): a recipe handed there is in Meals before this
// returns. Short timeout -- off the tailnet it fails fast and the Dropbox inbox below carries it instead.
const JORM = "https://jorm.tail74ab32.ts.net:8443/api/inbox/";
async function jormPost(route, body) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 2500);
  try {
    const r = await fetch(JORM + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: c.signal });
    return r.ok;
  } catch { return false; } finally { clearTimeout(t); }
}
async function toMeals(text, name) {
  try { const r = await call("/api/to-meals", "POST", { text, name }, AND ? 4000 : 25000); if (r.ok) return r.json(); } catch { }
  if (AND && await jormPost("import", { text })) return { ok: true };
  if (AND && DBX.on()) {                                   // straight into Meal Planner's inbox folder in Dropbox
    try { await DBX.put(`inbox/${Date.now()}-${slug(name || text.split("\n")[0])}.txt`, text); return { ok: true }; }
    catch { return { ok: false }; }
  }
  if (AND) return JSON.parse(await viaAndroid("toMeals", text, name));
  return { ok: false };
}
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "recipe";

// ── Dropbox (phone): the same app folder Meal Planner lives in. Connected once with a pasted code
// (PKCE), then the Recipes app writes inbox files + reads recipes/bangers itself -- no hop through the Meals app.
const DBX = (() => {
  const KEY = "qsmbpc4l1v4uini", LS = "recipes.dbx";
  const st = (() => { try { return JSON.parse(localStorage.getItem(LS) || "{}"); } catch { return {}; } })();
  const keep = () => { try { localStorage.setItem(LS, JSON.stringify(st)); } catch {} };
  const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const ascii = o => JSON.stringify(o).replace(/[\u007f-\uffff]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  async function token() {
    if (st.access && Date.now() < st.exp) return st.access;
    const r = await fetch("https://api.dropboxapi.com/oauth2/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: st.refresh, client_id: KEY }) });
    if (!r.ok) { if (r.status === 400 || r.status === 401) { st.refresh = ""; keep(); } throw new Error("dropbox " + r.status); }
    const o = await r.json();
    st.access = o.access_token; st.exp = Date.now() + (o.expires_in - 120) * 1000; keep();
    return st.access;
  }
  return {
    on: () => !!st.refresh,
    async put(path, text) {
      const r = await fetch("https://content.dropboxapi.com/2/files/upload", { method: "POST",
        headers: { Authorization: "Bearer " + await token(), "Content-Type": "application/octet-stream",
          "Dropbox-API-Arg": ascii({ path: "/mealplanner/" + path, mode: "add", autorename: true, mute: true }) }, body: text });
      if (!r.ok) throw new Error("upload " + r.status);
    },
    async get(path) {
      const r = await fetch("https://content.dropboxapi.com/2/files/download", { method: "POST",
        headers: { Authorization: "Bearer " + await token(), "Dropbox-API-Arg": ascii({ path: "/mealplanner/" + path }) } });
      if (!r.ok) throw new Error("download " + r.status);
      return r.text();
    },
    // the link: opens Dropbox's page; the code it shows is pasted into finish()
    async authUrl() {
      const v = b64(crypto.getRandomValues(new Uint8Array(48)));
      localStorage.setItem(LS + ".pkce", v);
      const ch = b64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)));
      return "https://www.dropbox.com/oauth2/authorize?" + new URLSearchParams({ client_id: KEY, response_type: "code",
        token_access_type: "offline", code_challenge_method: "S256", code_challenge: ch });
    },
    async finish(code) {
      const r = await fetch("https://api.dropboxapi.com/oauth2/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: KEY, code_verifier: localStorage.getItem(LS + ".pkce") || "" }) });
      const o = await r.json();
      if (!r.ok) throw new Error(o.error_description || o.error || r.status);
      st.refresh = o.refresh_token; st.access = o.access_token; st.exp = Date.now() + (o.expires_in - 120) * 1000; keep();
    },
  };
})();

// the Meal Planner's side: the shared server reads it; the phone's Dropbox link covers being off the tailnet
async function mealLinks() {
  try { const r = await (await call("/api/links")).json(); if (r.ok) return r.recipes; } catch { }
  if (!AND || !DBX.on()) return null;
  try {
    const rec = JSON.parse(await DBX.get("recipes.json")).recipes;
    const bang = JSON.parse(await DBX.get("bangers.json")).bangers || [];
    const stars = {}; bang.forEach(b => (stars[b.recipe_id] = stars[b.recipe_id] || []).push(b.meal));
    return rec.map(r => ({ url: normUrl(r.source_url), name: r.name, stars: stars[r.id] || [] }));
  } catch { return null; }
}
// ingredients Storm keeps buying/cooking: grocery-list weeks (2) + priced weeks (1) + planned meals using it (1 each)
let rawCache = { at: 0, v: null };
async function mealRaw() {
  if (rawCache.v && Date.now() - rawCache.at < 60000) return rawCache.v;
  let raw = null;
  try { const r = await (await call("/api/often-raw")).json(); if (r.ok) raw = r; } catch { }
  if (!raw) try {
    if (!AND || !DBX.on()) return null;
    raw = {};
    for (const k of ["ingredients", "groceries", "price_history", "board", "recipes"]) raw[k] = JSON.parse(await DBX.get(k + ".json"));
  } catch { return null; }
  rawCache = { at: Date.now(), v: raw };
  return raw;
}
async function mealOften() {
  const raw = await mealRaw(); if (!raw) return null;
  const name = {}; (raw.ingredients.ingredients || []).forEach(i => name[i.id] = i.name);
  const score = {}, add = (n, w) => { n = String(n || "").trim().toLowerCase(); if (n) score[n] = (score[n] || 0) + w; };
  Object.values(raw.groceries.weeks || {}).forEach(w => {
    new Set([...Object.keys(w.items || {}), ...Object.keys(w.extra_items || {})]).forEach(id => add(name[id], 2));
    (w.free_list || []).forEach(f => add(f.text, 2));
  });
  Object.values(raw.price_history.weeks || {}).forEach(w => new Set(Object.values(w.items || {}).map(v => v.name)).forEach(n => add(n, 1)));
  const rec = {}; (raw.recipes.recipes || []).forEach(r => rec[r.id] = r);
  Object.values(raw.board.weeks || {}).forEach(w => Object.values(w.slots || {}).forEach(sl => {
    const r = rec[sl.recipe_id]; if (!r) return;
    const lines = sl.ingredient_overrides || (r.ingredients && r.ingredients.length ? r.ingredients : r.last_ingredients) || [];
    new Set(lines.map(l => name[l.ingredient_id])).forEach(n => add(n, 1));
  }));
  // a shop-list name ("organic raw and unfiltered honey") is a poor search; keep the food word(s)
  const NOISE = /^(frozen|fresh|organic|raw|unfiltered|unsweetened|sliced|diced|chopped|pieces|piece|and|or|of|the|with|whole|large|small|ground|dried|canned|plain|low|fat|free)$/;
  const food = n => { const w = n.split(/[\s,]+/).filter(x => x && !NOISE.test(x)); return (w.length ? w : n.split(/\s+/)).slice(-2).join(" "); };
  const out = [];
  for (const [n] of Object.entries(score).sort((a, b) => b[1] - a[1])) { const f = food(n); if (!out.includes(f)) out.push(f); if (out.length >= 14) break; }
  return out;
}
async function renderOften() {
  const items = await mealOften(), box = $("#often");
  if (!items || !items.length) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = `<em title="You often buy">🛒</em><div>${items.map(x => `<span class="pp" data-t="${esc(x)}">${esc(x)}</span>`).join("")}</div>`;
}
$("#often").onclick = e => { const t = e.target.dataset.t; if (t) { addTerm(t); search(); } };
async function mealOp(op) {
  try { if ((await call("/api/op", "POST", op, 6000)).ok) return; } catch { }
  if (AND && await jormPost("op", op)) return;
  if (AND && DBX.on()) await DBX.put(`inbox/${Date.now()}-op.json`, JSON.stringify(op)).catch(() => {});
}
const srcOf = r => r.video ? "▶ " + (r.channel || "YouTube") : /^https?:/.test(r.url) ? new URL(r.url).host : r.component || "component";
const byDot = r => r.by ? `<i class="by ${r.by === "joanna" ? "joanna" : "storm"}" title="${r.by === "joanna" ? "Joanna" : "Storm"}"></i>` : "";
const normUrl = u => String(u || "").trim().toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "");
const MEAL_ICONS = { breakfast: "☕", lunch: "🍴", dinner: "🌙" };
function mealOf(rec) { return (S.links || []).find(l => (l.url && l.url === normUrl(rec.url)) || l.name.trim().toLowerCase() === rec.name.trim().toLowerCase()); }
// Meal Planner is the keeper of stars: what it says wins, and a recipe it deleted drops out of Saved
async function syncLinks() {
  const links = await mealLinks();
  if (!links) return;
  S.links = links;
  let changed = false;
  for (const rec of [...S.saved]) {
    const m = mealOf(rec);
    if (m && !rec.seenInMeals) { rec.seenInMeals = true; changed = true; }
    if (!m && rec.seenInMeals) { S.saved.splice(S.saved.indexOf(rec), 1); changed = true; if (S.open && S.open.url === rec.url) closeDetail(); }
  }
  if (changed) saveState();
  renderSaved();
  if (S.open) drawDetail();
}
function openOut(url) { if (AND) AND.open(url); else window.open(url, "_blank"); }
function toast(t) { const e = $("#toast"); e.classList.remove("has-undo"); e.textContent = t; e.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => e.hidden = true, 2200); }
// Undo: every removal shows an Undo toast (7 s) and goes on a stack; Ctrl+Z and a shake step back through it.
const undoStack = [];
function undoToast(msg, undo) {
  const entry = { msg, undo, done: false };
  undoStack.push(entry); if (undoStack.length > 20) undoStack.shift();
  const e = $("#toast");
  e.innerHTML = `<span></span><button class="toast-undo" type="button">Undo</button>`;
  e.firstChild.textContent = msg; e.classList.add("has-undo"); e.hidden = false;
  clearTimeout(toast.t);
  e.querySelector(".toast-undo").onclick = () => { e.hidden = true; runUndo(entry); };
  toast.t = setTimeout(() => e.hidden = true, 7000);
}
async function runUndo(entry) {
  if (entry.done) return;
  entry.done = true; undoStack.splice(undoStack.indexOf(entry), 1);
  try { await entry.undo(); } catch (e) { toast("Couldn't undo"); }
}
window.undoLast = async function () {
  const entry = undoStack[undoStack.length - 1];
  if (!entry) { toast("Nothing to undo"); return; }
  await runUndo(entry); toast("Undone: " + entry.msg);
};
document.addEventListener("keydown", e => {
  const t = e.target, typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === "z" || e.key === "Z") && !typing) { e.preventDefault(); window.undoLast(); }
});
// Shake (a browser on a phone; the Android app does it natively through its accelerometer instead)
if (!AND && "ontouchstart" in window && typeof DeviceMotionEvent !== "undefined" && typeof DeviceMotionEvent.requestPermission !== "function") {
  let last = 0, hits = 0, cool = 0;
  window.addEventListener("devicemotion", ev => {
    const a = ev.accelerationIncludingGravity; if (!a) return;
    const g = Math.hypot(a.x || 0, a.y || 0, a.z || 0), now = Date.now();
    if (Math.abs(g - 9.8) < 15 || now < cool) return;
    hits = now - last < 600 ? hits + 1 : 1; last = now;
    if (hits >= 2) { hits = 0; cool = now + 1500; window.undoLast(); }
  });
}

// ── state ─────────────────────────────────────────────────────────────────────
const DEFAULT_SITES = [
  { id: "nyt", name: "NYT Cooking", host: "cooking.nytimes.com", kind: "nyt", search: "https://cooking.nytimes.com/search?q={q}", on: true },
  { id: "justine", name: "Justine Snacks", host: "justinesnacks.com", kind: "wp", search: "https://justinesnacks.com/?s={q}", on: true },
];
const S = { index: {}, gen: 0, sites: [], saved: [], jobs: [], channels: [], terms: [], pairings: {}, results: {}, open: null };

// ── pairings ──────────────────────────────────────────────────────────────────
const TASTES = [["sweet", "🍯"], ["sour", "🍋"], ["salty", "🧂"], ["bitter", "🌿"], ["umami", "🍄"]];
function findPairing(term) {
  const t = term.toLowerCase().trim();
  const forms = [t, t.replace(/ies$/, "y"), t.replace(/es$/, ""), t.replace(/s$/, "")];
  for (const f of forms) if (S.pairings[f]) return S.pairings[f];
  // "red lentils" → lentil: last word, then any known key contained in the phrase
  const w = t.split(/\s+/);
  for (const f of [w[w.length - 1], w[w.length - 1].replace(/s$/, "")]) if (S.pairings[f]) return S.pairings[f];
  const hit = Object.keys(S.pairings).find(k => new RegExp("\\b" + k + "s?\\b").test(t));
  return hit ? S.pairings[hit] : null;
}
function renderPairings() {
  const box = $("#pair");
  if (!S.terms.length) { box.innerHTML = ""; return; }
  const per = S.terms.map(findPairing);
  const known = per.filter(Boolean);
  if (!known.length) { box.innerHTML = `<div class="nope">no pairings on file for ${esc(S.terms.join(", "))}</div>`; return; }
  const rows = TASTES.map(([k, icon]) => {
    const count = {};
    known.forEach(p => (p[k] || []).forEach(x => count[x] = (count[x] || 0) + 1));
    const items = Object.keys(count).sort((a, b) => count[b] - count[a]);
    if (!items.length) return "";   // a taste nobody usually adds stays blank
    return `<div class="pc" title="${k}"><em>${icon}</em><div>${items.map(x =>
      `<span class="pp${count[x] > 1 ? " both" : ""}" data-t="${esc(x)}">${esc(x)}</span>`).join("")}</div></div>`;
  }).join("");
  const miss = S.terms.filter((t, i) => !per[i]);
  box.innerHTML = rows + (miss.length ? `<div class="nope">no pairings on file for ${esc(miss.join(", "))}</div>` : "");
}

// ── YouTube -> recipe (read on jorm) ─────────────────────────────────────────
const YT = /https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?[^\s]*v=|shorts\/|live\/|embed\/)|youtu\.be\/)[\w-]{11}[^\s]*/i;
async function startVideo(url, stay) {
  if (!stay) showTab("saved");
  toast("reading video…");
  let r, o;
  try { r = await call("/api/video", "POST", { url, by: WHO }); o = await r.json(); }
  catch { queue("POST", "/api/video", { url, by: WHO }); return toast("jorm is out of reach — the video will be read when it's back"); }
  if (!r.ok) return toast(o.detail || "Couldn't read that");
  await refresh();
  if (o.done && !stay) { const rec = S.saved.find(x => x.url === o.url); if (rec) openRecipe(rec.url, rec); }
}
const JOB = { queued: "in line", reading: "listening…", writing: "writing the recipe…", waiting: "waiting", failed: "couldn't" };
function jobCards() {
  return (S.jobs || []).map(j => `<div class="card job${j.state === "failed" ? " failed" : ""}" data-j="${esc(j.id)}"><img loading="lazy" src="${esc(j.img)}"><div class="t"><div>${byDot(j)}${j.state === "failed" ? "⚠" : "⏳"} ${esc(j.title || "video")}</div><small>${esc(JOB[j.state] || j.state)}${j.note ? " · " + esc(j.note) : ""}</small></div><button data-drop="${esc(j.id)}" title="Dismiss">×</button></div>`).join("");
}
async function dropJob(id) {
  const j = S.jobs.find(x => x.id === id); if (!j) return;
  S.jobs = S.jobs.filter(x => x !== j); renderSaved();
  queue("DELETE", "/api/video/" + id);
  undoToast("Video dismissed", () => queue("POST", "/api/video", { url: j.url, by: j.by }));
}

// ── followed channels ────────────────────────────────────────────────────────
// Their latest videos, listed; ＋ makes one a recipe. Nothing is turned into a recipe by itself.
const watchUrl = id => "https://www.youtube.com/watch?v=" + id;
const clock = s => s ? (s >= 3600 ? Math.floor(s / 3600) + ":" + String(Math.floor(s / 60) % 60).padStart(2, "0") : Math.floor(s / 60)) + ":" + String(s % 60).padStart(2, "0") : "";
const shownPer = {};
let findTimer, found = [];
function followBox() {
  let el = $("#followbox");
  if (el) return el;
  el = document.createElement("div"); el.id = "followbox";
  el.innerHTML = `<input id="fin" placeholder="follow a YouTube channel — name or link" autocomplete="off" autocapitalize="off" spellcheck="false"><div id="fsugg"></div><div id="feeds"></div>`;
  $("#left").appendChild(el);
  el.querySelector("#fin").oninput = () => { clearTimeout(findTimer); findTimer = setTimeout(findChannels, 600); };
  el.onclick = followClick;
  return el;
}
async function findChannels() {
  const q = $("#fin").value.trim(), box = $("#fsugg");
  if (q.length < 3) { box.innerHTML = ""; return; }
  box.innerHTML = `<div class="msg">…</div>`;
  let list = null;
  try { const r = await call("/api/channels/find?q=" + encodeURIComponent(q), "GET", null, 45000); if (r.ok) list = (await r.json()).channels; } catch { }
  if ($("#fin").value.trim() !== q) return;
  found = list || [];
  const have = new Set(S.channels.map(c => c.id));
  box.innerHTML = found.length ? found.map((c, i) => `<div class="card chan"><img src="${esc(c.img)}"><div class="t"><div>${esc(c.name)}</div><small>${esc([c.handle, c.followers && Intl.NumberFormat("en", { notation: "compact" }).format(c.followers)].filter(Boolean).join(" · "))}</small></div><button data-follow="${i}" title="Follow">${have.has(c.id) ? "✓" : "＋"}</button></div>`).join("")
    : `<div class="msg">${list ? "no channel by that name" : "jorm is out of reach"}</div>`;
}
function videoCard(v) {
  const url = watchUrl(v.id), saved = S.saved.some(r => r.url === url), job = (S.jobs || []).find(j => j.id === v.id);
  const meat = meatTitle(v.title), fresh = v.seen && Date.now() / 1000 - v.seen < 7 * 86400;
  return `<div class="card vid${meat ? " meat" : ""}" data-v="${v.id}"><img loading="lazy" src="https://i.ytimg.com/vi/${v.id}/mqdefault.jpg"><div class="t"><div>${meat ? "🥩 " : ""}${esc(v.title)}</div><small>${fresh ? `<b class="new">new</b> · ` : ""}${clock(v.seconds)}</small></div><button data-make="${v.id}" title="${saved ? "Saved" : job ? "Being read" : "Make a recipe"}">${saved ? "✓" : job && job.state !== "failed" ? "⏳" : "＋"}</button></div>`;
}
function renderFollow() {
  const el = followBox();
  el.querySelector("#feeds").innerHTML = S.channels.map(c => {
    const all = [...(c.videos || [])].sort((a, b) => meatTitle(a.title) - meatTitle(b.title)), n = shownPer[c.id] || 6;     // stable: newest first, meat after
    return `<h3 class="sh">${c.img ? `<img src="${esc(c.img)}">` : ""}<span>${esc(c.name)}</span><button data-un="${c.id}" title="Unfollow">×</button></h3>`
      + (all.length ? all.slice(0, n).map(videoCard).join("") : `<div class="msg">${c.at ? "no videos found" : "getting the videos…"}</div>`)
      + (all.length > n ? `<button class="more" data-more="${c.id}">⌄</button>` : "");
  }).join("");
  el.classList.toggle("tabhide", !$("#tab-f").classList.contains("on"));
}
async function followClick(e) {
  const d = (e.target.closest("button") || {}).dataset || {};
  if (d.follow != null) {
    const c = found[+d.follow];
    if (!c || S.channels.some(x => x.id === c.id)) return;
    S.channels.push({ ...c, videos: [] }); $("#fin").value = ""; $("#fsugg").innerHTML = ""; renderFollow();
    return queue("POST", "/api/channels", { id: c.id, name: c.name, img: c.img, by: WHO });
  }
  if (d.un) {
    const i = S.channels.findIndex(c => c.id === d.un), [gone] = S.channels.splice(i, 1);
    renderFollow(); queue("DELETE", "/api/channels/" + gone.id);
    return undoToast(`${gone.name} unfollowed`, () => { S.channels.splice(i, 0, gone); renderFollow(); queue("POST", "/api/channels", { id: gone.id, name: gone.name, img: gone.img, by: gone.by, videos: gone.videos || [] }); });
  }
  if (d.more) { shownPer[d.more] = (shownPer[d.more] || 6) + 9; return renderFollow(); }
  const card = e.target.closest(".card.vid"); if (!card) return;
  const url = watchUrl(card.dataset.v), rec = S.saved.find(r => r.url === url);
  if (rec) return openRecipe(rec.url, rec);
  if (!d.make) return openOut(url);                              // the card itself = watch it
  if (!(S.jobs || []).some(j => j.id === d.make && j.state !== "failed")) { await startVideo(url, true); renderFollow(); }
}

// ── search chips ──────────────────────────────────────────────────────────────
function renderChips() {
  $("#chips").innerHTML = S.terms.map((t, i) => `<span class="chip">${esc(t)}<b data-i="${i}">×</b></span>`).join("");
}
function addTerm(t) {
  const yt = t.match(YT); if (yt) { startVideo(yt[0]); return true; }
  t = t.trim().toLowerCase();
  if (t && !S.terms.includes(t)) S.terms.push(t);
  renderChips(); renderPairings();
}
$("#chips").onclick = e => { const i = e.target.dataset.i; if (i != null) { S.terms.splice(+i, 1); renderChips(); renderPairings(); } };
$("#pair").onclick = e => { const t = e.target.dataset.t; if (t) { addTerm(t); search(); } };
$("#qin").addEventListener("keydown", e => {
  if (e.key === "," || e.key === "Enter") {
    e.preventDefault();
    const v = e.target.value; e.target.value = "";
    if (v.trim() && addTerm(v)) return;
    if (e.key === "Enter") search();
  } else if (e.key === "Backspace" && !e.target.value && S.terms.length) { S.terms.pop(); renderChips(); renderPairings(); }
});
$("#go").onclick = () => { const v = $("#qin").value; $("#qin").value = ""; if (v.trim() && addTerm(v)) return; search(); };
$("#qin").addEventListener("paste", e => {                 // a pasted video link needs no Enter
  const m = ((e.clipboardData || {}).getData?.("text") || "").match(YT); if (m) { e.preventDefault(); startVideo(m[0]); }
});

// ── sites ─────────────────────────────────────────────────────────────────────
function renderSites() {
  $("#sites").innerHTML = S.sites.map((s, i) =>
    `<span class="site${s.on ? "" : " off"}" data-i="${i}">${esc(s.name)}<i data-x="${i}" title="Remove">×</i></span>`).join("");
}
$("#sites").onclick = e => {
  if (e.target.dataset.x != null) {
    const at = +e.target.dataset.x, [gone] = S.sites.splice(at, 1);
    undoToast(`${gone.name} removed`, () => { S.sites.splice(at, 0, gone); renderSites(); saveState(); });
  }
  else { const s = e.target.closest(".site"); if (!s) return; const site = S.sites[+s.dataset.i]; site.on = !site.on; }
  renderSites(); saveState();
};

// well-known recipe sites, matched as you type (the way podcasts are found by name)
const KNOWN = [
  ["NYT Cooking", "cooking.nytimes.com", "nyt", "https://cooking.nytimes.com/search?q={q}"],
  ["Justine Snacks", "justinesnacks.com", "wp"], ["Serious Eats", "seriouseats.com", "wp"],
  ["Smitten Kitchen", "smittenkitchen.com", "wp"], ["Minimalist Baker", "minimalistbaker.com", "wp"],
  ["Cookie and Kate", "cookieandkate.com", "wp"], ["Budget Bytes", "budgetbytes.com", "wp"],
  ["Love and Lemons", "loveandlemons.com", "wp"], ["Pinch of Yum", "pinchofyum.com", "wp"],
  ["Skinnytaste", "skinnytaste.com", "wp"], ["Half Baked Harvest", "halfbakedharvest.com", "wp"],
  ["RecipeTin Eats", "recipetineats.com", "wp"], ["Once Upon a Chef", "onceuponachef.com", "wp"],
  ["Sally's Baking Addiction", "sallysbakingaddiction.com", "wp"], ["Hummusapien", "hummusapien.com", "wp"],
  ["Vegan Richa", "veganricha.com", "wp"], ["Feasting at Home", "feastingathome.com", "wp"],
  ["Food52", "food52.com", "generic", "https://food52.com/recipes/search?q={q}"],
  ["Bon Appétit", "bonappetit.com", "generic", "https://www.bonappetit.com/search?q={q}"],
  ["Epicurious", "epicurious.com", "generic", "https://www.epicurious.com/search?q={q}"],
  ["Allrecipes", "allrecipes.com", "generic", "https://www.allrecipes.com/search?q={q}"],
  ["Simply Recipes", "simplyrecipes.com", "generic", "https://www.simplyrecipes.com/search?q={q}"],
  ["King Arthur Baking", "kingarthurbaking.com", "generic", "https://www.kingarthurbaking.com/search?q={q}"],
  ["Ottolenghi", "ottolenghi.co.uk", "generic"], ["Bon Appetit", "bonappetit.com", "generic"],
  ["The Kitchn", "thekitchn.com", "generic", "https://www.thekitchn.com/search?q={q}"],
  ["Delish", "delish.com", "generic", "https://www.delish.com/search/?q={q}"],
  ["Tasty", "tasty.co", "generic", "https://tasty.co/search?q={q}"],
  ["Food Network", "foodnetwork.com", "generic", "https://www.foodnetwork.com/search/{q}-"],
  ["Cooking Classy", "cookingclassy.com", "wp"], ["Gimme Some Oven", "gimmesomeoven.com", "wp"],
  ["Damn Delicious", "damndelicious.net", "wp"], ["Natasha's Kitchen", "natashaskitchen.com", "wp"],
];
let siteTimer;
$("#addsite").onclick = () => { const b = $("#siteadd"); b.hidden = !b.hidden; if (!b.hidden) $("#sin").focus(); };
$("#sin").oninput = () => { clearTimeout(siteTimer); siteTimer = setTimeout(findSites, 250); };
async function findSites() {
  const raw = $("#sin").value.trim(), q = raw.toLowerCase();
  if (!q) { $("#sugg").innerHTML = ""; return; }
  const have = new Set(S.sites.map(s => s.host));
  const flat = q.replace(/[^a-z0-9]/g, "");
  const hits = KNOWN.filter(k => !have.has(k[1]) && (k[0].toLowerCase().replace(/[^a-z0-9]/g, "").includes(flat) || k[1].includes(flat)));
  const list = hits.map(k => ({ name: k[0], host: k[1], kind: k[2], search: k[3] }));
  // a typed address, or a guess at name.com, checked by fetching its front page
  let host = q.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
  const guesses = /\./.test(host) ? [host] : [flat + ".com", flat + "kitchen.com"];
  draw(list, "…");
  for (const g of guesses) {
    if (have.has(g) || list.some(l => l.host === g)) continue;
    const r = await fetchPage("https://" + g + "/");
    if ($("#sin").value.trim().toLowerCase() !== q) return;
    if (r.status === 200) {
      const t = (r.text.match(/<title[^>]*>([^<]*)/i) || [])[1] || g;
      list.push({ name: decode(t).split(/[|–—\-:]/)[0].trim() || g, host: g, kind: "guess" });
      break;
    }
  }
  draw(list, "");
}
function draw(list, more) {
  $("#sugg").innerHTML = list.map((s, i) => `<div class="s"><span>${esc(s.name)} <small>${esc(s.host)}</small></span><button data-i="${i}">＋</button></div>`).join("")
    + (more ? `<div class="nope">${more}</div>` : (list.length ? "" : `<div class="nope">nothing found — try the web address</div>`));
  $("#sugg").onclick = async e => {
    const i = e.target.dataset.i; if (i == null) return;
    const s = list[+i]; e.target.textContent = "…";
    await adoptSite(s);
  };
}
async function adoptSite(s) {
  if (!s.search) s.search = await probeSearch(s.host);
  if (!s.search) { toast("couldn't find that site's search"); return; }
  if (!s.kind || s.kind === "guess") s.kind = "wp";
  S.sites.push({ id: s.host, name: s.name, host: s.host, kind: s.kind, search: s.search, on: true });
  renderSites(); saveState();
  $("#sin").value = ""; $("#sugg").innerHTML = ""; $("#siteadd").hidden = true;
  toast("added " + s.name);
  if (S.terms.length) search();
}
async function probeSearch(host) {
  for (const p of [`https://${host}/?s={q}`, `https://www.${host}/?s={q}`, `https://${host}/search?q={q}`, `https://${host}/search/?q={q}`, `https://www.${host}/search?q={q}`]) {
    const r = await fetchPage(p.replace("{q}", "soup"));
    if (r.status === 200 && parseResults(r.text, r.url || p, "wp").length >= 3) return p;
  }
  return null;
}

// ── parsing ───────────────────────────────────────────────────────────────────
function decode(s) { const t = document.createElement("textarea"); t.innerHTML = s; return t.value; }
const absUrl = (h, base) => { try { return new URL(h, base).href; } catch { return null; } };

function parseResults(html, base, kind) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const out = [], seen = new Set();
  const push = (a, title, img) => {
    const url = absUrl(a.getAttribute("href"), base);
    title = (title || "").replace(/\s+/g, " ").trim();
    if (!url || !title || title.length < 3 || seen.has(url)) return;
    seen.add(url); out.push({ url, title, img: img || "" });
  };
  const imgOf = el => {
    const im = el && el.querySelector("img"); if (!im) return "";
    const s = im.getAttribute("src") || im.getAttribute("data-src") || "";
    const ss = im.getAttribute("srcset") || im.getAttribute("data-srcset") || "";
    return absUrl(s.startsWith("data:") ? (ss.split(" ")[0] || "") : (s || ss.split(" ")[0]), base) || "";
  };
  if (kind === "nyt") {
    doc.querySelectorAll('a[href*="/recipes/"]').forEach(a => {
      if (!/\/recipes\/\d+/.test(a.getAttribute("href"))) return;
      const card = a.closest("article, li, div[class*=card]") || a;
      const h = card.querySelector("h2,h3,h4") || a;
      push(a, h.textContent, imgOf(card));
    });
    return out;
  }
  // WordPress-ish and everything else: headings that hold a link, inside a post/article
  doc.querySelectorAll("article h1 a, article h2 a, article h3 a, .wp-block-post h2 a, .wp-block-post-title a, .entry-title a, .post-title a, h2.title a, .card h3 a, .card h2 a").forEach(a => {
    if (a.closest("nav, header, footer, .mega-nav, .menu")) return;
    push(a, a.textContent, imgOf(a.closest("article, .wp-block-post, li, .card") || a.parentElement));
  });
  if (out.length < 3) {   // JSON-LD item lists
    doc.querySelectorAll('script[type="application/ld+json"]').forEach(sc => {
      try {
        const walk = n => { if (Array.isArray(n)) n.forEach(walk); else if (n && typeof n === "object") {
          if (n.itemListElement) [].concat(n.itemListElement).forEach(i => { const it = i.item || i; if (it.url) push({ getAttribute: () => it.url }, it.name || it.headline || "", ""); });
          Object.values(n).forEach(v => typeof v === "object" && walk(v)); } };
        walk(JSON.parse(sc.textContent));
      } catch { }
    });
  }
  return out;
}

// "“KORMA” SAUCE " -> "“Korma” sauce": sites shout their headings in CSS or in the text itself
function niceGroup(t) {
  t = decode(String(t)).replace(/\s+/g, " ").replace(/\s*\(?\boptional\)?\s*$/i, "").trim();   // the page's "optional" hint isn't part of the name
  if (t && t === t.toUpperCase()) t = t.toLowerCase().replace(/^\W*\w/, c => c.toUpperCase());
  return t;
}
function parseRecipe(html, url) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  let found = null;
  const walk = n => {
    if (found) return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== "object") return;
    const ty = [].concat(n["@type"] || []);
    if (ty.includes("Recipe")) { found = n; return; }
    Object.values(n).forEach(v => typeof v === "object" && walk(v));
  };
  doc.querySelectorAll('script[type="application/ld+json"]').forEach(sc => { try { walk(JSON.parse(sc.textContent)); } catch { } });
  if (!found) return null;
  const steps = [];
  const addStep = s => {
    if (typeof s === "string") steps.push(decode(s.replace(/<[^>]+>/g, "")).trim());
    else if (Array.isArray(s)) s.forEach(addStep);
    else if (s && s.itemListElement) addStep(s.itemListElement);
    else if (s && (s.text || s.name)) steps.push(decode(String(s.text || s.name).replace(/<[^>]+>/g, "")).trim());
  };
  addStep(found.recipeInstructions || []);
  const im = [].concat(found.image || [])[0];
  const ingredients = [].concat(found.recipeIngredient || []).map(x => decode(String(x)).replace(/\s+/g, " ").trim()).filter(Boolean);
  // a recipe in parts ("Korma sauce" / "For serving"): the page's own group headings, one per ingredient line.
  // Only trusted when they account for every line, so a half-read page never mislabels
  const groups = [];
  doc.querySelectorAll(".wprm-recipe-ingredient-group").forEach(g => {
    const nm = niceGroup((g.querySelector(".wprm-recipe-group-name") || {}).textContent || "");
    g.querySelectorAll(".wprm-recipe-ingredient").forEach(() => groups.push(nm));
  });
  return {
    url, name: decode(found.name || "Recipe"),
    groups: groups.length === ingredients.length && new Set(groups).size > 1 ? groups : [],
    img: absUrl(typeof im === "string" ? im : (im && im.url) || "", url) || "",
    ingredients,
    steps: steps.filter(Boolean),
    yield: [].concat(found.recipeYield || [])[0] || "",
    time: (found.totalTime || "").replace("PT", "").toLowerCase(),
  };
}

// ── search ────────────────────────────────────────────────────────────────────
// ── ingredient-list search ────────────────────────────────────────────────────
// A site's own search matches titles, so "tomato sauce" misses a shakshuka. Every result is opened,
// its ingredient list read and cached in S.index (kept in state, so repeat searches are instant).
const termRe = t => new RegExp("(^|[^a-z])" + t.trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+") + "(e?s)?([^a-z]|$)");
// close cousins count: a shakshuka's crushed tomatoes ARE tomato sauce for this purpose
const ALIAS = {
  "tomato sauce": ["crushed tomato", "canned tomato", "whole tomato", "diced tomato", "tomato puree", "tomato purée", "passata", "marinara", "tomatoes"],
  "tomato": ["tomatoes", "passata", "marinara"], "tomatoes": ["tomato"],
  "chickpea": ["garbanzo"], "garbanzo": ["chickpea"], "scallion": ["green onion", "spring onion"], "green onion": ["scallion"],
  "cilantro": ["coriander"], "eggplant": ["aubergine"], "aubergine": ["eggplant"], "zucchini": ["courgette"], "courgette": ["zucchini"],
  "bell pepper": ["capsicum", "red pepper", "green pepper"], "yogurt": ["yoghurt"], "arugula": ["rocket"],
};
const hits = (ings, terms) => ings && terms.every(t => { const k = t.trim().toLowerCase(), alts = [k, ...(ALIAS[k] || [])];
  return ings.some(l => { const s = l.toLowerCase(); return alts.some(a => termRe(a).test(s)); }); });
// meat-centered recipes are left out (the household is vegetarian): a meat/fish word in the title, or in any
// ingredient line that isn't just a stock/sauce/paste/plant-based stand-in
const MEAT = /\b(chickens?|schnitzels?|beef|pork|lamb|mutton|steaks?|bacon|sausages?|ham|turkey|duck|veal|brisket|meatballs?|meatloaf|burgers?|salmon|tuna|cod|shrimp|prawns?|fish|crab|lobster|scallops?|clams?|mussels?|oysters?|squid|calamari|halibut|trout|snapper|tilapia|sardines?|prosciutto|pancetta|chorizo|salami|pepperoni|carnitas|cutlets?|drumsticks?|wings?|sirloin|venison|rabbit|goose|liver|short ribs?|spare ?ribs?|ribs|meat|chuck|flank|tenderloin|loin|shanks?|oxtail|ribeye|poultry|pollo|carne|cerdo|chorizo|ground meat|mince|lardons?|guanciale|pastrami|kielbasa)\b/i;
const MEAT_OK = /\b(cauliflower|mushroom|eggplant|aubergine|tofu|vegan|vegetarian|veggie|veg|lentil|bean|chickpea|tempeh|seitan|jackfruit|vegetable|coconut|plant|carrot|celery|beet|cabbage|squash)\b/i;
const MEAT_MINOR = /\b(broth|stock|bouillon|sauce|paste|mushroom|coconut|vegan|veggie|plant|tofu|tempeh|seitan|jackfruit|bone broth|bouillon cubes?|base|flavou?red|anchov(y|ies)|worcestershire)\b|sauce/i;
const meatTitle = t => MEAT.test(t) && !MEAT_OK.test(t);
const meatIngs = ings => !!ings && ings.some(l => MEAT.test(l) && !MEAT_MINOR.test(l) && !/\b(celery|rib of)\b/i.test(l));
// ── taste profile: what Storm saves/loves/stars teaches the order; what is already kept is never shown again ──
const STOP = new Set("cup cups tablespoon tablespoons tbsp tsp teaspoon teaspoons ounce ounces oz pound pounds lb lbs gram grams large small medium fresh finely chopped diced sliced minced ground plus more for and the with into about divided taste freshly kosher salt black pepper optional cut inch pieces to or of a an in at as as needed pinch dash can cans package clove cloves whole red green white yellow extra virgin olive oil".split(" "));
const foodWords = lines => { const w = new Set(); lines.forEach(l => String(l).toLowerCase().replace(/\([^)]*\)/g, " ").split(/[^a-z]+/).forEach(x => { if (x.length > 2 && !STOP.has(x)) w.add(x.replace(/(es|s)$/, "")); })); return w; };
let profMemo = { key: "", p: null };
function profile() {
  const key = S.saved.length + ":" + S.saved.filter(r => r.loved).length + ":" + (S.links || []).length + ":" + ((rawCache.v && rawCache.at) || 0);
  if (profMemo.key === key) return profMemo.p;
  const wt = {}, known = new Set(), names = new Set();
  const learn = (words, w) => words.forEach(x => wt[x] = (wt[x] || 0) + w);
  S.saved.forEach(r => { known.add(normUrl(r.url)); names.add(r.name.trim().toLowerCase()); learn(foodWords(r.ingredients || []), r.loved ? 3 : 1); });
  (S.links || []).forEach(l => { names.add(l.name.trim().toLowerCase()); if (l.url) known.add(l.url); });
  if (rawCache.v) {
    const nm = {}; (rawCache.v.ingredients.ingredients || []).forEach(i => nm[i.id] = i.name);
    const star = new Set((S.links || []).filter(l => l.stars && l.stars.length).map(l => l.name.trim().toLowerCase()));
    (rawCache.v.recipes.recipes || []).forEach(r => learn(foodWords((r.ingredients && r.ingredients.length ? r.ingredients : r.last_ingredients || []).map(l => nm[l.ingredient_id] || "")), star.has(r.name.trim().toLowerCase()) ? 2 : 1));
  }
  const p = { wt: Object.fromEntries(Object.entries(wt).map(([k, v]) => [k, Math.log(1 + v)])), known, names };
  profMemo = { key, p };
  return p;
}
const taste = (x, ings, p) => {   // how well a not-yet-saved recipe fits what Storm likes (0 = unknown)
  if (!ings) return 0;
  const w = foodWords(ings.concat(x.title)); let s = 0; w.forEach(k => s += p.wt[k] || 0);
  return w.size ? s / Math.sqrt(w.size) : 0;
};
const alreadyHave = (x, p) => p.known.has(normUrl(x.url)) || p.names.has(x.title.trim().toLowerCase());
function quickIngredients(html) {   // regex pass over the JSON-LD blocks: far cheaper than DOMParser on a 500 KB page
  const re = /<script[^>]*ld\+json[^>]*>([\s\S]*?)<\/script>/gi; let m;
  while ((m = re.exec(html))) {
    try {
      let found = null;
      const walk = n => { if (found) return; if (Array.isArray(n)) return n.forEach(walk); if (!n || typeof n !== "object") return;
        if ([].concat(n["@type"] || []).includes("Recipe")) { found = n; return; } Object.values(n).forEach(v => typeof v === "object" && walk(v)); };
      walk(JSON.parse(m[1]));
      if (found) return [].concat(found.recipeIngredient || []).map(x => decode(String(x)).replace(/\s+/g, " ").trim()).filter(Boolean);
    } catch { }
  }
  return null;
}
async function scanSite(s, gen) {
  const list = S.results[s.id] || [];
  s.scanned = 0; s.noIng = false; s.scanning = true;
  let tried = 0, failed = 0, next = 0;
  const worker = async () => {
    while (gen === S.gen && !s.noIng) {
      const x = list[next++]; if (!x) return;
      if (S.index[x.url] === undefined) {
        const r = await fetchPage(x.url).catch(() => ({ status: 0 }));
        if (gen !== S.gen) return;
        const ings = r.status === 200 ? quickIngredients(r.text) : null;
        tried++;
        if (ings) S.index[x.url] = { t: x.title, i: ings };
        else { failed++; if (tried <= 4 && failed === tried && tried === 4) { s.noIng = true; break; } }
      }
      s.scanned++;
      if (s.scanned % 4 === 0) showSite(s);
    }
  };
  await Promise.all(Array.from({ length: AND ? 3 : 16 }, worker));
  if (gen !== S.gen) return;
  s.scanning = false; showSite(s); saveState();
}
// own recipes (Meal Planner) searched by ingredient: instant
async function ownMatches(terms) {
  const raw = await mealRaw(); if (!raw) return [];
  const name = {}; (raw.ingredients.ingredients || []).forEach(i => name[i.id] = i.name);
  return (raw.recipes.recipes || []).map(r => {
    const lines = (r.ingredients && r.ingredients.length ? r.ingredients : r.last_ingredients || []).map(l => name[l.ingredient_id] || "");
    return { r, lines };
  }).filter(o => hits(o.lines.concat(o.r.name), terms)).map(o => o.r.name);
}

// A site's search matches titles, so "tomato sauce" never finds a shakshuka. So the search also asks for the DISHES
// built on the ingredient (a built-in list + your own saved/Meal Planner recipes that use it); each one is then read
// for the ingredient like any other result, and the ones that really have it float up.
const DISHES = {
  "tomato": ["shakshuka", "eggplant parmesan", "chana masala", "tomato soup", "pasta al pomodoro", "stuffed peppers", "ratatouille", "menemen"],
  "chickpea": ["chana masala", "falafel", "hummus", "chickpea stew", "chickpea curry"],
  "lentil": ["dal", "mujadara", "lentil soup", "lentil curry", "kitchari"],
  "eggplant": ["baba ghanoush", "eggplant parmesan", "moussaka", "miso eggplant", "ratatouille"],
  "spinach": ["saag paneer", "spanakopita", "palak paneer", "spinach pie", "creamed spinach"],
  "potato": ["aloo gobi", "gratin", "potato leek soup", "tortilla espanola", "gnocchi"],
  "cauliflower": ["roasted cauliflower", "cauliflower curry", "aloo gobi", "cauliflower soup"],
  "mushroom": ["mushroom stroganoff", "mushroom risotto", "mushroom soup", "mushroom pasta"],
  "rice": ["fried rice", "risotto", "biryani", "rice pilaf", "kimchi fried rice"],
  "bean": ["chili", "enchiladas", "bean soup", "refried beans", "bean burrito"],
  "tofu": ["mapo tofu", "tofu scramble", "tofu curry", "crispy tofu"],
  "feta": ["spanakopita", "watermelon feta salad", "baked feta pasta", "shakshuka"],
  "zucchini": ["zucchini fritters", "zucchini bread", "zucchini pasta", "stuffed zucchini"],
  "sweet potato": ["sweet potato tacos", "sweet potato curry", "sweet potato soup", "roasted sweet potato"],
  "coconut milk": ["curry", "coconut soup", "dal", "laksa"],
  "egg": ["shakshuka", "frittata", "egg fried rice", "quiche", "tortilla espanola"],
  "cheese": ["mac and cheese", "quesadilla", "grilled cheese", "cheese souffle"],
  "pasta": ["pasta al pomodoro", "pasta with greens", "baked ziti", "cacio e pepe"],
  "kale": ["kale salad", "kale soup", "sauteed kale", "kale pasta"],
  "pepper": ["stuffed peppers", "romesco", "shakshuka", "pepper stew"],
  "onion": ["french onion soup", "caramelized onion tart", "onion pie"],
  "cabbage": ["cabbage rolls", "cabbage soup", "braised cabbage", "slaw"],
  "squash": ["butternut squash soup", "stuffed squash", "squash risotto", "roasted squash"],
};
function hintDishes(terms) {
  const out = new Set();
  terms.forEach(t => {
    const w = t.toLowerCase();
    Object.keys(DISHES).forEach(k => { if (w.includes(k) || k.includes(w)) DISHES[k].forEach(d => out.add(d)); });
  });
  // dishes Storm already likes that use the ingredient (saved here, or in the Meal Planner)
  S.saved.filter(r => hits(r.ingredients || [], terms)).slice(0, 3).forEach(r => out.add(r.name.toLowerCase()));
  if (rawCache.v) {
    const nm = {}; (rawCache.v.ingredients.ingredients || []).forEach(i => nm[i.id] = i.name);
    (rawCache.v.recipes.recipes || []).filter(r => (r.ingredients && r.ingredients.length ? r.ingredients : r.last_ingredients || []).some(l => hits([nm[l.ingredient_id] || ""], terms)) && r.name.length > 4)
      .slice(0, 3).forEach(r => out.add(r.name.toLowerCase()));
  }
  return [...out].filter(d => !terms.includes(d)).slice(0, 8);
}
async function pullHints(s, terms) {
  const got = S.results[s.id] || (S.results[s.id] = []), seen = new Set(got.map(x => x.url));
  await Promise.all(hintDishes(terms).map(async d => {
    const r = await fetchPage(pageUrl(s, d, 1)).catch(() => null);
    if (!r || r.status !== 200) return;
    parseResults(r.text, r.url || s.search, s.kind).filter(x => !seen.has(x.url)).slice(0, 8)
      .forEach(x => { seen.add(x.url); x.hint = d; got.push(x); });
  }));
}
const PAGES_FIRST = 4;   // pages pulled per site on a search; "more" pulls the next batch
function pageUrl(s, q, n) {
  let u = s.search.replace("{q}", encodeURIComponent(q));
  if (n < 2) return u;
  if (s.kind === "wp" && /[?&]s=/.test(u)) { const m = u.match(/^(https?:\/\/[^/]+)\/?\?(.*)$/); if (m) return `${m[1]}/page/${n}/?${m[2]}`; }
  return u + (u.includes("?") ? "&" : "?") + "page=" + n;
}
// pull pages [from, from+count) for one site; stops at the first empty/repeat page
async function pullPages(s, q, from, count) {
  const got = S.results[s.id] || (S.results[s.id] = []), seen = new Set(got.map(x => x.url));
  let status = 200, more = true;
  for (let n = from; n < from + count; n++) {
    const r = await fetchPage(pageUrl(s, q, n));
    if (r.status !== 200) { status = n === 1 ? r.status : 200; more = false; break; }
    const fresh = parseResults(r.text, r.url || s.search, s.kind).filter(x => !seen.has(x.url));
    if (!fresh.length) { more = false; break; }
    fresh.forEach(x => { seen.add(x.url); got.push(x); });
  }
  s.nextPage = from + count; s.more = more;
  return status;
}
function showSite(s) {
  const el = document.getElementById("r-" + CSS.escape(s.id)); if (!el) return;
  const res = S.results[s.id] || [];
  el.className = "";
  if (!res.length) { el.innerHTML = `<div class="msg">no recipes</div>`; return; }
  const terms = S.terms, ok = [], rest = [], sc = {}, isMeat = new Set(); let have = 0;
  const p = profile();
  res.forEach((x, i) => {
    const e = S.index[x.url];
    if (alreadyHave(x, p)) { have++; return; }
    const meaty = meatTitle(x.title) || (e && meatIngs(e.i));
    if (meaty) isMeat.add(i);
    sc[i] = taste(x, e && e.i, p) + (x.hint ? 3 : 0) - (meaty ? 4 : 0);   // a dish built on the ingredient outranks a mere title match; meat sits lower
    (e && hits(e.i, terms) ? ok : rest).push(i);
  });
  ok.sort((a, b) => sc[b] - sc[a]);          // best fit for Storm's taste first
  rest.sort((a, b) => isMeat.has(a) - isMeat.has(b));   // stable: search order, meat after
  const top = new Set(ok.filter(i => !isMeat.has(i)).slice(0, 3).filter(i => sc[i] > 0));
  const meat = [...isMeat];
  const line = s.noIng ? `<div class="msg">can't read ${esc(s.name)}'s ingredient lists from here${/nytimes/.test(s.host) ? " (NYT needs the signed-in phone app)" : ""} — title matches only</div>`
    : `<div class="msg">✓ ${ok.length} with it in the ingredients · ${s.scanning ? "checking " + s.scanned + "/" + res.length + "…" : "checked " + res.length}${meat.length ? " · " + meat.length + " meat (ranked lower)" : ""}${have ? " · " + have + " already yours hidden" : ""}</div>`;
  el.innerHTML = line + ok.map(i => card(res[i], s.id, i, true, top.has(i), isMeat.has(i))).join("") + rest.map(i => card(res[i], s.id, i, false, false, isMeat.has(i))).join("")
    + (s.more ? `<button class="more" data-more="${esc(s.id)}" title="More">⋯ ${res.length}</button>` : "");
}
async function search() {
  if (!S.terms.length) return;
  showTab("search");
  const gen = ++S.gen, q = S.terms.join(" ");
  const on = S.sites.filter(s => s.on);
  $("#results").innerHTML = `<div id="own"></div>` + on.map(s => `<h3 class="sh">${esc(s.name)}</h3><div id="r-${CSS.escape(s.id)}" class="msg">…</div>`).join("") || `<div class="msg">no sites on</div>`;
  ownMatches(S.terms).then(names => { const o = $("#own"); if (o && gen === S.gen && names.length) o.innerHTML = `<h3 class="sh">🍽 Your recipes</h3>` + names.map(n => `<div class="own">✓ ${esc(n)}</div>`).join(""); });
  await Promise.all(on.map(async s => {
    const el = document.getElementById("r-" + CSS.escape(s.id));
    S.results[s.id] = []; s.q = q;
    let st = await pullPages(s, q, 1, PAGES_FIRST);
    if (st !== 200) { el.innerHTML = `<div class="msg">${st === 0 ? "offline" : "blocked (" + st + ")"}</div>`; return; }
    if (!S.results[s.id].length && S.terms.length > 1) {   // several ingredients can narrow to nothing: say so, and try the first alone
      el.innerHTML = `<div class="msg">nothing for all of them — trying “${esc(S.terms[0])}”</div>`;
      s.q = S.terms[0]; await pullPages(s, s.q, 1, PAGES_FIRST);
    }
    if (gen === S.gen) await pullHints(s, S.terms);
    showSite(s);          // anything already in the index shows its ✓ at once
    scanSite(s, gen);     // the rest are read in the background, hits float up as they land
  }));
}
function card(x, sid, i, hit, pick, meat) {
  const saved = S.saved.some(r => r.url === x.url);
  return `<div class="card${saved ? " saved" : ""}${meat ? " meat" : ""}" data-s="${esc(sid)}" data-i="${i}">${x.img ? `<img loading="lazy" src="${esc(x.img)}">` : `<div class="ph"></div>`}<div class="t"><div>${meat ? "🥩 " : ""}${pick ? "✨ " : ""}${hit ? "✓ " : ""}${esc(x.title)}</div></div></div>`;
}
$("#results").onclick = async e => {
  const mb = e.target.closest("[data-more]");
  if (mb) { const s = S.sites.find(x => x.id === mb.dataset.more); mb.textContent = "…"; await pullPages(s, s.q, s.nextPage, PAGES_FIRST); showSite(s); return scanSite(s, S.gen); }
  const c = e.target.closest(".card"); if (!c) return;
  if (c.dataset.s === "saved") return openRecipe(S.saved[+c.dataset.i].url, S.saved[+c.dataset.i]);
  const x = S.results[c.dataset.s][+c.dataset.i];
  openRecipe(x.url, null, x);
};

// ── detail (right pane; full-screen on a phone) ───────────────────────────────
async function openRecipe(url, have, hint) {
  $("#right").hidden = false;
  const d = $("#detail");
  d.innerHTML = `<div class="bar"><button id="back" title="Back">←</button></div><div class="msg">…</div>`;
  $("#back").onclick = closeDetail;
  let rec = have;
  if (!rec) {
    const r = await fetchPage(url);
    rec = r.status === 200 ? parseRecipe(r.text, url) : null;
  }
  if (!rec) {
    d.innerHTML = `<div class="bar"><button id="back" title="Back">←</button><button id="ext" title="Open the site">↗</button>${AND && /nytimes/.test(url) ? `<button id="sign" title="Sign in to NYT">👤</button>` : ""}</div>
      <h2>${esc(hint?.title || url)}</h2><div class="msg">The site wouldn't hand over the recipe from here${/nytimes/.test(url) ? " — sign in to NYT (👤), then try again" : ""}.</div>`;
    $("#back").onclick = closeDetail; $("#ext").onclick = () => openOut(url);
    if ($("#sign")) $("#sign").onclick = () => AND.signIn();
    return;
  }
  S.open = rec; drawDetail();
}
// a video recipe's written source (or the linked page that couldn't be read), one tap away
function pageLink(rec) {
  const u = rec.recipeFrom || rec.pageMissed;
  if (!/^https?:/.test(u || "")) return "";
  return ` · <a id="from" href="${esc(u)}">↗&nbsp;${esc(new URL(u).host.replace(/^www\./, ""))}${rec.recipeFrom ? "" : " (not read)"}</a>`;
}
function drawDetail() {
  const rec = S.open, sv = S.saved.find(r => r.url === rec.url), saved = !!sv, loved = !!(sv && sv.loved);
  $("#detail").innerHTML = `
    <div class="bar"><button id="back" title="Back">←</button>
      <button id="plus" class="${saved ? "on" : ""}" title="${saved ? "Saved" : "Save"}">${saved ? "✓" : "＋"}</button>
      <button id="heart" class="${loved ? "on" : ""}" title="Love">${loved ? "♥︎" : "♡"}</button>
      <button id="meals" title="Send to Meal Planner">🍽</button>
      ${saved ? `<button id="star" class="${(mealOf(rec) || {}).stars?.length ? "on" : ""}" title="Star">★</button><button id="del" title="Delete everywhere">🗑</button>` : ""}
      ${saved && !libOf(rec.url) ? `<button id="part" class="${sv.component ? "on" : ""}" title="Component">${sv.component ? kindIcon(sv.component) : "🥣"}</button>` : ""}
      ${rec.video ? `<button id="words" title="What was said">📜</button>` : ""}
      ${/^https?:/.test(rec.url) ? `<button id="ext" title="Open the site">↗</button>` : ""}</div>
    ${rec.img ? `<img class="hero" src="${esc(rec.img)}">` : ""}
    <h2>${esc(rec.name)}</h2>
    <div class="meta">${byDot(sv || {})}${esc([rec.yield && "serves " + rec.yield, rec.time, srcOf(rec), rec.videoLength].filter(Boolean).join(" · "))}${pageLink(rec)}</div>
    ${rec.tip ? `<p class="tip">${esc(rec.tip)}</p>` : ""}
    <ul>${rec.ingredients.map((i, k) => ((rec.groups || [])[k] && rec.groups[k] !== rec.groups[k - 1] ? `<li class="grp">${esc(rec.groups[k])}</li>` : "") + `<li>${esc(i)}</li>`).join("")}</ul>
    <ol>${rec.steps.map((i, k) => `<li>${esc(i)}${(rec.tips || [])[k] ? `<div class="steptip">${esc(rec.tips[k])}</div>` : ""}</li>`).join("")}</ol>
    <div id="said" hidden></div>`;
  $("#back").onclick = closeDetail;
  if ($("#from")) $("#from").onclick = e => { e.preventDefault(); openOut(rec.recipeFrom || rec.pageMissed); };
  if ($("#words")) $("#words").onclick = async () => {
    const box = $("#said"); box.hidden = !box.hidden; $("#words").classList.toggle("on", !box.hidden);
    if (box.hidden || box.textContent) return;
    box.textContent = "…";
    try {
      const r = await call("/api/transcript/" + rec.videoId); if (!r.ok) throw 0;
      const o = await r.json(); box.textContent = (o.text || "(nothing spoken — the recipe came from the description)").replace(/\n/g, " ");
    } catch { box.textContent = "Couldn't get it from jorm."; }
    box.scrollIntoView({ block: "nearest" });
  };
  if ($("#ext")) $("#ext").onclick = () => openOut(rec.url);
  if ($("#part")) $("#part").onclick = () => {          // file a saved recipe on the components shelf
    if ($("#detail .starpick")) return $("#detail .starpick").remove();
    const cur = sv.component || "", pop = document.createElement("div");
    pop.className = "starpick";
    pop.innerHTML = KINDS.map(([k, ic, label]) => `<button data-k="${k}" title="${label}" class="${k === (cur || guessKind(sv.name)) ? "on" : ""}">${ic}</button>`).join("");
    $("#part").after(pop);
    pop.onclick = e => {
      const b = e.target.closest("button"); if (!b) return;
      const set = k => { if (k) sv.component = rec.component = k; else { delete sv.component; delete rec.component; } saveState(); renderSaved(); if (S.open) drawDetail(); };
      if (b.dataset.k === cur) { set(""); undoToast("Taken off the components shelf", () => set(cur)); }
      else { set(b.dataset.k); toast("On the components shelf"); }
    };
  };
  $("#plus").onclick = () => {                      // ＋ saves, ✓ un-saves (and forgets the love)
    const i = S.saved.findIndex(r => r.url === rec.url);
    if (i >= 0) {
      const [gone] = S.saved.splice(i, 1);
      undoToast(`${gone.name} unsaved`, () => { S.saved.splice(Math.min(i, S.saved.length), 0, gone); saveState(); renderSaved(); if (S.open && S.open.url === gone.url) drawDetail(); });
    } else keep(rec);
    saveState(); drawDetail(); renderSaved();
  };
  $("#heart").onclick = () => {                     // ♥ = loved; loving an unsaved recipe saves it too
    let s = S.saved.find(r => r.url === rec.url);
    if (!s) { keep(rec); s = rec; }
    s.loved = !s.loved; rec.loved = s.loved;
    saveState(); drawDetail(); renderSaved();
  };
  if ($("#star")) $("#star").onclick = () => {
    const have = (mealOf(rec) || {}).stars || [];
    const pop = document.createElement("div");
    pop.className = "starpick";
    pop.innerHTML = Object.entries(MEAL_ICONS).map(([m, ic]) => `<button data-m="${m}" title="${m}" class="${have.includes(m) ? "on" : ""}">${ic}</button>`).join("");
    $("#star").after(pop);
    pop.onclick = async (e) => {
      const b = e.target.closest("button"); if (!b) return;
      const next = have.includes(b.dataset.m) ? have.filter(m => m !== b.dataset.m) : [...have, b.dataset.m];
      await mealOp({ op: "stars", url: rec.url, name: rec.name, meals: next });
      const l = mealOf(rec); if (l) l.stars = next;           // shown at once; Meal Planner confirms on its next look
      pop.remove(); drawDetail();
      toast(next.length ? "Starred" : "Star removed");
    };
  };
  if ($("#del")) $("#del").onclick = async () => {
    const i = S.saved.findIndex(r => r.url === rec.url), [gone] = S.saved.splice(i, 1);
    saveState(); closeDetail(); renderSaved();
    await mealOp({ op: "delete", url: gone.url, name: gone.name });
    undoToast(`${gone.name} deleted`, async () => {
      S.saved.splice(Math.min(i, S.saved.length), 0, gone);       // same record back (inMeals stays on, nothing is re-sent)
      saveState(); renderSaved();
      await mealOp({ op: "restore", url: gone.url, name: gone.name });
      syncLinks();
    });
  };
  $("#meals").onclick = async () => {
    const r = await toMeals(recipeText(rec), rec.name);
    toast(r && r.ok ? "Sent to Meal Planner" : "Couldn't send");
  };
}
// Saving a recipe also files it in the Meal Planner, once (`inMeals` stays on the saved copy, so
// un-hearting and re-hearting never sends a second one).
function keep(rec) {
  rec.by = rec.by || WHO;
  S.saved.unshift(rec);
  if (rec.inMeals) return;
  toMeals(recipeText(rec), rec.name).then(r => {
    if (!r || !r.ok) return;
    rec.inMeals = true; (S.saved.find(x => x.url === rec.url) || {}).inMeals = true;
    saveState(); toast("Saved · added to Meal Planner");
  }).catch(() => {});
}
// the Meal Planner's note format: name on top, one ingredient per line, then the method
function recipeText(r) {
  // a part's name goes in as a bare line between the bulleted ones: Meals reads that as a sub-heading
  const lines = r.ingredients.map((i, k) => ((r.groups || [])[k] && r.groups[k] !== r.groups[k - 1] ? r.groups[k] + "\n" : "") + "* " + i);
  const method = r.steps.map((x, k) => x + ((r.tips || [])[k] ? "\n    Tip: " + r.tips[k] : ""));
  const from = r.recipeFrom ? "Recipe from " + r.recipeFrom + "\n" : "";      // the last link is the one Meals keeps
  return `${r.name}\n${lines.join("\n")}\n\nMethod\n${method.join("\n")}${/^https?:/.test(r.url) ? "\n\n" + from + r.url : ""}`;
}
function closeDetail() { $("#right").hidden = true; S.open = null; }

function renderSaved() {
  let el = document.getElementById("savedbox");
  if (!el) { el = document.createElement("div"); el.id = "savedbox"; $("#left").appendChild(el); }
  $("#nsaved").textContent = S.saved.length || "";
  const order = S.saved.map((x, i) => i).sort((a, b) => (!!S.saved[b].loved) - (!!S.saved[a].loved));   // loved first; data-i stays the real index
  el.innerHTML = S.saved.length || (S.jobs || []).length ? `<h3 class="sh">🔖 Saved</h3>` + jobCards() + order.map(i => [S.saved[i], i]).map(([x, i]) =>
    `<div class="card" data-s="saved" data-i="${i}">${x.img ? `<img loading="lazy" src="${esc(x.img)}">` : `<div class="ph"></div>`}<div class="t"><div>${byDot(x)}${x.loved ? "♥︎ " : ""}${(mealOf(x) || {}).stars?.length ? "★ " : ""}${esc(x.name)}</div><small>${esc(srcOf(x))}</small></div></div>`).join("") : "";
  el.classList.toggle("tabhide", !$("#tab-v").classList.contains("on"));
  renderParts(); renderFollow();
  el.onclick = e => {
    if (e.target.dataset.drop) return dropJob(e.target.dataset.drop);
    const c = e.target.closest(".card:not(.job)"); if (c) openRecipe(S.saved[+c.dataset.i].url, S.saved[+c.dataset.i]);
  };
}

// a recipe shared in from another app (NYT Cooking, a browser…): the shell calls this with the link
window.shareIn = async function (text) {
  const m = String(text).match(/https?:\/\/[^\s]+/);
  if (!m) return toast("no link in that");
  const yt = String(text).match(YT); if (yt) return startVideo(yt[0]);
  const url = m[0];
  const r = await fetchPage(url);
  const rec = r.status === 200 ? parseRecipe(r.text, url) : null;
  if (!rec) return openRecipe(url, null, { title: url });
  if (!S.saved.some(x => x.url === rec.url)) { keep(rec); saveState(); renderSaved(); }
  $("#right").hidden = false; S.open = rec; drawDetail();
};

// ── connect Dropbox (phone only; the laptop reads the folder directly) ──
if (AND) {
  const btn = $("#dbx"), box = $("#dbxbox");
  const show = () => { btn.hidden = DBX.on(); if (DBX.on()) box.hidden = true; };
  btn.onclick = () => { box.hidden = !box.hidden; };
  $("#dbxopen").onclick = async () => AND.open(await DBX.authUrl());
  $("#dbxok").onclick = async () => {
    const code = $("#dbxin").value.trim(); if (!code) return;
    try { await DBX.finish(code); toast("Dropbox connected"); show(); syncLinks(); renderOften(); }
    catch (e) { toast("That code didn't work — open Dropbox again for a new one"); }
  };
  show();
}

// ── tabs: search / saved / components ─────────────────────────────────────────
function showTab(t) {
  if (t !== "saved" && t !== "parts" && t !== "follow") t = "search";
  [["#tab-s", "search"], ["#tab-v", "saved"], ["#tab-f", "follow"], ["#tab-p", "parts"]].forEach(([b, n]) => $(b).classList.toggle("on", t === n));
  ["#top", "#sites", "#dbxbox", "#siteadd", "#often", "#pair", "#results"].forEach(s => { const e = $(s); if (e) e.classList.toggle("tabhide", t !== "search"); });
  const sb = document.getElementById("savedbox"); if (sb) sb.classList.toggle("tabhide", t !== "saved");
  const pb = document.getElementById("partsbox"); if (pb) pb.classList.toggle("tabhide", t !== "parts");
  const fb = document.getElementById("followbox"); if (fb) fb.classList.toggle("tabhide", t !== "follow");
  $("#left").scrollTop = 0;
  try { localStorage.setItem("recipes.tab", t); } catch { }
}
$("#tab-s").onclick = () => showTab("search");
$("#tab-v").onclick = () => showTab("saved");
$("#tab-p").onclick = () => showTab("parts");
$("#tab-f").onclick = () => showTab("follow");
// scrolling the results = reading them: put the keyboard away
$("#left").addEventListener("scroll", () => { const a = document.activeElement; if (a && a.matches("input")) a.blur(); }, { passive: true });

// ── boot ──────────────────────────────────────────────────────────────────────
(async function () {
  const [pr, parts] = await Promise.all([fetch("pairings.json").then(r => r.json()).catch(() => ({})), fetch("components.json").then(r => r.json()).catch(() => [])]);
  P.list = parts;
  S.pairings = pr;
  await flush();
  const st = await fetchState();
  S.sites = DEFAULT_SITES;
  apply(st || await cachedState());
  if (st) cacheState();
  renderSites(); renderSaved();
  try { showTab(localStorage.getItem("recipes.tab")); } catch { showTab("search"); }
  listen();
  setInterval(() => { if (outbox.length) refresh(); }, 20000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  syncLinks(); setInterval(syncLinks, 30000);
  renderOften(); setInterval(renderOften, 300000);
  mealRaw();
  if (AND && AND.pendingShare) { const p = AND.pendingShare(); if (p) window.shareIn(p); }
})();
