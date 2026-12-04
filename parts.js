"use strict";
// The 🥣 tab: the salad and dressing blueprints, and the components shelf (starter library from
// components.json + anything saved with a `component` kind).

const KINDS = [["dressing", "🫙", "dressings"], ["sauce", "🥜", "creamy sauces"], ["herb", "🌿", "herb sauces"],
               ["pickle", "🥒", "pickles"], ["crunch", "🌰", "crunch"], ["base", "🌾", "bases"]];
const kindIcon = k => (KINDS.find(x => x[0] === k) || [, "🥣"])[1];
const guessKind = n => /vinaigrette|dressing/i.test(n) ? "dressing" : /pesto|chimichurri|zhoug|salsa verde/i.test(n) ? "herb"
  : /pickle/i.test(n) ? "pickle" : /crouton|crumb|crispy|granola|dukkah|sprinkle/i.test(n) ? "crunch" : /sauce|cream|dip|queso|aioli|hummus/i.test(n) ? "sauce" : "base";
const NOT_VEG = /anchov|bacon|fish sauce|oyster|worcestershire|beef|chicken/i;

// salad blueprint: key, icon, role, amount per person, the one rule, default choices, pairing taste that refills them
const SALAD = [
  ["base", "🥬", "Base", "2 cups", "dry leaves well", ["romaine", "little gem", "kale", "arugula", "spinach", "cabbage", "cucumber", "tomato", "farro", "quinoa", "rice"]],
  ["sweet", "🍯", "Sweet", "a handful", "fruit or roasted veg", ["apple", "pear", "dried cranberry", "roasted sweet potato", "orange", "date"], "sweet"],
  ["sour", "🍋", "Sharp", "a few bites", "wakes it up", ["pickled red onion", "tomato", "green apple", "capers", "lemon"], "sour"],
  ["salty", "🧂", "Rich", "30 g", "salty or creamy", ["feta", "parmesan", "olives", "avocado", "goat cheese"], "salty"],
  ["crunch", "🌰", "Crunch", "2 tbsp", "always one", ["toasted seeds", "walnuts", "almonds", "pistachios", "crispy chickpeas", "breadcrumbs", "radish"]],
  ["protein", "🫘", "Protein", "½ cup", "makes it a meal", ["chickpea", "lentil", "white bean", "tofu", "soft egg", "edamame", "tempeh", "black bean"]],
];
const SALAD_RULES = ["Salt the leaves lightly", "Dress at the last minute, toss by hand", "Massage kale with a little dressing first",
  "Dress grains and potatoes while warm", "Mix textures, and something warm with something cold"];
// dressing blueprint
const DRESS = [
  ["fat", "🫒", "Fat", "body", ["olive oil", "tahini", "soaked cashews", "Greek yogurt", "peanut butter", "neutral oil", "avocado"]],
  ["acid", "🍋", "Acid", "the edge", ["lemon juice", "lime juice", "sherry vinegar", "red wine vinegar", "rice vinegar", "apple cider vinegar", "balsamic vinegar"]],
  ["bind", "🥄", "Binder", "1 tsp", ["Dijon mustard", "white miso", "tahini", "honey"]],
  ["salt", "🧂", "Salt", "to taste", ["salt", "soy sauce", "capers"]],
  ["sweet", "🍯", "Sweet", "½ tsp, optional", ["honey", "maple syrup", "date syrup"]],
  ["aroma", "🧄", "Aroma", "any", ["shallot", "garlic", "ginger", "parsley", "dill", "basil", "lemon zest", "chili flakes"]],
];
const RATIOS = [["3:1", "delicate leaves"], ["2:1", "bitter or sturdy"], ["creamy", "thick base, thinned with water"]];
const DRESS_RULES = ["Salt goes into the acid first, then the fat", "Taste it on a leaf, not off a spoon",
  "Too sharp: more fat or a drop of sweet. Flat: salt, then acid", "Cashews: soak 4 h or boil 10 min, blend with the acid and water until it pours", "Keeps 5 days in a jar"];
