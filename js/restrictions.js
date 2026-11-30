// Calque des restrictions poids lourds (données OpenStreetMap via Overpass)
import { vehicle } from "./vehicle.js";
import { toast, esc } from "./util.js";

const SERVERS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const MIN_ZOOM = 11.5;

function parseLen(v) {
  if (!v) return null;
  v = v.trim().toLowerCase();
  let m = v.match(/^(\d+)\s*'\s*(?:(\d+)\s*")?$/);
  if (m) return +m[1] * 0.3048 + (+m[2] || 0) * 0.0254;
  m = v.match(/^(\d+(?:[.,]\d+)?)\s*(m|cm)?$/);
  if (!m) return null;
  let x = parseFloat(m[1].replace(",", "."));
  if (m[2] === "cm") x /= 100;
  return x;
}
function parseWeight(v) {
  if (!v) return null;
  v = v.trim().toLowerCase();
  const m = v.match(/^(\d+(?:[.,]\d+)?)\s*(t|kg|st|lbs)?$/);
  if (!m) return null;
  let x = parseFloat(m[1].replace(",", "."));
  if (m[2] === "kg") x /= 1000; else if (m[2] === "lbs") x *= 0.000453592; else if (m[2] === "st") x *= 0.907185;
  return x;
}
const f2 = (x, u) => `${x.toFixed(x < 10 && x % 1 ? 2 : 1).replace(/\.?0+$/, "").replace(".", ",")} ${u}`;

/* ---------- restrictions conditionnelles OSM : « valeur @ (condition) ; valeur @ condition … » ---------- */
const DAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LOCAL = /^(destination|delivery|customers|residents?)$/i; // desserte / livraison : concerne aussi un PL qui livre

/** Découpe une valeur :conditional en règles {value, cond} (les « ; » entre parenthèses ne séparent pas) */
export function parseConditional(s) {
  const rules = [];
  let depth = 0, cur = "";
  for (const ch of String(s || "") + ";") {
    if (ch === "(") depth++; else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === ";" && depth === 0) {
      const m = cur.match(/^\s*([^@]+?)\s*@\s*(.+?)\s*$/);
      if (m) rules.push({ value: m[1].trim().toLowerCase(), cond: m[2].replace(/^\((.*)\)$/s, "$1").trim() });
      cur = "";
    } else cur += ch;
  }
  return rules;
}

function inDays(spec, day) { // "Mo-Fr", "Sa,Su,PH"
  return spec.split(",").some((p) => {
    const [a, b] = p.trim().split("-").map((x) => DAYS.indexOf(x));
    if (a < 0) return false;
    if (b == null || b < 0) return a === day;
    return a <= b ? day >= a && day <= b : day >= a || day <= b;
  });
}
function inMonths(spec, mo) { // "May-Aug", "Oct-Mar", "Jan,Feb"
  return spec.split(",").some((p) => {
    const [a, b] = p.trim().split("-").map((x) => MONTHS.indexOf(x));
    if (a < 0) return false;
    if (b == null || b < 0) return a === mo;
    return a <= b ? mo >= a && mo <= b : mo >= a || mo <= b;
  });
}
const DAYS_RE = "(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?(?:,(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?)*";
const MONTHS_RE = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)(?:-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec))?(?:,(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)(?:-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec))?)*";
const TIMES_RE = "\\d{1,2}:\\d{2}\\s*-\\s*\\d{1,2}:\\d{2}(?:\\s*,\\s*\\d{1,2}:\\d{2}\\s*-\\s*\\d{1,2}:\\d{2})*";
const RULE_RE = new RegExp(`^(?:(${MONTHS_RE})\\s+)?(?:(${DAYS_RE})\\s*)?(${TIMES_RE})?$`);

