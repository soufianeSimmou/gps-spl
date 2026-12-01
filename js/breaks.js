// Pauses obligatoires (règlement UE 561/2006 : 45 min après 4 h 30 de conduite) et fin de journée.
//   DriveClock       : temps de conduite restant (pause / journée), décompté quand le camion roule, gardé sur le téléphone
//   timeProfile      : temps de parcours prévu le long d'un itinéraire (trafic compris pour TomTom)
//   planZones        : tronçon où le chauffeur sera entre (limite − 30 min) et la limite
//   searchStops      : aires de services, relais routiers, parkings PL le long d'un tronçon (TomTom + OpenStreetMap)
//   buildCandidates / chooseStops : fusion des deux sources, côté de la route, 2 stations + 1 parking de secours
// Aucune dépendance à la page : testable dans node (tests/breaks.test.mjs).
import { dist, fetchJson, nearestOnSeg } from "./util.js";
import { tomtomKey } from "./config.js";
import { ttRouting } from "./tomtom.js";
import { overpass } from "./restrictions.js";

export const MIN = 60, H = 3600;
export const BREAK_FULL = 4.5 * H;          // conduite continue maximale
export const DAY_STD = 9 * H, DAY_EXT = 10 * H;
export const ZONE_W = 30 * MIN;              // zone d'arrêt : la dernière demi-heure avant la limite
export const WIDEN = [30, 45, 60, 90].map((m) => m * MIN);
export const PAUSE_LEN = 45 * MIN;
const MOVING = 1.4;                          // m/s (~5 km/h) : au-dessus, le camion roule
const FLOOR = -3 * H;                        // dépassement maximal compté

/* ======================= compteur de conduite ======================= */
const KEY = "gpsspl-drive";
const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const dayKey = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

export class DriveClock {
  /** store : localStorage (ou équivalent) ; null = en mémoire seulement (simulation, tests) */
  constructor(store = typeof localStorage !== "undefined" ? localStorage : null, now = Date.now) {
    this.store = store || memStore();
    this.now = now;
    this.s = { breakLeft: null, dayLeft: null, noBreak: false, at: 0, lastDrive: 0, pos: null, setAt: 0, epoch: 0 };
    try { Object.assign(this.s, JSON.parse(this.store.getItem(KEY)) || {}); } catch {}
    this._savedAt = 0;
  }
  save(force = true) {
    const t = this.now();
    if (!force && t - this._savedAt < 5000) return;
    this._savedAt = t;
    try { this.store.setItem(KEY, JSON.stringify(this.s)); } catch {}
  }
  /** temps restant avant la pause (s) ; null = non renseigné ou « pas de pause sur ce trajet » */
  get breakLeft() { return this.s.noBreak ? null : this.s.breakLeft; }
  get dayLeft() { return this.s.dayLeft; }
  get noBreak() { return !!this.s.noBreak; }
  get epoch() { return this.s.epoch; }
  get isSet() { return this.breakLeft != null || this.dayLeft != null; }
  /** patch : { breakLeft, dayLeft, noBreak } (undefined = inchangé) */
  set(patch) {
    for (const k of ["breakLeft", "dayLeft", "noBreak"]) if (patch[k] !== undefined) this.s[k] = patch[k];
    if (patch.breakLeft != null) this.s.noBreak = false;
    this.s.setAt = this.now(); this.s.epoch++;
    this.save();
  }
  pauseDone() { this.set({ breakLeft: BREAK_FULL, noBreak: false }); }
  newDay() { this.set({ breakLeft: BREAK_FULL, dayLeft: DAY_STD, noBreak: false }); this.s.lastDrive = 0; this.save(); }
  /** retire sec secondes de conduite aux deux compteurs */
  consume(sec) {
    if (!(sec > 0)) return;
    if (this.s.breakLeft != null) this.s.breakLeft = Math.max(FLOOR, this.s.breakLeft - sec);
    if (this.s.dayLeft != null) this.s.dayLeft = Math.max(FLOOR, this.s.dayLeft - sec);
  }
  /**
   * Position GPS réelle : décompte si le camion roule. Trou de plus de 20 s (app en arrière-plan, écran verrouillé) :
   * compté comme de la conduite seulement si le camion a avancé de plus de 15 km/h de moyenne pendant ce temps.
   * Renvoie true si le camion roule.
   */
  tick(p, t = this.now()) {
    const s = this.s, here = [p.lon, p.lat];
    if (!s.at || !s.pos) { s.at = t; s.pos = here; this.save(); return false; }
    const dt = (t - s.at) / 1000;
    if (dt <= 0) return false;
    const moved = dist(s.pos, here);
    let moving;
    if (dt <= 20) {
      const gps = p.speed != null && Number.isFinite(p.speed) && p.speed >= 0 ? p.speed : null;
      moving = gps != null ? gps > MOVING : moved > 2 * Math.max(10, p.acc || 0) && moved / dt > MOVING;
    } else moving = moved / dt > 4.2;
    if (moving) { this.consume(Math.min(dt, BREAK_FULL)); s.lastDrive = t; }
    s.at = t; s.pos = here;
    this.save(dt > 20); // au plus toutes les 5 s (sauf après un trou)
    return moving;
  }
  /** Simulation : sec secondes de conduite simulée (pas d'horloge réelle) */
  advance(sec) { this.consume(sec); this.s.lastDrive = this.now(); }
  /** secondes depuis la dernière conduite (Infinity si jamais) */
  stoppedFor(t = this.now()) { return this.s.lastDrive ? Math.max(0, (t - this.s.lastDrive) / 1000) : Infinity; }
  /** proposition au moment de repartir : "day" (nouvelle journée probable), "pause" (arrêt ≥ 45 min), ou null */
  suggest(t = this.now()) {
    const s = this.s, stop = this.stoppedFor(t);
    if (!this.isSet) return null;
    if (s.lastDrive && (dayKey(s.lastDrive) !== dayKey(t) || stop >= 7 * H)) return "day";
    if (!s.lastDrive && s.setAt && dayKey(s.setAt) !== dayKey(t)) return "day";
    if (s.lastDrive && stop >= PAUSE_LEN && this.breakLeft != null && this.breakLeft < BREAK_FULL - 60) return "pause";
    return null;
  }
  /** copie indépendante, non enregistrée (simulation) */
  clone() { const c = new DriveClock(null, this.now); c.s = { ...this.s }; return c; }
}