const THICK = /tahini|cashew|yogurt|peanut|avocado/;

const P = { list: [], mode: "salad", ratio: "3:1", salad: {}, dress: { fat: "olive oil", acid: "lemon juice", bind: "Dijon mustard", salt: "salt" }, aroma: [] };

const savedParts = () => S.saved.filter(r => r.component);
function allParts() {
  const mine = savedParts(), have = new Set(mine.map(r => r.url));
  return mine.concat(P.list.filter(c => !have.has(c.url) && !S.saved.some(r => r.url === c.url)));
}
const libOf = url => P.list.find(c => c.url === url);
const stem = s => String(s).toLowerCase().replace(/(ies)$/, "y").replace(/s$/, "");
const saladPicks = () => Object.values(P.salad).flat();

function slotOptions(slot) {
  const [key, , , , , defaults, taste] = slot;
  let opts = defaults;
  if (taste) {
    const from = [...(P.salad.base || []), ...(P.salad.protein || [])].map(findPairing).filter(Boolean);
    const count = {};
    from.forEach(p => (p[taste] || []).filter(x => !NOT_VEG.test(x)).forEach(x => count[x] = (count[x] || 0) + 1));
    const paired = Object.keys(count).sort((a, b) => count[b] - count[a]);
    if (paired.length) opts = paired;
    P.both = P.both || {}; P.both[key] = new Set(paired.filter(x => count[x] > 1));
  }
  const extra = (P.salad[key] || []).filter(x => !opts.includes(x));   // a pick never disappears when the pairings change
  return extra.concat(opts);
}
function suggestDressings() {
  const picks = saladPicks().map(stem);
  if (!picks.length) return [];
  const grain = /farro|quinoa|rice|potato/.test(picks.join(" "));
  return allParts().filter(c => ["dressing", "sauce", "herb"].includes(c.component)).map(c => {
    const goes = (c.goes || []).map(stem);
    let s = goes.filter(g => picks.some(p => p === g || p.endsWith(" " + g))).length * 2;
    if (P.salad.sweet && (c.tastes || []).includes("sharp")) s += .5;
    if (P.salad.salty && (c.tastes || []).includes("bright")) s += .3;
    if (grain && (c.tastes || []).includes("herby")) s += .4;
    if (c.component === "dressing") s += .1;
    if (c.loved) s += .6;
    return [s, c];
  }).filter(x => x[0] >= 1).sort((a, b) => b[0] - a[0]).slice(0, 3).map(x => x[1]);
}

function dressingLines() {
  const d = P.dress, creamy = P.ratio === "creamy", lines = [];
  if (d.fat) lines.push(d.fat === "soaked cashews" ? "1/2 cup soaked cashews" : d.fat === "avocado" ? "1/2 avocado" : `${creamy ? "1/4 cup" : "3 tbsp"} ${d.fat}`);
  if (d.acid) lines.push(`${creamy ? "2 tbsp" : P.ratio === "2:1" ? "1 1/2 tbsp" : "1 tbsp"} ${d.acid}`);
  if (d.bind) lines.push(`1 tsp ${d.bind}`);
  if (d.salt) lines.push(d.salt === "salt" ? "1 pinch salt" : d.salt === "capers" ? "2 tsp capers" : `2 tsp ${d.salt}`);
  if (d.sweet) lines.push(`1/2 tsp ${d.sweet}`);
  const AMT = { shallot: "1/2 small shallot, minced", garlic: "1 clove garlic, grated", ginger: "2 tsp grated ginger", "chili flakes": "1/4 tsp chili flakes", "lemon zest": "1 tsp lemon zest" };
  P.aroma.forEach(a => lines.push(AMT[a] || `1 tbsp chopped ${a}`));
  if (creamy) lines.push("3 tbsp water");
  return lines;
}
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
function dressingName() {
  const d = P.dress, short = s => String(s || "").replace(/ juice| vinegar| oil|soaked |Greek /g, "").replace("cashews", "cashew").trim();
  return cap([short(d.acid), P.aroma[0], short(d.fat), P.ratio === "creamy" ? "sauce" : "vinaigrette"].filter(Boolean).join(" "));
}
function buildDressing() {
  const creamy = P.ratio === "creamy", name = dressingName();
  const steps = creamy ? [`Blend or whisk everything but the water until smooth.`, "Add the water a spoonful at a time until it pours."]
    : ["Stir the salt into the acid with the aromatics and binder.", "Whisk in the fat slowly until it thickens."];
  return { url: "component:mine-" + slug(dressingLines().join(" ")) + "-" + dressingLines().join("").length, name, component: creamy ? "sauce" : "dressing",
           ingredients: dressingLines(), steps, tip: "", yield: "", time: "" };
}