/** Sous-ensemble de la syntaxe opening_hours (mois, jours, plages horaires, plage de dates). null = non compris */
function timeActive(spec, now) {
  // plage de dates « 2026 Jun 22-2026 Jun 28 »
  const dm = spec.match(/^(\d{4}) (\w{3}) (\d{1,2})\s*-\s*(\d{4}) (\w{3}) (\d{1,2})$/);
  if (dm) {
    const a = new Date(+dm[1], MONTHS.indexOf(dm[2]), +dm[3]), b = new Date(+dm[4], MONTHS.indexOf(dm[5]), +dm[6] + 1);
    return now >= a && now < b;
  }
  // plusieurs règles : « Tu 08:00-13:00, Fr 08:00-13:00 » ou « … ; … »
  const parts = spec.split(/\s*;\s*|,\s*(?=(?:Mo|Tu|We|Th|Fr|Sa|Su|PH|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b)/);
  let any = false;
  for (const p of parts) {
    const m = p.trim().match(RULE_RE);
    if (!m || !(m[1] || m[2] || m[3])) return null;
    const t = now.getHours() * 60 + now.getMinutes(), day = now.getDay(), mo = now.getMonth();
    if (m[1] && !inMonths(m[1], mo)) continue;
    if (!m[3]) { if (!m[2] || inDays(m[2], day)) any = true; continue; }
    for (const r of m[3].split(",")) {
      const [a, b] = r.split("-").map((x) => { const [h, mi] = x.trim().split(":").map(Number); return h * 60 + mi; });
      if (a <= b) { if (t >= a && t < b && (!m[2] || inDays(m[2], day))) any = true; }
      else if ((t >= a && (!m[2] || inDays(m[2], day))) || (t < b && (!m[2] || inDays(m[2], (day + 6) % 7)))) any = true; // passe minuit
    }
  }
  return any;
}

/**
 * Évalue une condition pour le véhicule : true / false / null (inconnue).
 * groups reçoit les catégories d'usagers citées (destination, delivery, agricultural…).
 */
function condActive(cond, v, now, groups) {
  let res = true;
  for (const raw of cond.split(/\s+AND\s+/i)) {
    const a = raw.trim().replace(/^\((.*)\)$/, "$1").trim();
    const m = a.match(/^(weight|weightrating|maxweight|axleload|height|width|length|wheels)\s*(>=|<=|>|<|=)\s*(\d+(?:[.,]\d+)?)\s*(t|m)?$/i);
    if (m) {
      const val = { weight: v.weight, weightrating: v.weight, maxweight: v.weight, axleload: v.axle, height: v.height, width: v.width, length: v.length, wheels: (v.axles || 5) * 2 }[m[1].toLowerCase()];
      const x = parseFloat(m[3].replace(",", "."));
      const ok = { ">": val > x, ">=": val >= x, "<": val < x, "<=": val <= x, "=": val === x }[m[2]];
      if (!ok) return false;
      continue;
    }
    // catégories d'usagers (« none @ (agricultural, destination, psv) », « delivery OR destination »)
    const g = a.split(/\s*,\s*|\s+OR\s+/i);
    if (g.every((x) => /^[a-z_]+$/i.test(x) && !/^(wet|snow|dry)$/i.test(x))) { g.forEach((x) => groups.add(x.toLowerCase())); res = res === false ? false : "group"; continue; }
    // « destination 06:00-11:00 » : catégorie + horaire (on garde la catégorie)
    const gm = a.match(/^([a-z_]+)\s+(.+)$/i);
    if (gm && LOCAL.test(gm[1]) && timeActive(gm[2], now) != null) { groups.add(gm[1].toLowerCase()); res = res === false ? false : "group"; continue; }
    const tm = timeActive(a, now);
    if (tm === false) return false;
    if (tm == null) res = null;
  }
  return res;
}

/**
 * Restrictions conditionnelles qui s'appliquent au véhicule.
 * Renvoie { hgv: valeur effective ou undefined, hgvWhy, limits: {clé: valeur|null}, local: Set(clés levées pour la desserte) }
 */
function conditionals(t, v, now) {
  const res = { hgv: undefined, hgvWhy: "", limits: {}, local: new Set() };
  // accès : hgv:conditional (tout type de condition), access/motor_vehicle:conditional (seulement si condition de gabarit/poids)
  for (const key of ["access:conditional", "vehicle:conditional", "motor_vehicle:conditional", "hgv:conditional"]) {
    if (!t[key]) continue;
    for (const r of parseConditional(t[key])) {
      const groups = new Set();
      const on = condActive(r.cond, v, now, groups);
      if (on !== true) continue; // false, inconnue ou catégorie d'usagers : ne concerne pas un PL en transit
      if (key !== "hgv:conditional" && !/weight|length|height|width|axleload/i.test(r.cond)) continue;
      res.hgv = r.value; res.hgvWhy = r.cond; // la dernière règle qui s'applique l'emporte
    }
  }
  // limites : maxweight:conditional=7.5 @ (Mo-Fr 07:00-19:00) ; maxweightrating:conditional=none @ destination
  for (const [key, val] of Object.entries(t)) {
    const km = key.match(/^(max(?:weight|weightrating|height|width|length|axleload)(?::hgv)?):conditional$/);
    if (!km) continue;
    for (const r of parseConditional(val)) {
      const groups = new Set();
      const on = condActive(r.cond, v, now, groups);
      const lifted = r.value === "none" || r.value === "no" || r.value === "unsigned";
      if (on === "group") {
        if (lifted && [...groups].some((x) => LOCAL.test(x))) res.local.add(km[1]); // levée pour la desserte
        continue;
      }
      if (on !== true) continue;
      res.limits[km[1]] = lifted ? null : r.value;
    }
  }
  return res;
}

const fmtCond = (c) => {
  const m = c.match(/^\(?\s*weight\s*>=?\s*(\d+(?:[.,]\d+)?)\s*t?\s*\)?$/i);
  return m ? ` > ${m[1].replace(".", ",")} t` : " (horaires)";
};

/**
 * Transforme les tags OSM en étiquette + niveau (block = interdit pour MON véhicule).
 * local = true : l'interdiction est levée pour la desserte / les livraisons (autorisé si on part ou arrive là).
 */
export function classify(t, now = new Date()) {
  const v = vehicle, out = [];
  let block = false;
  const cond = conditionals(t, v, now);
  const legacyLocal = Object.entries(t).some(([k, val]) => /^max(weight|weightrating)(:hgv)?:conditional$/.test(k) && /(none|no)\s*@\s*\(?[^)]*\b(destination|delivery)\b/i.test(val));
  const chk = (key, parse, limit, unit, name) => {
    const raw = key in cond.limits ? cond.limits[key] : t[key];
    const x = parse(raw);
    if (x == null) return;
    const local = cond.local.has(key) || (unit === "t" && legacyLocal && name.startsWith("Poids"));
    const b = x < limit;
    block ||= b;
    out.push({ txt: `${name} ${f2(x, unit)}${local ? " (sauf desserte)" : ""}`, b, local: b && local });
  };
  chk("maxheight", parseLen, v.height, "m", "Hauteur");
  chk("maxheight:physical", parseLen, v.height, "m", "Hauteur");
  chk("maxwidth", parseLen, v.width, "m", "Largeur");
  chk("maxlength", parseLen, v.length, "m", "Longueur");
  chk("maxweight", parseWeight, v.weight, "t", "Poids");
  chk("maxweightrating", parseWeight, v.weight, "t", "Poids");
  chk("maxweight:hgv", parseWeight, v.weight, "t", "Poids PL");
  chk("maxweightrating:hgv", parseWeight, v.weight, "t", "Poids PL");
  chk("maxaxleload", parseWeight, v.axle, "t", "Essieu");
  const hgv = cond.hgv !== undefined ? cond.hgv : t.hgv;
  const why = cond.hgv !== undefined ? fmtCond(cond.hgvWhy) : "";
  if (hgv === "no") { block = true; out.push({ txt: "Interdit PL" + why, b: true }); }
  else if (hgv === "destination" || hgv === "delivery") {
    // « sauf desserte » : transit interdit, autorisé seulement pour partir / arriver dans le secteur (local)
    block = true; out.push({ txt: (hgv === "destination" ? "PL : desserte locale" : "PL : livraisons") + why, b: true, local: true });
  }
  else if (hgv === "private" || hgv === "permissive") out.push({ txt: "PL : accès restreint", b: false });
  if (v.hazmat && (t.hazmat === "no" || t["hazmat:water"] === "no")) { block = true; out.push({ txt: "Interdit ADR", b: true }); }
  if (!out.length) return null;
  const blocking = out.filter((o) => o.b);
  return {
    label: out.map((o) => o.txt).join(" · "), reason: (blocking[0] || out[0]).txt,
    short: (blocking[0] || out[0]).txt.replace(/^(Hauteur|Largeur|Longueur|Poids PL|Poids|Essieu) /, "").replace(/ \(sauf desserte\)$/, ""),
    block, local: blocking.length > 0 && blocking.every((o) => o.local),
  };
}

function query(b) {
  const bb = `(${b.s.toFixed(4)},${b.w.toFixed(4)},${b.n.toFixed(4)},${b.e.toFixed(4)})`;
  return `[out:json][timeout:25];
(
 way["highway"]["maxheight"]${bb};
 way["highway"]["maxheight:physical"]${bb};
 way["highway"]["maxweight"]${bb};
 way["highway"]["maxweightrating"]${bb};
 way["highway"]["maxweight:hgv"]${bb};
 way["highway"]["maxweightrating:hgv"]${bb};
 way["highway"]["maxwidth"]${bb};
 way["highway"]["maxlength"]${bb};
 way["highway"]["maxaxleload"]${bb};
 way["highway"]["hgv"~"^(no|destination|delivery|private)$"]${bb};
 way["highway"]["hazmat"="no"]${bb};
 way["highway"]["hgv:conditional"]${bb};
 way["highway"]["maxweightrating:conditional"]${bb};
 way["highway"]["maxweight:conditional"]${bb};
 node["maxheight"]${bb};
);
out tags geom;`;
}

/** Interroge tous les serveurs Overpass EN MÊME TEMPS : le premier qui répond (avec des données à jour) gagne,
 *  les autres sont annulés. Délai total borné (les serveurs publics sont souvent saturés). */
export async function overpass(q, timeoutMs = 25000) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new Error("Pas de connexion réseau");
  const t0 = Date.now();
  try { return await overpassOnce(q, timeoutMs); }
  catch (e) {
    // refus rapides (serveurs saturés) : une seconde tentative s'il reste du temps
    const left = timeoutMs - (Date.now() - t0);
    if (left < 8000) throw e;
    await new Promise((r) => setTimeout(r, 2000));
    return overpassOnce(q, left - 2000);
  }
}