/* ======================= temps le long d'un itinéraire ======================= */
function interp(xs, ys, x) {
  const n = xs.length;
  if (!n) return 0;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] <= x) lo = m; else hi = m; }
  const span = xs[hi] - xs[lo];
  return ys[lo] + (span > 0 ? (x - xs[lo]) / span : 0) * (ys[hi] - ys[lo]);
}

/**
 * Profil distance -> temps prévu d'un itinéraire, à partir des manœuvres (TomTom : temps avec trafic).
 * at(m) : secondes depuis le départ pour atteindre la distance m ; distAt(s) : distance atteinte au bout de s secondes.
 */
export function timeProfile(r) {
  const d = [0], t = [0];
  let T = 0;
  for (const m of r.maneuvers || []) {
    const a = r.cum[Math.min(Math.max(0, m.idx | 0), r.cum.length - 1)] || 0;
    if (a > d[d.length - 1] + 0.5) { d.push(a); t.push(T); }
    else t[t.length - 1] = Math.max(t[t.length - 1], T);
    T += Math.max(0, m.time || 0);
  }
  if (!(T > 0)) { T = (r.time > 0 ? r.time : r.length / 20.8); d.length = t.length = 1; } // sans temps : vitesse moyenne
  if (r.length > d[d.length - 1] + 0.5) { d.push(r.length); t.push(T); }
  else t[t.length - 1] = T;
  // le total TomTom/Valhalla fait foi (arrondis des manœuvres)
  const k = r.time > 0 && T > 0 ? r.time / T : 1;
  for (let i = 0; i < t.length; i++) t[i] *= k;
  const total = t[t.length - 1];
  return { total, length: r.length, at: (m) => interp(d, t, m), distAt: (s) => interp(t, d, s) };
}

/**
 * Zone d'arrêt pour une limite de conduite.
 * along0 : position actuelle le long du tracé (m), limit : conduite restante (s). Renvoie :
 *  { after: true, spare } si la limite tombe après l'arrivée ;
 *  sinon { kind, limit, t0, tLimit, overdue, aLimit } (fenêtre choisie ensuite par windowOf / chooseStops).
 */
export function zoneFor(prof, along0, limit, kind = "pause") {
  if (limit == null) return null;
  const t0 = prof.at(along0);
  const tLimit = t0 + limit;
  if (tLimit >= prof.total - 60) return { kind, after: true, spare: tLimit - prof.total, limit };
  // limite déjà dépassée : s'arrêter au plus vite (les 20 prochaines minutes)
  const overdue = limit <= 0;
  const tl = overdue ? Math.min(prof.total, t0 + 20 * MIN) : tLimit;
  return { kind, after: false, limit, t0, tLimit: tl, overdue, along0, aLimit: prof.distAt(tl) };
}

/** Fenêtre [début, fin] de la zone pour une largeur w (s), jamais avant la position actuelle */
export function windowOf(zone, prof, w = ZONE_W) {
  const tB = zone.tLimit, tA = Math.max(zone.t0, tB - (zone.overdue ? Infinity : w));
  return { w, tA, tB, a0: Math.max(zone.along0 || 0, prof.distAt(tA)), a1: prof.distAt(tB) };
}

/**
 * Zones de la pause et de la fin de journée pour un compteur.
 * Si la journée se termine avant la pause, seule la fin de journée compte (le repos journalier remplace la pause).
 */
export function planZones(prof, clock, along0 = 0) {
  const b = clock.breakLeft, d = clock.dayLeft;
  const dayFirst = d != null && b != null && d <= b;
  const pause = b != null && !dayFirst ? zoneFor(prof, along0, b, "pause") : null;
  const day = d != null ? zoneFor(prof, along0, d, "day") : null;
  // heure d'arrivée sur la zone de fin de journée : + 45 min si la pause est prise avant
  if (day && !day.after && pause && !pause.after) day.pauseBefore = true;
  return { pause, day, dayFirst };
}

/* ======================= géométrie ======================= */
const rad = Math.PI / 180;
function idxAt(cum, d) {
  let lo = 0, hi = cum.length - 1;
  if (d <= 0) return 0;
  if (d >= cum[hi]) return Math.max(0, hi - 1);
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= d) lo = m; else hi = m; }
  return lo;
}

/** Points du tracé entre a0 et a1 (m), espacés d'au moins step mètres, extrémités comprises : [[lon, lat]…] */
export function corridorPoints(r, a0, a1, step = 1000) {
  const out = [];
  const i0 = idxAt(r.cum, a0), i1 = Math.min(r.coords.length - 1, idxAt(r.cum, a1) + 1);
  let last = -Infinity;
  for (let i = i0; i <= i1; i++) {
    if (r.cum[i] - last >= step || i === i1) { out.push(r.coords[i]); last = r.cum[i]; }
  }
  return out;
}

/**
 * Projette un point sur le tracé (entre a0 et a1). Renvoie { along, lateral (m), side: "left"|"right" }.
 * Côté : par rapport au sens de circulation (en France, les aires accessibles sont à droite).
 */