const chip = (row, v, on, extra = "") => `<button class="pp${on ? " on" : ""}${extra}" data-row="${row}" data-v="${esc(v)}">${esc(v)}</button>`;
const slotRow = (key, icon, role, amt, rule, chips) =>
  `<div class="slot"><div class="role" title="${esc(rule)}"><em>${icon}</em><div><b>${role}</b><small>${esc(amt)}</small></div></div><div class="picks" data-k="${P.mode}-${key}">${chips}</div></div>`;

function saladPrint() {
  const rows = SALAD.map(sl => {
    const [key, icon, role, amt, rule] = sl, on = P.salad[key] || [];
    const opts = slotOptions(sl);
    return slotRow(key, icon, role, amt, rule, opts.map(v => chip(key, v, on.includes(v), P.both && P.both[key] && P.both[key].has(v) ? " both" : "")).join(""));
  }).join("");
  const sug = suggestDressings();
  const dress = slotRow("dressing", "🫙", "Dressing", "1–2 tbsp a cup", "just enough to gloss the leaves",
    sug.length ? sug.map(c => `<button class="pp sug" data-open="${esc(c.url)}">${esc(c.name)}</button>`).join("")
      : `<span class="nope">${saladPicks().length ? "no close match — build one in 🫙" : "pick a base"}</span>`);
  const picks = saladPicks();
  return `<div class="print">${rows}${dress}</div>
    <div class="lineup"><span>${picks.length ? esc(picks.join(" · ")) : "tap to build a bowl"}</span>
      <button data-act="find" title="Search the sites for this"${picks.length ? "" : " disabled"}>⌕</button><button data-act="clear" title="Clear"${picks.length ? "" : " disabled"}>↺</button></div>
    <ul class="rules">${SALAD_RULES.map(r => `<li>${r}</li>`).join("")}</ul>`;
}
function dressPrint() {
  const ratio = slotRow("ratio", "⚖️", "Ratio", "fat : acid", "pick by what it goes on",
    RATIOS.map(([r, why]) => chip("ratio", r, P.ratio === r)).join("") + `<span class="nope">${RATIOS.find(r => r[0] === P.ratio)[1]}</span>`);
  const rows = DRESS.map(([key, icon, role, amt, opts]) => {
    const a = key === "fat" ? (P.ratio === "creamy" ? "¼ cup" : "3 parts") : key === "acid" ? (P.ratio === "creamy" ? "2 tbsp" : P.ratio === "2:1" ? "1½ parts" : "1 part") : amt;
    return slotRow(key, icon, role, a, amt, opts.map(v => chip(key, v, key === "aroma" ? P.aroma.includes(v) : P.dress[key] === v)).join(""));
  }).join("");
  const lines = dressingLines();
  return `<div class="print">${ratio}${rows}</div>
    <div class="lineup"><span><b>${esc(dressingName())}</b><br>${esc(lines.join(" · "))}</span>
      <button data-act="make" title="Save this dressing">＋</button></div>
    <ul class="rules">${DRESS_RULES.map(r => `<li>${r}</li>`).join("")}</ul>`;
}
function shelf() {
  const all = allParts();
  return KINDS.map(([k, icon, label]) => {
    const mine = all.filter(c => c.component === k);
    if (!mine.length) return "";
    const rank = c => c.loved ? 2 : S.saved.includes(c) ? 1 : 0;
    mine.sort((a, b) => rank(b) - rank(a));
    return `<h3 class="sh">${icon} ${label}</h3>` + mine.map(c =>
      `<div class="card${S.saved.includes(c) ? " saved" : ""}" data-open="${esc(c.url)}"><div class="ph k">${c.img ? `<img loading="lazy" src="${esc(c.img)}">` : icon}</div><div class="t"><div>${esc(c.name)}</div><small>${esc((c.tastes || []).join(", ") || srcOf(c))}</small></div></div>`).join("");
  }).join("");
}
function renderParts() {
  let el = document.getElementById("partsbox");
  if (!el) {
    el = document.createElement("div"); el.id = "partsbox"; el.className = "tabhide"; $("#left").appendChild(el);
    el.onclick = partsClick;
  }
  const html = `<div class="seg"><button data-mode="salad" class="${P.mode === "salad" ? "on" : ""}" title="Salad blueprint">🥗</button><button data-mode="dress" class="${P.mode === "dress" ? "on" : ""}" title="Dressing blueprint">🫙</button></div>`
    + (P.mode === "salad" ? saladPrint() : dressPrint()) + shelf();
  if (el.dataset.html === html) return;                    // the 30 s sync must not disturb anything
  const at = {}; el.querySelectorAll(".picks").forEach(p => at[p.dataset.k] = p.scrollLeft);
  el.innerHTML = html; el.dataset.html = html;
  el.querySelectorAll(".picks").forEach(p => p.scrollLeft = at[p.dataset.k] || 0);
}
function partsClick(e) {
  const t = e.target.closest("[data-mode],[data-row],[data-act],[data-open]"); if (!t) return;
  const d = t.dataset;
  if (d.open) { const c = allParts().find(x => x.url === d.open); if (c) openRecipe(c.url, S.saved.includes(c) ? c : { ...c }); return; }
  if (d.mode) P.mode = d.mode;
  else if (d.act === "clear") {
    const was = P.salad; P.salad = {};
    undoToast("Bowl cleared", () => { P.salad = was; renderParts(); });
  } else if (d.act === "find") {
    const terms = [...(P.salad.base || []).slice(0, 1), ...(P.salad.protein || []).slice(0, 1)];
    S.terms = []; (terms.length ? terms : saladPicks().slice(0, 2)).concat("salad").forEach(addTerm);
    search(); return;
  } else if (d.act === "make") {
    const rec = buildDressing();
    const have = S.saved.find(r => r.url === rec.url || r.name.toLowerCase() === rec.name.toLowerCase());
    if (!have) { keep(rec); saveState(); renderSaved(); }
    openRecipe(rec.url, have || rec); return;
  } else if (d.row === "ratio") P.ratio = d.v;
  else if (P.mode === "salad") {
    const cur = P.salad[d.row] || [], next = cur.includes(d.v) ? cur.filter(x => x !== d.v) : [...cur, d.v];
    if (next.length) P.salad[d.row] = next; else delete P.salad[d.row];
  } else if (d.row === "aroma") P.aroma = P.aroma.includes(d.v) ? P.aroma.filter(x => x !== d.v) : [...P.aroma, d.v];
  else {
    P.dress[d.row] = P.dress[d.row] === d.v ? "" : d.v;
    if (d.row === "fat" && P.dress.fat) P.ratio = THICK.test(P.dress.fat) ? "creamy" : P.ratio === "creamy" ? "3:1" : P.ratio;
  }
  renderParts();
}