const MAX_AGE = 3 * 86400e3;      // données OSM de plus de 3 jours : refusées (ex. miroir resté bloqué sur une vieille base)
const staleUntil = new Map();     // serveur -> date jusqu'à laquelle on l'ignore

async function overpassOnce(q, timeoutMs) {
  let servers = SERVERS.filter((u) => !(staleUntil.get(u) > Date.now()));
  if (!servers.length) servers = SERVERS;
  const ctls = servers.map(() => new AbortController());
  const timer = setTimeout(() => ctls.forEach((c) => c.abort()), timeoutMs);
  let stale = 0;
  try {
    return await Promise.any(servers.map(async (url, i) => {
      const r = await fetch(url, { method: "POST", body: "data=" + encodeURIComponent(q), headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: ctls[i].signal });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const d = await r.json();
      if (d.remark && /runtime error|timed out|out of memory/i.test(d.remark)) throw new Error(d.remark);
      const base = Date.parse(d.osm3s?.timestamp_osm_base || "");
      if (!(base > Date.now() - MAX_AGE)) { // date absente ou trop ancienne
        stale++; staleUntil.set(url, Date.now() + 3600e3);
        throw new Error("données périmées (" + (d.osm3s?.timestamp_osm_base || "date inconnue") + ")");
      }
      ctls.forEach((c, j) => j !== i && c.abort());
      return d;
    }));
  } catch (e) {
    throw new Error(stale === servers.length ? "Serveurs de panneaux : données périmées" : "Serveurs de panneaux saturés");
  } finally { clearTimeout(timer); }
}