export function project(r, pt, a0 = 0, a1 = r.length) {
  const c = r.coords, cum = r.cum;
  const i0 = idxAt(cum, a0), i1 = Math.min(c.length - 2, idxAt(cum, a1) + 1);
  let best = null;
  for (let i = i0; i <= i1; i++) {
    const q = nearestOnSeg(pt, c[i], c[i + 1]);
    if (!best || q.d < best.d) best = { d: q.d, i, t: q.t };
  }
  if (!best) return { along: 0, lateral: Infinity, side: "right" };
  const a = c[best.i], b = c[best.i + 1], k = Math.cos(pt[1] * rad);
  const dx = (b[0] - a[0]) * k, dy = b[1] - a[1], px = (pt[0] - a[0]) * k, py = pt[1] - a[1];
  const cross = dx * py - dy * px;
  return { along: cum[best.i] + best.t * (cum[best.i + 1] - cum[best.i]), lateral: best.d, side: cross > 0 ? "left" : "right" };
}

/* ======================= sources de données ======================= */
/** Élément brut (avant regroupement) : { id, src, cat, name, lon, lat, cap, toilets, shower, fee, supervised, access, truck, detour, city, food } */
const yes = (v) => /^(yes|designated|true|1)$/i.test(String(v || ""));
const capOf = (v) => { const n = parseInt(String(v || ""), 10); return Number.isFinite(n) && n >= 0 ? n : null; };

/** Éléments Overpass -> éléments bruts */
export function fromOsm(elements) {
  const out = [];
  for (const e of elements || []) {
    const t = e.tags || {}, c = e.center || e;
    if (c.lat == null || c.lon == null) continue;
    let cat = null;
    if (t.highway === "services") cat = "services";
    else if (t.highway === "rest_area") cat = "rest";
    else if (t.amenity === "parking") cat = "parking";
    else if (t.amenity === "fuel") cat = "fuel";
    if (!cat) continue;
    if (/^(no|private)$/.test(t.access || "") || t.hgv === "no") continue;
    if (cat === "parking" && !(yes(t.hgv) || capOf(t["capacity:hgv"]) > 0)) continue;
    out.push({
      id: `osm:${e.type}${e.id}`, src: "osm", cat, name: t.name || (cat === "fuel" ? t.brand || "" : ""),
      lon: c.lon, lat: c.lat, cap: capOf(t["capacity:hgv"]),
      toilets: yes(t.toilets) || null, shower: yes(t.shower) || null,
      fee: t.fee ? (yes(t.fee) ? "paid" : t.fee === "no" ? "free" : null) : null,
      supervised: yes(t.supervised) || null, access: t.access === "customers" ? "customers" : null,
      truck: cat === "fuel" ? yes(t.hgv) : null, food: t.restaurant === "yes" || t.fast_food === "yes" || null,
      city: t["addr:city"] || "",
    });
  }
  return out;
}

/** Résultats TomTom « le long du trajet » -> éléments bruts */
export function fromTomTom(results) {
  const out = [];
  for (const x of results || []) {
    const cats = (x.poi?.categorySet || []).map((c) => c.id);
    const name = x.poi?.name || "";
    let cat = null;
    if (cats.includes(7358)) cat = "truckstop";
    else if (cats.includes(7315041)) cat = "truckstop";
    else if (cats.includes(7395)) cat = /servic/i.test(name) ? "services" : "rest";
    else if (cats.includes(7369004)) cat = "parking";
    else if (cats.includes(7311)) cat = "fuel";
    if (!cat || !x.position) continue;
    out.push({
      id: "tt:" + x.id, src: "tt", cat, name, lon: x.position.lon, lat: x.position.lat,
      detour: Number.isFinite(x.detourTime) ? Math.max(0, x.detourTime) : null,
      truck: cat === "fuel" ? (x.vehicleTypes || []).includes("Truck") : null,
      food: cats.includes(7315041) || null, city: x.address?.municipality || "",
    });
  }
  return out;
}

/**
 * Aires de stationnement PL officielles (Bison Futé, data/aires-pl.json, licence ouverte Étalab) -> éléments bruts.
 * Elles servent surtout à enrichir les lieux trouvés (nombre total de places PL, payant, sécurisé).
 */
export function fromBisonFute(data) {
  const f = data?.fields || [], ix = (k) => f.indexOf(k);
  const [iLat, iLon, iPl, iPaid, iSec, iName, iRoad] = ["lat", "lon", "places", "paid", "secure", "name", "road"].map(ix);
  return (data?.rows || []).map((r, i) => ({
    id: "bf:" + i, src: "bf", cat: "bf", name: r[iName] || "", lat: r[iLat], lon: r[iLon],
    cap: r[iPl] > 0 ? r[iPl] : null, paid: r[iPaid] || 0, secure: r[iSec], road: r[iRoad] || "", city: "",
  })).filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lon));
}
const STOP_WORDS = new Set(["aire", "aires", "de", "du", "des", "la", "le", "les", "d", "l", "sur", "en", "et", "nord", "sud", "est", "ouest", "sens", "service", "services", "repos", "parking", "a", "n"]);
const tokens = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
/** deux noms désignent-ils le même lieu ? (« Lisses » / « Aire de Lisses ») */
export function sameName(a, b) { const ta = tokens(a), tb = new Set(tokens(b)); return ta.some((w) => tb.has(w)); }

/* ======================= regroupement et classement ======================= */
export const KIND = {
  services: { label: "Aire de services", station: true },
  truckstop: { label: "Relais routier", station: true },
  fuel: { label: "Station-service PL", station: true },
  rest: { label: "Aire de repos", station: false },
  parking: { label: "Parking poids lourds", station: false },
  bfaire: { label: "Aire poids lourds", station: false },
};
const NAME_PRIO = { services: 0, rest: 1, truckstop: 2, parking: 3, fuel: 4 };