export class RestrictionLayer {
  constructor(map, button) {
    this.map = map; this.btn = button;
    this.on = localStorage.getItem("gpsspl-restr") === "1";
    this.elements = new Map(); // id -> élément OSM brut
    this.areas = [];            // zones déjà chargées
    this.busy = false;
    this.timer = null;
    button.classList.toggle("on", this.on);
    button.onclick = () => this.toggle();
    map.on("moveend", () => this.schedule());
  }
  toggle() {
    this.on = !this.on;
    localStorage.setItem("gpsspl-restr", this.on ? "1" : "0");
    this.btn.classList.toggle("on", this.on);
    if (this.on) {
      if (this.map.getZoom() < MIN_ZOOM) toast("Restrictions PL activées : zoome sur une zone pour les voir");
      this.schedule(0);
    }
    this.render();
  }
  schedule(ms = 700) { clearTimeout(this.timer); this.timer = setTimeout(() => this.load(), ms); }
  async load() {
    if (!this.on || this.busy || this.map.getZoom() < MIN_ZOOM) return;
    const bo = this.map.getBounds();
    const cur = { s: bo.getSouth(), w: bo.getWest(), n: bo.getNorth(), e: bo.getEast() };
    if (this.areas.some((a) => a.s <= cur.s && a.w <= cur.w && a.n >= cur.n && a.e >= cur.e)) return;
    // zone chargée : au moins ~6 km de côté, pour ne pas relancer une requête à chaque déplacement
    const cy = (cur.n + cur.s) / 2, cx = (cur.e + cur.w) / 2;
    const hy = Math.max((cur.n - cur.s) * 0.75, 0.03), hx = Math.max((cur.e - cur.w) * 0.75, 0.045);
    const area = { s: cy - hy, w: cx - hx, n: cy + hy, e: cx + hx };
    this.busy = true; this.btn.classList.add("busy");
    try {
      const d = await overpass(query(area));
      for (const el of d.elements || []) this.elements.set(el.type + el.id, el);
      this.areas.push(area);
      this.render();
    } catch (e) {
      toast(/réseau/.test(e.message) ? "Restrictions PL : pas de connexion réseau" : /périmées/.test(e.message) ? "Restrictions PL : serveurs pas à jour, réessaie plus tard" : "Restrictions PL momentanément indisponibles (serveur saturé)");
    } finally { this.busy = false; this.btn.classList.remove("busy"); }
  }
  /** (Re)construit le GeoJSON : à rappeler quand le véhicule change */
  render() {
    const feats = [];
    if (this.on) for (const el of this.elements.values()) {
      const c = classify(el.tags || {});
      if (!c) continue;
      // rouge = interdit ; orange = simple information ou interdit seulement en transit (desserte autorisée)
      const props = { label: c.label, short: c.short, block: c.block && !c.local ? 1 : 0, local: c.block && c.local ? 1 : 0, name: (el.tags && (el.tags.name || el.tags.ref)) || "" };
      if (el.type === "node") feats.push({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: [el.lon, el.lat] } });
      else if (el.geometry && el.geometry.length > 1) feats.push({ type: "Feature", properties: props, geometry: { type: "LineString", coordinates: el.geometry.map((g) => [g.lon, g.lat]) } });
    }
    this.data = { type: "FeatureCollection", features: feats };
    const src = this.map.getSource("restr");
    if (src) src.setData(this.data);
  }
  addLayers() {
    const map = this.map;
    if (map.getSource("restr")) return;
    map.addSource("restr", { type: "geojson", data: this.data || { type: "FeatureCollection", features: [] } });
    const color = ["case", ["==", ["get", "block"], 1], "#ef4444", "#f59e0b"];
    map.addLayer({ id: "restr-line", type: "line", source: "restr", filter: ["==", ["geometry-type"], "LineString"],
      paint: { "line-color": color, "line-width": ["interpolate", ["linear"], ["zoom"], 11, 3, 16, 8], "line-opacity": 0.85 },
      layout: { "line-cap": "round" } });
    map.addLayer({ id: "restr-pt", type: "circle", source: "restr", filter: ["==", ["geometry-type"], "Point"],
      paint: { "circle-color": color, "circle-radius": 7, "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
    map.addLayer({ id: "restr-label", type: "symbol", source: "restr", minzoom: 13,
      layout: { "text-field": ["get", "short"], "text-font": ["Noto Sans Bold"], "text-size": 13, "symbol-placement": "point",
        "text-allow-overlap": false, "text-offset": [0, -1.2] },
      paint: { "text-color": "#fff", "text-halo-color": color, "text-halo-width": 3 } });
    for (const id of ["restr-line", "restr-pt"]) {
      map.on("click", id, (e) => {
        const p = e.features[0].properties;
        new maplibregl.Popup({ closeButton: false, maxWidth: "260px" }).setLngLat(e.lngLat)
          .setHTML(`<div class="restr-pop">${p.block ? '<b class="block">Interdit pour ton véhicule</b>' : p.local ? "<b>Transit interdit (desserte autorisée)</b>" : "<b>Restriction</b>"}${esc(p.label)}${p.name ? `<div class="muted">${esc(p.name)}</div>` : ""}</div>`)
          .addTo(map);
      });
    }
  }
}