/**
 * Projette les éléments bruts sur le tracé (entre a0 et a1) et les regroupe en lieux :
 * même côté de la route et à moins de 350 m (une aire = l'aire + ses parkings PL + sa station + les fiches TomTom).
 */
export function buildCandidates(r, raw, a0, a1) {
  const pts = [], bf = [];
  // rectangle englobant du tronçon (+ ~3,5 km) : évite de projeter les lieux lointains
  const A = Math.max(0, a0 - 3000), B = Math.min(r.length, a1 + 3000);
  let w = 180, s = 90, e = -180, n = -90;
  for (let i = idxAt(r.cum, A); i <= Math.min(r.coords.length - 1, idxAt(r.cum, B) + 1); i++) {
    const [x, y] = r.coords[i]; if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y;
  }
  const my = 0.032, mx = my / Math.cos(((s + n) / 2) * rad);
  for (const x of raw) {
    if (x.lon < w - mx || x.lon > e + mx || x.lat < s - my || x.lat > n + my) continue;
    const pr = project(r, [x.lon, x.lat], A, B);
    const maxLat = x.cat === "services" || x.cat === "rest" ? 1200 : 3000;
    if (!(pr.lateral <= maxLat)) continue;
    (x.src === "bf" ? bf : pts).push({ ...x, ...pr });
  }
  pts.sort((a, b) => a.along - b.along);
  // union-find
  const par = pts.map((_, i) => i);
  const find = (i) => (par[i] === i ? i : (par[i] = find(par[i])));
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length && pts[j].along - pts[i].along < 700; j++) {
      const A = pts[i], B = pts[j];
      if (dist([A.lon, A.lat], [B.lon, B.lat]) > 350) continue;
      const sideKnown = A.lateral > 15 && B.lateral > 15;
      if (sideKnown && A.side !== B.side) continue; // aires face à face : deux lieux distincts
      // deux aires OpenStreetMap nommées différemment : distinctes (Sonville / Floée, de part et d'autre de l'A6)
      if ((A.cat === "services" || A.cat === "rest") && (B.cat === "services" || B.cat === "rest") && A.src === "osm" && B.src === "osm"
        && A.name && B.name && A.name !== B.name) continue;
      par[find(j)] = find(i);
    }
  }
  const groups = new Map();
  pts.forEach((p, i) => { const g = find(i); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(p); });
  const out = [];
  for (const g of groups.values()) {
    const cand = mergeGroup(g);
    if (cand) out.push(cand);
  }
  attachOfficial(out, bf);
  return out.sort((a, b) => a.along - b.along);
}

/**
 * Données officielles Bison Futé : rattachées au lieu correspondant (même côté de la route, nom proche à moins de
 * 1,5 km — leurs coordonnées sont parfois décalées de quelques centaines de mètres — ou lieu à moins de 450 m).
 * Une aire officielle sans correspondance devient un lieu à part entière (aire poids lourds).
 */
function attachOfficial(cands, bf) {
  for (const b of bf) {
    // le nom l'emporte sur la distance (Lisses / Villabé : deux aires face à face, coordonnées officielles décalées)
    let best = null, bk = Infinity;
    for (const c of cands) {
      if (Math.abs(c.along - b.along) > 2500) continue;
      if (c.lateral > 15 && b.lateral > 15 && c.side !== b.side) continue;
      const d = dist([c.lon, c.lat], [b.lon, b.lat]), named = sameName(c.name, b.name);
      if (d > (named ? 1500 : 450)) continue;
      const k = d + (named ? 0 : 2000);
      if (k < bk) { bk = k; best = c; }
    }
    if (best) {
      if (!best.official || bk < best.official.k) best.official = { k: bk, name: b.name, places: b.cap, paid: b.paid, secure: b.secure, road: b.road };
      continue;
    }
    if (!best && b.lateral <= 700 && b.cap) {
      cands.push({
        id: b.id, ids: [b.id], kind: "bfaire", station: false, label: KIND.bfaire.label, name: b.name.replace(/^./, (x) => x.toUpperCase()), named: !!b.name, city: "",
        lon: b.lon, lat: b.lat, along: b.along, lateral: b.lateral, side: b.side, src: ["bf"], cap: null, hgvTagged: true,
        toilets: null, shower: null, food: null, fuel: null, supervised: null, fee: null, customers: false, ttDetour: null,
        official: { k: 0, name: b.name, places: b.cap, paid: b.paid, secure: b.secure, road: b.road },
      });
    }
  }
  for (const c of cands) {
    const o = c.official;
    if (!o) continue;
    if (!c.src.includes("bf")) c.src = [...c.src, "bf"];
    if (o.places > 0) { c.cap = o.places; c.capOfficial = true; }
    if (o.places > 0) c.fee = o.paid >= o.places ? "paid" : o.paid > 0 ? "partly" : c.fee || "free";
    if (o.secure === 1) c.supervised = true;
    c.hgvTagged = true;
  }
}

function mergeGroup(g) {
  const has = (c) => g.some((x) => x.cat === c);
  const fuelAny = has("fuel"), fuelTruck = g.some((x) => x.cat === "fuel" && x.truck);
  let kind;
  if (has("truckstop")) kind = "truckstop";
  else if (has("services") || (has("rest") && fuelAny)) kind = "services";
  else if (has("rest")) kind = "rest";
  else if (has("parking")) kind = fuelTruck ? "fuel" : "parking";
  else if (fuelTruck) kind = "fuel";
  else return null; // station-service pour voitures seule : pas pour un 44 t
  // position et nom : l'aire elle-même d'abord
  const byPrio = [...g].sort((a, b) => (NAME_PRIO[a.cat] - NAME_PRIO[b.cat]) || (a.src === "osm" ? -1 : 1) - (b.src === "osm" ? -1 : 1));
  const main = byPrio[0];
  const named = byPrio.find((x) => x.name && !/^aire de p[ée]age$/i.test(x.name)) || byPrio.find((x) => x.name);
  const caps = g.filter((x) => x.cap != null);
  // capacités : parkings PL additionnés (l'aire elle-même ne compte que si aucun parking n'est détaillé)
  const parkCaps = caps.filter((x) => x.cat === "parking");
  const cap = parkCaps.length ? parkCaps.reduce((s, x) => s + x.cap, 0) : caps.length ? Math.max(...caps.map((x) => x.cap)) : null;
  const fees = g.map((x) => x.fee).filter(Boolean);
  const ttDet = g.map((x) => x.detour).filter((x) => x != null);
  const lateral = Math.min(...g.map((x) => x.lateral));
  const near = g.reduce((a, b) => (b.lateral < a.lateral ? b : a));
  const city = (g.find((x) => x.city) || {}).city || "";
  return {
    id: main.id, ids: g.map((x) => x.id), kind, station: KIND[kind].station, label: KIND[kind].label,
    name: named?.name || KIND[kind].label, named: !!named, city,
    lon: main.lon, lat: main.lat, along: main.along, lateral, side: near.side,
    src: [...new Set(g.map((x) => x.src))],
    cap: cap != null && cap > 0 ? cap : null, hgvTagged: g.some((x) => x.cat === "parking"),
    toilets: g.some((x) => x.toilets) || null, shower: g.some((x) => x.shower) || null,
    food: g.some((x) => x.food) || null, fuel: fuelAny || null, supervised: g.some((x) => x.supervised) || null,
    fee: fees.includes("paid") ? "paid" : fees.length && fees.every((f) => f === "free") ? "free" : null,
    customers: g.every((x) => x.access === "customers" || x.cat !== "parking") && g.some((x) => x.access === "customers"),
    ttDetour: ttDet.length ? Math.min(...ttDet) : null,
  };
}

/** Détour estimé (s) : TomTom s'il l'a calculé, sinon selon l'éloignement du tracé */
export function detourOf(c) {
  if (c.ttDetour != null) return c.ttDetour;
  if (c.lateral < 400) return 60;            // aire au bord de la route
  return Math.round(120 + (2 * c.lateral) / 9); // sortie + aller-retour à ~32 km/h
}

/**
 * Aire sur l'autre chaussée (côté gauche, au bord de la route) : inaccessible sans demi-tour.
 * Sauf si TomTom indique un petit détour (aire commune aux deux sens, passerelle…).
 */
export function isOpposite(c) {
  if (c.side !== "left" || c.lateral < 18 || c.lateral > 900) return false;
  if (c.kind !== "services" && c.kind !== "rest" && c.lateral > 300) return false;
  if (c.ttDetour != null && c.ttDetour <= 240) return false;
  return true;
}

function score(c, mid, half) {
  let s = 1 - Math.min(1, Math.abs(c.along - mid) / Math.max(half, 1500));
  // grandes aires PL d'abord : plus de chances d'y trouver une place
  s += c.cap >= 50 ? 0.45 : c.cap >= 20 ? 0.35 : c.cap >= 10 ? 0.25 : c.cap > 0 || c.hgvTagged ? 0.12 : 0;
  if (c.supervised) s += 0.1;
  if (c.kind === "services" || c.kind === "truckstop") s += 0.2;
  if (c.shower) s += 0.1;
  if (c.food) s += 0.1;
  if (c.src.length > 1) s += 0.1;
  if (!c.named) s -= 0.25;
  if (c.customers) s -= 0.05;
  s -= Math.min(1.2, c.detour / 500);
  return s;
}

/**
 * Choisit où s'arrêter dans une zone : au moins 2 stations (aire de services, relais routier, station PL)
 * et au moins 1 parking de secours (aire de repos, parking PL). Si la zone de 30 min n'en contient pas assez,
 * elle est élargie (45 min, 1 h, 1 h 30 avant la limite) — jamais au-delà de la limite.
 * cands : lieux de buildCandidates. Renvoie { win, picks, others, widened, enough, nStations, nBackup }.
 */
export function chooseStops(cands, zone, prof) {
  const core = windowOf(zone, prof, ZONE_W);
  const mid = (core.a0 + core.a1) / 2, half = Math.max(1, (core.a1 - core.a0) / 2);
  // pas un lieu sur lequel on est déjà (ou presque) : au moins 2 km devant, sauf limite dépassée
  const ahead = (zone.along0 || 0) + (zone.overdue ? 300 : 2000);
  const ok = (c, win) => {
    const det = detourOf(c);
    // le lieu doit être atteint avant la limite (moitié du détour comprise)
    return !isOpposite(c) && c.along >= Math.max(win.a0 - 200, ahead) && c.along <= win.a1 + 200 && (zone.overdue || prof.at(c.along) + det / 2 <= zone.tLimit + 30);
  };
  let win, inWin;
  const widths = zone.overdue ? [ZONE_W] : WIDEN;
  for (const w of widths) {
    win = windowOf(zone, prof, w);
    inWin = cands.filter((c) => ok(c, win));
    const st = inWin.filter((c) => c.station).length, bk = inWin.length - st;
    if (st >= 2 && bk >= 1) break;
    if (win.tA <= zone.t0) break; // la fenêtre touche déjà la position actuelle
  }
  const scored = inWin.map((c) => ({ ...c, detour: detourOf(c), score: score({ ...c, detour: detourOf(c) }, mid, half) }))
    .sort((a, b) => b.score - a.score);
  const picks = [];
  const far = (c) => picks.every((p) => Math.abs(p.along - c.along) > 1500 || p.kind !== c.kind);
  const take = (pred, n) => {
    for (const c of scored) { if (picks.length >= 6 || n <= 0) break; if (!picks.includes(c) && pred(c) && far(c)) { picks.push(c); n--; } }
    for (const c of scored) { if (n <= 0) break; if (!picks.includes(c) && pred(c)) { picks.push(c); n--; } }
  };
  take((c) => c.station, 2);
  take((c) => !c.station, 1);
  if (picks.length < 3) take(() => true, 3 - picks.length); // pas assez d'un type : compléter avec l'autre
  for (const c of picks) c.role = c.station ? "station" : "backup";
  picks.sort((a, b) => a.along - b.along);
  const others = scored.filter((c) => !picks.includes(c)).sort((a, b) => a.along - b.along);
  const nStations = inWin.filter((c) => c.station).length, nBackup = inWin.length - nStations;
  return { win, core, picks, others, widened: win.w > ZONE_W, enough: nStations >= 2 && nBackup >= 1, nStations, nBackup, total: inWin.length };
}

/* ======================= recherche (avec cache) ======================= */
const CACHE = "gpsspl-stops-cache";
const TTL = 24 * H * 1000;
const MAX_ENTRIES = 14;
const TT_CATS = "7395,7358,7369004,7315041,7311";

function loadCache() {
  try { const c = JSON.parse(localStorage.getItem(CACHE)); if (c && c.tt && c.osm) { c.jx ||= []; c.nx ||= []; return c; } } catch {}
  return { tt: [], osm: [], jx: [], nx: [] };
}
function saveCache(c) {
  const now = Date.now();
  for (const k of ["tt", "osm", "jx", "nx"]) c[k] = (c[k] || []).filter((e) => now - e.at < TTL).slice(-MAX_ENTRIES);
  try { localStorage.setItem(CACHE, JSON.stringify(c)); } catch {
    try { c.tt = c.tt.slice(-4); c.osm = c.osm.slice(-4); localStorage.setItem(CACHE, JSON.stringify(c)); } catch {}
  }
}
/** Le tronçon pts est-il déjà couvert par des recherches récentes de cette source ? */
export function covered(entries, pts, tol = 1500, now = Date.now()) {
  const fresh = entries.filter((e) => now - e.at < TTL);
  if (!fresh.length) return false;
  return pts.every((p) => fresh.some((e) => e.pts.some((q) => Math.abs(q[1] - p[1]) < 0.03 && dist(p, q) < tol)));
}
const thin = (pts, step = 2000) => {
  const out = [];
  for (const p of pts) if (!out.length || dist(out[out.length - 1], p) >= step) out.push(p);
  if (pts.length && out[out.length - 1] !== pts[pts.length - 1]) out.push(pts[pts.length - 1]);
  return out.map(([x, y]) => [+x.toFixed(5), +y.toFixed(5)]);
};

async function ttAlong(pts) {
  const key = tomtomKey();
  if (!key) throw new Error("pas de clé TomTom");
  if (ttRouting.blocked()) throw new Error("TomTom : " + ttRouting.reason);
  const q = new URLSearchParams({ key, maxDetourTime: "900", limit: "20", categorySet: TT_CATS, language: "fr-FR", spreadingMode: "plan", sortBy: "detourOffset", detourOffset: "true" });
  const body = JSON.stringify({ route: { points: pts.map(([lon, lat]) => ({ lat: +lat.toFixed(5), lon: +lon.toFixed(5) })) } });
  try {
    const d = await fetchJson(`https://api.tomtom.com/search/2/searchAlongRoute/.json?${q}`, { method: "POST", headers: { "Content-Type": "application/json" }, body }, 15000);
    return fromTomTom(d?.results || []);
  } catch (e) { ttRouting.note(e); throw e; }
}

/** Requête Overpass : boîtes de ~15 km le long du tronçon (un « around » sur toute la ligne dépasse le délai des serveurs) */
export function osmQuery(pts, margin = 3000) {
  const parts = [];
  for (let i = 0; i < pts.length - 1 || (i === 0 && pts.length === 1); i += 15) {
    const seg = pts.slice(i, i + 16);
    const lats = seg.map((p) => p[1]), lons = seg.map((p) => p[0]);
    const my = margin / 111195, mx = my / Math.cos(lats[0] * rad);
    const b = `(${(Math.min(...lats) - my).toFixed(4)},${(Math.min(...lons) - mx).toFixed(4)},${(Math.max(...lats) + my).toFixed(4)},${(Math.max(...lons) + mx).toFixed(4)})`;
    parts.push(`nwr["highway"="services"]${b};`, `nwr["highway"="rest_area"]${b};`, `nwr["amenity"="parking"]["hgv"~"^(yes|designated)$"]${b};`,
      `nwr["amenity"="parking"]["capacity:hgv"]${b};`, `nwr["amenity"="fuel"]["hgv"~"^(yes|designated)$"]${b};`);
    if (pts.length === 1) break;
  }
  return `[out:json][timeout:25];\n(\n${parts.join("\n")}\n);\nout center tags;`;
}
async function osmAlong(pts) {
  const d = await overpass(osmQuery(pts), 28000);
  return fromOsm(d.elements || []);
}

const inflight = new Map();
/**
 * Lieux bruts le long du tronçon [a0, a1] de l'itinéraire r : TomTom et OpenStreetMap en parallèle,
 * résultats gardés 24 h (un tronçon déjà cherché ne coûte plus de requête). onPartial(items, src) : résultats au fil de l'eau.
 * Renvoie { items, status: { tt: "ok"|"cache"|"err"|"off", osm: … } }.
 */
export async function searchStops(r, a0, a1, onPartial) {
  const len = Math.max(1, a1 - a0);
  const pts = corridorPoints(r, a0, a1, Math.max(1000, len / 140));
  const cache = loadCache();
  const status = {}, items = [];
  const near = (e) => e.pts.some((q) => pts.some((p) => Math.abs(q[1] - p[1]) < 0.05 && dist(p, q) < 4000));
  const run = async (src, fn) => {
    const fresh = cache[src].filter((e) => Date.now() - e.at < TTL);
    if (covered(fresh, thin(pts, 1500))) {
      const got = fresh.filter(near).flatMap((e) => e.items);
      status[src] = "cache"; items.push(...got); onPartial?.(got, src);
      return;
    }
    const key = src + ":" + pts[0].join(",") + ":" + pts[pts.length - 1].join(",");
    try {
      if (!inflight.has(key)) inflight.set(key, fn(pts).finally(() => setTimeout(() => inflight.delete(key), 0)));
      const got = await inflight.get(key);
      const c = loadCache(); // relu : l'autre source a pu écrire entre-temps
      c[src].push({ at: Date.now(), pts: thin(pts), items: got });
      saveCache(c);
      status[src] = "ok"; items.push(...got); onPartial?.(got, src);
    } catch (e) {
      status[src] = /clé|key/i.test(e.message) ? "off" : "err";
      console.warn(`recherche d'aires (${src}) :`, e.message);
    }
  };
  await Promise.all([run("tt", ttAlong), run("osm", osmAlong)]);
  return { items, status };
}
export const clearStopsCache = () => { try { localStorage.removeItem(CACHE); } catch {} };

/* ======================= dernière sortie d'autoroute ======================= */
// Sur autoroute, s'il n'y a plus d'aire avant la limite de conduite, il faut sortir à temps
// pour se garer en dehors (station, parking PL, zone d'activité). On repère la dernière sortie utile.
export const EXIT_MARGIN = 6 * MIN; // quitter l'autoroute et trouver où se garer

/** Le tracé est-il sur autoroute à la distance a (m) ? true / false si TomTom l'a indiqué, null si inconnu */
export function motorwayAt(r, a) {
  if (!Array.isArray(r?.motorways)) return null;
  return r.motorways.some(([s, e]) => a >= s - 50 && a <= e + 50);
}

/** Requête Overpass : sorties d'autoroute (motorway_junction) dans des boîtes étroites le long du tronçon */
export function junctionsQuery(pts, margin = 400) {
  const parts = [];
  for (let i = 0; i < pts.length - 1 || (i === 0 && pts.length === 1); i += 15) {
    const seg = pts.slice(i, i + 16);
    const lats = seg.map((p) => p[1]), lons = seg.map((p) => p[0]);
    const my = margin / 111195, mx = my / Math.cos(lats[0] * rad);
    parts.push(`node["highway"="motorway_junction"](${(Math.min(...lats) - my).toFixed(4)},${(Math.min(...lons) - mx).toFixed(4)},${(Math.max(...lats) + my).toFixed(4)},${(Math.max(...lons) + mx).toFixed(4)});`);
    if (pts.length === 1) break;
  }
  return `[out:json][timeout:25];\n(\n${parts.join("\n")}\n);\nout body;`; // « body » : avec les coordonnées des nœuds
}
// bretelles qui ne font PAS quitter l'autoroute : entrée d'aire, péage, échangeur vers une autre autoroute
// (pas de  : il ne gère pas les lettres accentuées comme « É »)
const NOT_EXIT = /(^|[^a-zà-öø-ÿ])(aires?|services?|parking|p[ée]age|barri[èe]re|[ée]changeur|bifurcation)(?![a-zà-öø-ÿ])/i;
export function fromJunctions(elements) {
  return (elements || []).filter((e) => e.type === "node" && Number.isFinite(e.lat)).map((e) => {
    const t = e.tags || {};
    return { id: "jx:" + e.id, lon: e.lon, lat: e.lat, ref: t.ref || "", name: t.name || "", to: t.exit_to || t.destination || "" };
  }).filter((j) => !NOT_EXIT.test(j.name) && (j.ref || j.name)); // sans numéro ni nom : souvent une entrée d'aire
}

/** Sorties situées sur le tracé (à moins de 20 m de la ligne : sur notre chaussée), triées, sans doublon */
export function exitsOnRoute(r, junctions, a0, a1) {
  const out = [];
  for (const j of junctions || []) {
    const pr = project(r, [j.lon, j.lat], Math.max(0, a0 - 500), Math.min(r.length, a1 + 500));
    if (pr.lateral <= 20 && pr.along >= a0 && pr.along <= a1) out.push({ ...j, along: pr.along });
  }
  out.sort((a, b) => a.along - b.along);
  const res = [];
  for (const j of out) {
    const prev = res[res.length - 1];
    if (prev && j.along - prev.along < 150) { if (!prev.ref && j.ref) res[res.length - 1] = j; continue; }
    res.push(j);
  }
  return res;
}

/** Texte d'une sortie : « Sortie 24 – Beaune » */
export function exitLabel(j) {
  const dest = (j.name || j.to || "").split(";")[0].trim();
  return (j.ref ? `Sortie ${j.ref}` : "Sortie") + (dest ? ` – ${dest}` : "");
}

/**
 * Dernière sortie d'autoroute à prendre avant la limite de la zone.
 * exits : sorties sur le tracé (exitsOnRoute) ; stops : lieux trouvés (avec detour). Renvoie null si la limite
 * n'est pas sur autoroute ou si aucune sortie n'est connue. mandatory = plus aucune aire sur la route après cette sortie.
 */
export function lastExit(r, prof, zone, exits, stops = []) {
  if (!zone || zone.after || zone.overdue) return null;
  const aL = zone.aLimit;
  const mw = motorwayAt(r, aL);
  if (mw === false) return null;
  const ahead = (zone.along0 || 0) + 500;
  const ok = (exits || []).filter((j) => j.along > ahead && j.along <= aL && prof.at(j.along) + EXIT_MARGIN <= zone.tLimit);
  if (!ok.length) return null;
  const J = ok[ok.length - 1];
  if (mw === null && aL - J.along > 40000) return null; // sans information « autoroute » : sortie trop loin de la limite
  const onRoad = (c) => (c.detour ?? detourOf(c)) <= 150 && !isOpposite(c);
  const after = stops.filter((c) => onRoad(c) && c.along > J.along + 300 && c.along <= aL + 200);
  return { ...J, t: prof.at(J.along), mandatory: after.length === 0, nAfter: after.length };
}

/** Lieux de secours près d'une sortie (hors autoroute) : stations, parkings PL, aires, zones d'activité */
export function fromIndustrial(elements, lon, lat) {
  const out = [];
  for (const e of elements || []) {
    const t = e.tags || {}, c = e.center || e;
    if (t.landuse !== "industrial" && t.landuse !== "commercial" || c.lat == null) continue;
    out.push({ id: `osm:${e.type}${e.id}`, src: "osm", cat: "zone", name: t.name || "Zone d'activité", lon: c.lon, lat: c.lat, city: t["addr:city"] || "" });
  }
  return out;
}
export function rankNearExit(items, j, n = 3) {
  const prio = { truckstop: 0, parking: 1, services: 1, rest: 2, fuel: 3, zone: 4 };
  const seen = [];
  const list = items.map((x) => ({ ...x, dExit: dist([j.lon, j.lat], [x.lon, x.lat]) }))
    .filter((x) => x.dExit <= 4000 && x.dExit > 60) // pas la bretelle elle-même
    .sort((a, b) => (prio[a.cat] - prio[b.cat]) || (a.dExit - b.dExit));
  const out = [];
  for (const x of list) {
    if (seen.some((s) => dist([s.lon, s.lat], [x.lon, x.lat]) < 250)) continue;
    seen.push(x); out.push(x);
    if (out.length >= n) break;
  }
  return out;
}
const EXIT_LABEL = { truckstop: "Relais routier", parking: "Parking poids lourds", services: "Aire de services", rest: "Aire de repos", fuel: "Station-service", zone: "Zone d'activité" };
export const exitPlaceLabel = (cat) => EXIT_LABEL[cat] || "Lieu";

/** Sorties d'autoroute le long du tronçon [a0, a1] (Overpass, gardées 24 h) */
export async function searchExits(r, a0, a1) {
  const pts = corridorPoints(r, a0, a1, Math.max(700, (a1 - a0) / 140));
  const cache = loadCache();
  const fresh = cache.jx.filter((e) => Date.now() - e.at < TTL);
  if (covered(fresh, thin(pts, 1500), 1200)) return fresh.flatMap((e) => e.items);
  const d = await overpass(junctionsQuery(pts), 25000);
  const items = fromJunctions(d.elements || []);
  if (items.length) { const c = loadCache(); c.jx.push({ at: Date.now(), pts: thin(pts), items }); saveCache(c); } // jamais de vide en cache
  return items;
}

/** Lieux de secours autour d'une sortie (TomTom + OpenStreetMap en parallèle, gardés 24 h) */
export async function searchNearExit(j) {
  const here = [[+j.lon.toFixed(5), +j.lat.toFixed(5)]];
  const cache = loadCache();
  const fresh = cache.nx.filter((e) => Date.now() - e.at < TTL);
  if (covered(fresh, here, 300)) return fresh.filter((e) => dist(e.pts[0], here[0]) < 300).flatMap((e) => e.items);
  const items = [];
  const tt = (async () => {
    const key = tomtomKey();
    if (!key || ttRouting.blocked()) return;
    const q = new URLSearchParams({ key, lat: String(j.lat), lon: String(j.lon), radius: "4000", limit: "20", categorySet: TT_CATS, language: "fr-FR" });
    try {
      const d = await fetchJson(`https://api.tomtom.com/search/2/nearbySearch/.json?${q}`, {}, 12000);
      items.push(...fromTomTom(d?.results || []));
    } catch (e) { ttRouting.note(e); }
  })();
  const osm = (async () => {
    const a = `(around:3500,${j.lat.toFixed(5)},${j.lon.toFixed(5)})`;
    const q = `[out:json][timeout:20];(nwr["amenity"="fuel"]${a};nwr["amenity"="parking"]["hgv"~"^(yes|designated)$"]${a};nwr["highway"~"^(services|rest_area)$"]${a};way["landuse"~"^(industrial|commercial)$"]["name"](around:2500,${j.lat.toFixed(5)},${j.lon.toFixed(5)}););out center tags;`;
    try {
      const d = await overpass(q, 20000);
      // hors autoroute, une station sans mention PL reste utile en cas d'urgence
      items.push(...fromOsm((d.elements || []).map((e) => e.tags?.amenity === "fuel" ? { ...e, tags: { ...e.tags, hgv: e.tags.hgv || "yes" } } : e)));
      items.push(...fromIndustrial(d.elements || []));
    } catch {}
  })();
  await Promise.all([tt, osm]);
  if (items.length) { const c = loadCache(); c.nx.push({ at: Date.now(), pts: here, items }); saveCache(c); }
  return items;
}
