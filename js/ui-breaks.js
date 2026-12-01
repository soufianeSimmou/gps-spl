// Interface des pauses : temps de conduite à saisir avant de partir, zone d'arrêt sur la carte (bande colorée),
// choix d'arrêt (liste + marqueurs, ajout comme étape, vue de la rue), compteur discret et rappels vocaux en navigation.
// La logique (compteur, zones, recherche, classement) est dans breaks.js.
import { $, esc, toast, fmtDur, fmtDist, fmtClock, spokenDist, pointAlong } from "./util.js";
import { I } from "./ui-icons.js";
import { STREET_ICON, openStreetView } from "./mapstreet.js";
import { routeWidth } from "./mapstyle.js";
import {
  DriveClock, BREAK_FULL, DAY_STD, DAY_EXT, ZONE_W, MIN, H, PAUSE_LEN,
  timeProfile, planZones, windowOf, chooseStops, buildCandidates, searchStops, fromBisonFute,
  searchExits, searchNearExit, exitsOnRoute, lastExit, exitLabel, rankNearExit, exitPlaceLabel, motorwayAt, project,
} from "./breaks.js";

const COLOR = { pause: "#ff8a1f", day: "#8b5cf6" };
const STEP = 15 * MIN;                                   // réglage par tranches de 15 min
const BREAK_PRESETS = [BREAK_FULL];                       // raccourci : pause complète
const DAY_PRESETS = [DAY_STD, DAY_EXT];
/** arrondi au quart d'heure inférieur (dir < 0) ou supérieur (dir > 0) avant un pas de ±15 min */
function stepQ(v, dir, min, max) {
  const q = dir > 0 ? Math.floor(v / STEP + 1e-6) * STEP + STEP : Math.ceil(v / STEP - 1e-6) * STEP - STEP;
  return Math.max(min, Math.min(max, q));
}
const TXT = {
  pause: { title: "Pause 45 min", zone: "Zone de pause", ico: "cup", short: "pause" },
  day: { title: "Fin de journée", zone: "Fin de journée", ico: "bed", short: "journée" },
};
const ROUND = { "line-cap": "round", "line-join": "round" };
const EMPTY = { type: "FeatureCollection", features: [] };

/** Durée à prononcer : « 1 heure 15 », « 20 minutes » */
export function spokenDur(s) {
  const m = Math.max(1, Math.round(s / 60));
  if (m < 60) return `${m} minute${m > 1 ? "s" : ""}`;
  const h = Math.floor(m / 60), r = m % 60;
  return `${h} heure${h > 1 ? "s" : ""}${r ? " " + r : ""}`;
}
const durTxt = (s) => (s <= 30 ? "0 min" : fmtDur(s));
const near = (a, b) => a != null && b != null && Math.abs(a - b) < 45;

/** Portion du tracé entre a0 et a1 (m) */
function sliceLine(r, a0, a1) {
  const s = pointAlong(r.coords, r.cum, a0), e = pointAlong(r.coords, r.cum, Math.max(a1, a0 + 1));
  const out = [s.p];
  for (let i = s.i + 1; i <= e.i; i++) out.push(r.coords[i]);
  out.push(e.p);
  return out;
}

export function initBreaks(opts) { return new BreaksUI(opts); }

class BreaksUI {
  /**
   * opts : { map, voice, getSpeed(), getVias(), onFocus(lon, lat), onAddStop(place), onRemoveVia() }
   */
  constructor(opts) {
    Object.assign(this, opts);
    this.clock = new DriveClock();
    this.sim = null;            // compteur de simulation (copie non enregistrée)
    this.nav = false;
    this.route = null; this.prof = null; this.along = 0;
    this.zones = { pause: null, day: null }; this.res = { pause: null, day: null }; this.dayFirst = false;
    this.pool = new Map();      // lieux bruts trouvés (toutes recherches confondues)
    this.searched = [];         // tronçons déjà cherchés sur l'itinéraire courant [a0, a1, date]
    this.busy = 0; this.status = {}; this.lastErr = 0;
    this.picksMk = []; this.zoneMk = []; this.mkKey = ""; this.popup = null;
    this.zoneData = EMPTY; this.otherData = EMPTY; this.midData = EMPTY;
    this.spoken = new Set(); this.epoch = -1; this.navT0 = 0; this.lastZoneAt = 0;
    this.tab = "pause";
    this.junctions = new Map();  // sorties d'autoroute connues (OpenStreetMap)
    this.exSearched = [];        // tronçons déjà cherchés pour les sorties [a0, a1, date, échec]
    this.nearExit = new Map();   // id sortie -> lieux de secours | "loading" | "err"
    this.exitMk = [];
    this.bindDialog();
    this.bindPanel();
    $("breakPill").onclick = () => (this.clock.suggest() === "pause" && !this.sim ? this.ask("edit") : this.openPanel());
    // vue éloignée : repères de zone allégés (sinon ils se chevauchent)
    const far = () => this.map.getContainer().classList.toggle("brk-far", this.map.getZoom() < 8);
    this.map.on("zoom", far); far();
    this.map.on("click", "brk-others", (e) => {
      const f = e.features?.[0]; if (!f) return;
      const k = f.properties.kind, c = this.findCand(k, f.properties.id);
      if (c) this.focus(c, k);
    });
  }

  /** compteur utilisé : celui de la simulation pendant une simulation, sinon le vrai */
  get c() { return this.sim || this.clock; }

  /* ===================== itinéraire et zones ===================== */
  setRoute(r, { along0 = 0 } = {}) {
    if (r && !this.officialP) this.loadOfficial();
    if (r !== this.route) {
      this.route = r; this.prof = r ? timeProfile(r) : null; this.searched = []; this.exSearched = [];
      this.closePopup();
    }
    this.along = along0;
    this.recompute();
  }
  clear() { this.setRoute(null); }
  /** aires PL officielles (Bison Futé) : fichier statique du site, chargé une fois */
  loadOfficial() {
    this.officialP = fetch("data/aires-pl.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status))))
      .then((d) => {
        for (const x of fromBisonFute(d)) this.pool.set(x.id, x);
        this.official = { n: d.rows?.length || 0, files: d.files || [] };
        if (this.route) { this.choose(); this.draw(); this.renderPreview(); this.renderPanel(); }
      })
      .catch((e) => { console.warn("aires PL officielles indisponibles :", e.message); this.officialP = null; });
  }

  recompute() {
    this.lastZoneAt = Date.now();
    const r = this.route;
    if (!r || !this.prof) { this.zones = { pause: null, day: null }; this.res = { pause: null, day: null }; }
    else {
      const z = planZones(this.prof, this.c, this.along);
      this.zones = { pause: z.pause, day: z.day }; this.dayFirst = z.dayFirst;
      this.choose();
      this.ensureSearch();
    }
    this.draw(); this.renderPreview(); this.renderPanel(); this.renderPill();
  }

  choose() {
    for (const k of ["pause", "day"]) {
      const zone = this.zones[k];
      if (!zone || zone.after) { this.res[k] = null; continue; }
      const w = windowOf(zone, this.prof, 90 * MIN);
      const cands = buildCandidates(this.route, this.poolNear(w.a0, w.a1), w.a0, w.a1);
      this.res[k] = chooseStops(cands, zone, this.prof);
      this.res[k].exit = this.exitFor(k, zone, this.res[k]);
    }
  }
  /** dernière sortie d'autoroute avant la limite (+ lieux de secours autour, cherchés une fois) */
  exitFor(k, zone, res) {
    if (zone.overdue || motorwayAt(this.route, zone.aLimit) === false || !this.junctions.size) return null;
    const w = windowOf(zone, this.prof, 2 * H);
    const exits = exitsOnRoute(this.route, [...this.junctions.values()], w.a0, zone.aLimit + 500);
    const ex = lastExit(this.route, this.prof, zone, exits, [...res.picks, ...res.others]);
    if (ex && !this.nearExit.has(ex.id)) {
      this.nearExit.set(ex.id, "loading");
      const route = this.route;
      searchNearExit(ex).then((items) => {
        // pas les aires de l'autoroute elle-même : on cherche à se garer après être sorti
        const off = items.filter((x) => !((x.cat === "services" || x.cat === "rest") && project(route, [x.lon, x.lat], ex.along - 3000, ex.along + 3000).lateral < 200));
        this.nearExit.set(ex.id, rankNearExit(off, ex, 3));
      }).catch(() => this.nearExit.set(ex.id, "err"))
        .finally(() => { if (this.route === route) { this.draw(); this.renderPreview(); this.renderPanel(); } });
    }
    return ex;
  }
  /** lieux de secours d'une sortie, sous forme de « lieux » affichables (fiche, étape, vue de la rue) */
  exitPlaces(ex) {
    const got = this.nearExit.get(ex?.id);
    if (!Array.isArray(got)) return got || null;
    return got.map((x) => ({
      id: x.id, name: x.name || exitPlaceLabel(x.cat), named: !!x.name, label: exitPlaceLabel(x.cat), kind: x.cat, city: x.city || "",
      station: x.cat === "fuel" || x.cat === "truckstop" || x.cat === "services", lon: x.lon, lat: x.lat,
      along: ex.along, lateral: x.dExit, detour: Math.round(150 + (2 * x.dExit) / 8.3), dExit: x.dExit,
      cap: x.cap || null, hgvTagged: x.cat === "parking" || x.cat === "truckstop", fuel: x.cat === "fuel" || null,
      toilets: x.toilets || null, shower: x.shower || null, food: x.food || null, supervised: x.supervised || null, fee: x.fee || null,
      customers: false, src: [x.src], role: "exit",
    }));
  }
  /** lieux du stock proches du tronçon (pré-filtre rapide par rectangle) */
  poolNear(a0, a1) {
    const r = this.route, c = r.coords;
    const s = pointAlong(c, r.cum, Math.max(0, a0 - 3000)).i, e = pointAlong(c, r.cum, Math.min(r.length, a1 + 3000)).i + 1;
    let w = 180, so = 90, ea = -180, n = -90;
    for (let i = s; i <= Math.min(c.length - 1, e); i++) { const [x, y] = c[i]; if (x < w) w = x; if (x > ea) ea = x; if (y < so) so = y; if (y > n) n = y; }
    const m = 0.045;
    return [...this.pool.values()].filter((x) => x.lon > w - m * 1.5 && x.lon < ea + m * 1.5 && x.lat > so - m && x.lat < n + m);
  }
  isSearched(a0, a1) {
    const now = Date.now();
    const iv = this.searched.filter((s) => !s[3] || now - s[2] < 180e3).map((s) => [s[0], s[1]]).sort((a, b) => a[0] - b[0]);
    let x = a0;
    for (const [p, q] of iv) { if (p > x + 1000) break; if (q > x) x = q; }
    return x >= a1 - 1000;
  }
  ensureSearch() {
    for (const k of ["pause", "day"]) {
      const zone = this.zones[k];
      if (!zone || zone.after) continue;
      const res = this.res[k];
      const w = windowOf(zone, this.prof, (res && !res.enough ? 90 : 60) * MIN);
      if (!this.isSearched(w.a0, w.a1)) this.search(w.a0, w.a1);
      // sorties d'autoroute : les 2 dernières heures avant la limite
      if (!zone.overdue && motorwayAt(this.route, zone.aLimit) !== false) {
        const we = windowOf(zone, this.prof, 2 * H);
        const now = Date.now();
        const done = this.exSearched.some((x) => x[0] <= we.a0 + 1000 && x[1] >= zone.aLimit - 1000 && (!x[3] || now - x[2] < 180e3));
        if (!done) this.searchExitsFor(we.a0, zone.aLimit);
      }
    }
  }
  searchExitsFor(a0, a1) {
    const route = this.route;
    const A0 = Math.max(0, a0 - 3000), A1 = Math.min(route.length, a1 + 6000);
    const entry = [A0, A1, Date.now(), false];
    this.exSearched.push(entry);
    searchExits(route, A0, A1).then((items) => {
      for (const j of items) this.junctions.set(j.id, j);
      if (this.route === route) { this.choose(); this.draw(); this.renderPreview(); this.renderPanel(); }
    }).catch((e) => { entry[3] = true; console.warn("sorties d'autoroute :", e.message); });
  }
  search(a0, a1) {
    const route = this.route;
    // un peu de marge : la zone glisse en route selon le trafic
    const A0 = Math.max(0, a0 - 4000), A1 = Math.min(route.length, a1 + 4000);
    const entry = [A0, A1, Date.now(), false];
    this.searched.push(entry);
    this.busy++;
    const refresh = () => { if (this.route === route) { this.choose(); this.draw(); this.renderPreview(); this.renderPanel(); } };
    searchStops(route, A0, A1, (items) => { for (const x of items) this.pool.set(x.id, x); refresh(); })
      .then(({ status }) => {
        Object.assign(this.status, status);
        // une source en échec (Overpass saturé…) : nouvel essai dans 3 min ; l'autre, en cache, ne coûte rien
        if (status.tt === "err" || status.osm === "err") entry[3] = true;
        if (status.tt !== "ok" && status.tt !== "cache" && status.osm !== "ok" && status.osm !== "cache") this.lastErr = Date.now();
      })
      .catch((e) => { entry[3] = true; this.lastErr = Date.now(); console.warn("recherche d'aires :", e.message); })
      .finally(() => { this.busy--; refresh(); });
  }
  retry() { this.searched = []; this.ensureSearch(); this.renderPreview(); this.renderPanel(); }
  findCand(k, id) {
    const res = this.res[k];
    return res && [...res.picks, ...res.others].find((c) => c.id === id);
  }

  /* ===================== carte ===================== */
  addLayers() {
    const map = this.map;
    if (map.getSource("brk-zones")) return;
    map.addSource("brk-zones", { type: "geojson", data: this.zoneData });
    map.addSource("brk-others", { type: "geojson", data: this.otherData });
    map.addSource("brk-mid", { type: "geojson", data: this.midData });
    const before = map.getLayer("route-alt") ? "route-alt" : undefined;
    const col = ["match", ["get", "kind"], "day", COLOR.day, COLOR.pause];
    const z = (stops) => ["interpolate", ["exponential", 1.5], ["zoom"], ...stops.flat()];
    // 1) sous l'itinéraire : halo large et flou + bande pleine (la zone « entoure » la route)
    map.addLayer({ id: "brk-halo", type: "line", source: "brk-zones", layout: ROUND,
      paint: { "line-color": col, "line-width": z([[4, 34], [8, 46], [12, 58], [16, 70], [19, 96]]), "line-blur": z([[4, 10], [12, 16], [16, 20]]),
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 12, 0.4, 16, 0.28] } }, before);
    map.addLayer({ id: "brk-band", type: "line", source: "brk-zones", layout: ROUND,
      paint: { "line-color": col, "line-width": z([[4, 15], [8, 21], [12, 26], [16, 32], [19, 46]]), "line-opacity": ["interpolate", ["linear"], ["zoom"], 12, 0.55, 16, 0.4] } }, before);
    // 2) sur l'itinéraire : le trait lui-même change de couleur dans la zone (les bouchons restent au-dessus)
    const over = map.getLayer("route-jam") ? "route-jam" : map.getLayer("route-arrows") ? "route-arrows" : undefined;
    map.addLayer({ id: "brk-core", type: "line", source: "brk-zones", layout: ROUND,
      paint: { "line-color": col, "line-width": routeWidth(), "line-opacity": 0.95 } }, over);
    // 3) vue éloignée : grand cercle autour de la zone (repérable sur une carte de France)
    map.addLayer({ id: "brk-ring", type: "circle", source: "brk-mid", maxzoom: 9.5,
      paint: { "circle-color": col, "circle-opacity": 0.12, "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 26, 9.5, 46],
        "circle-stroke-color": col, "circle-stroke-width": 3, "circle-stroke-opacity": 0.85 } }, before);
    map.addLayer({ id: "brk-others", type: "circle", source: "brk-others", minzoom: 8,
      paint: { "circle-color": col, "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 5, 14, 9], "circle-stroke-color": "#fff", "circle-stroke-width": 2.5, "circle-opacity": 0.9 } });
  }

  draw() {
    const feats = [], others = [], mids = [];
    const r = this.route;
    if (r) for (const k of ["pause", "day"]) {
      const zone = this.zones[k];
      if (!zone || zone.after) continue;
      const w = this.res[k]?.win || windowOf(zone, this.prof, ZONE_W);
      feats.push({ type: "Feature", properties: { kind: k }, geometry: { type: "LineString", coordinates: sliceLine(r, w.a0, w.a1) } });
      mids.push({ type: "Feature", properties: { kind: k }, geometry: { type: "Point", coordinates: pointAlong(r.coords, r.cum, (w.a0 + w.a1) / 2).p } });
      for (const c of this.res[k]?.others || []) others.push({ type: "Feature", properties: { kind: k, id: c.id }, geometry: { type: "Point", coordinates: [c.lon, c.lat] } });
    }
    this.zoneData = { type: "FeatureCollection", features: feats };
    this.otherData = { type: "FeatureCollection", features: others };
    this.midData = { type: "FeatureCollection", features: mids };
    this.map.getSource("brk-mid")?.setData(this.midData);
    this.map.getSource("brk-zones")?.setData(this.zoneData);
    this.map.getSource("brk-others")?.setData(this.otherData);
    this.drawMarkers();
  }

  drawMarkers() {
    const r = this.route;
    const list = [];
    if (r) for (const k of ["pause", "day"]) for (const c of this.res[k]?.picks || []) list.push([k, c]);
    const key = list.map(([k, c]) => k + c.id + c.role).join("|");
    if (key !== this.mkKey) {
      this.picksMk.forEach((m) => m.remove()); this.picksMk = [];
      this.mkKey = key;
      for (const [k, c] of list) {
        const el = document.createElement("div");
        el.className = `stopmk ${k} ${c.role}`;
        el.setAttribute("role", "button"); el.setAttribute("aria-label", c.name);
        el.innerHTML = c.station ? I.fuel : I.parking;
        el.addEventListener("click", (e) => { e.stopPropagation(); this.focus(this.findCand(k, c.id) || c, k); });
        this.picksMk.push(new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat([c.lon, c.lat]).addTo(this.map));
      }
    }
    // repères de début et de fin de zone
    this.zoneMk.forEach((m) => m.remove()); this.zoneMk = [];
    if (!r) return;
    for (const k of ["pause", "day"]) {
      const zone = this.zones[k];
      if (!zone || zone.after) continue;
      const w = this.res[k]?.win || windowOf(zone, this.prof, ZONE_W);
      const dA = w.tA - zone.t0, dB = w.tB - zone.t0;
      const mk = (a, cls, title, sub) => {
        const el = document.createElement("div");
        el.className = `zmk ${k} ${cls}`;
        el.innerHTML = `<b>${esc(title)}</b><small>${esc(sub)}</small>`;
        el.addEventListener("click", (e) => { e.stopPropagation(); this.openPanel(k); });
        this.zoneMk.push(new maplibregl.Marker({ element: el, anchor: "bottom", offset: [0, -10] }).setLngLat(pointAlong(r.coords, r.cum, a).p).addTo(this.map));
      };
      if (zone.overdue) { mk(w.a0, "start", k === "pause" ? "Pause maintenant" : "Arrête-toi", "au plus vite"); continue; }
      // en route, une zone qui commence sous le camion n'a pas besoin de repère de début (il resterait derrière)
      if (!(this.nav && dA < 60)) mk(w.a0, "start", TXT[k].zone, dA < 60 ? "dès maintenant" : `dans ${fmtDur(dA)}`);
      mk(w.a1, "end", "Limite", `dans ${fmtDur(dB)}`);
    }
    // dernière sortie d'autoroute
    this.exitMk.forEach((m) => m.remove()); this.exitMk = [];
    for (const k of ["pause", "day"]) {
      const ex = this.res[k]?.exit;
      if (!ex) continue;
      const el = document.createElement("div");
      el.className = `exitmk ${ex.mandatory ? "must" : ""}`;
      el.innerHTML = `<b>${ex.mandatory ? "Sortie obligatoire" : "Dernière sortie"}</b><small>${esc(ex.ref ? "Sortie " + ex.ref : exitLabel(ex))}</small>`;
      el.addEventListener("click", (e) => { e.stopPropagation(); this.openPanel(k); });
      this.exitMk.push(new maplibregl.Marker({ element: el, anchor: "bottom", offset: [0, -10] }).setLngLat([ex.lon, ex.lat]).addTo(this.map));
    }
  }

  /** centre la carte sur un lieu et ouvre sa fiche (ajouter comme étape, vue de la rue) */
  focus(c, k) {
    if (!c) return;
    $("stopsPanel").hidden = true;
    this.onFocus?.(c.lon, c.lat);
    this.closePopup();
    const zone = this.zones[k];
    const div = document.createElement("div");
    div.className = "stoppop";
    const isVia = this.isVia(c);
    div.innerHTML = `<b>${esc(c.name)}</b><div class="muted">${esc(this.subOf(c))}</div>
      ${zone ? `<div class="spinfo">${this.infoLine(c, k, zone)}</div>` : ""}
      <div class="tags">${this.tagsHtml(c)}</div>
      <div class="popacts">${isVia ? `<button class="popgo off" data-rm>${I.close}Retirer l'étape</button>` : `<button class="popgo" data-add>${I.flag}Ajouter comme étape</button>`}
      <button class="popstreet" data-street aria-label="Vue de la rue">${STREET_ICON}</button></div>`;
    div.querySelector("[data-add]")?.addEventListener("click", () => {
      this.closePopup();
      this.onAddStop?.({ name: c.name, sub: [c.label, c.city].filter(Boolean).join(" · "), lon: c.lon, lat: c.lat, stop: true });
    });
    div.querySelector("[data-rm]")?.addEventListener("click", () => { this.closePopup(); this.onRemoveVia?.(); });
    div.querySelector("[data-street]").addEventListener("click", () => {
      if (this.nav && (this.getSpeed?.() || 0) > 3) { toast("Vue de la rue disponible à l'arrêt"); return; }
      openStreetView(c.lon, c.lat, { title: c.name });
    });
    this.popup = new maplibregl.Popup({ closeButton: false, maxWidth: "320px", offset: 24, anchor: "bottom" }).setLngLat([c.lon, c.lat]).setDOMContent(div).addTo(this.map);
  }
  closePopup() { this.popup?.remove(); this.popup = null; }
  /** sous-titre d'un lieu : type et commune (le type n'est pas répété quand il sert déjà de nom) */
  subOf(c) { return [c.named ? c.label : "", c.city].filter(Boolean).join(" · ") || "Nom inconnu"; }
  /** ce lieu est-il l'étape ajoutée à l'itinéraire ? */
  isVia(c) { return (this.getVias?.() || []).some((v) => Math.abs(v.lon - c.lon) < 1e-5 && Math.abs(v.lat - c.lat) < 1e-5); }

  /* ===================== textes communs ===================== */
  /** temps de conduite (s) depuis la position actuelle jusqu'au lieu */
  tTo(c, zone) { return Math.max(0, this.prof.at(c.along) - zone.t0); }
  infoLine(c, k, zone) {
    const t = this.tTo(c, zone);
    const eta = Date.now() + (t + (k === "day" && zone.pauseBefore ? PAUSE_LEN : 0)) * 1000;
    const left = zone.limit - t - c.detour / 2;
    const where = this.nav ? `dans ${fmtDist(Math.max(0, c.along - this.along))}` : `à ${fmtDist(c.along)} du départ`;
    return `<b>${esc(where)}</b> · arrivée <b>${fmtClock(eta)}</b> · ${left > 60 ? `il te restera <b>${durTxt(left)}</b>` : "<b>à la limite</b>"}`;
  }
  tagsHtml(c) {
    const t = [];
    t.push(c.detour <= 90 ? ["Sur ta route", "good"] : [`Détour ~${fmtDur(c.detour)}`, c.detour > 420 ? "far" : ""]);
    if (c.cap) t.push([`${c.cap} places PL`, "pl"]); else if (c.hgvTagged) t.push(["Places PL", "pl"]);
    if (c.supervised) t.push(["Sécurisé", "pl"]);
    if (c.fuel) t.push(["Carburant", ""]);
    if (c.food) t.push(["Restauration", ""]);
    if (c.shower) t.push(["Douches", ""]);
    if (c.toilets) t.push(["WC", ""]);
    if (c.fee === "free") t.push(["Gratuit", ""]); else if (c.fee === "paid") t.push(["Payant", ""]); else if (c.fee === "partly") t.push(["En partie payant", ""]);
    if (c.customers) t.push(["Réservé aux clients", ""]);
    return t.map(([x, cls]) => `<span class="tag ${cls}">${esc(x)}</span>`).join("");
  }
  /** résumé d'une zone : « Entre 3 h 30 et 4 h 00 de route · 17:41 – 18:11 » */
  zoneLine(k, zone, w) {
    const plus = k === "day" && zone.pauseBefore ? PAUSE_LEN : 0;
    const dA = w.tA - zone.t0, dB = w.tB - zone.t0;
    return { when: `${fmtClock(Date.now() + (dA + plus) * 1000)} – ${fmtClock(Date.now() + (dB + plus) * 1000)}`,
      drive: dA < 60 ? `D'ici ${fmtDur(dB)} de route` : `Entre ${fmtDur(dA)} et ${fmtDur(dB)} de route`,
      km: this.nav ? `dans ${fmtDist(Math.max(0, w.a0 - this.along))} à ${fmtDist(Math.max(0, w.a1 - this.along))}` : `km ${Math.round(w.a0 / 1000)} à ${Math.round(w.a1 / 1000)}` };
  }
  countTxt(res) {
    if (!res) return "";
    const n = res.picks.length;
    if (!n) return this.busy ? "Recherche des aires…" : "Aucun arrêt trouvé";
    return `${n} choix d'arrêt${this.busy ? " · recherche…" : ""}`;
  }

  /* ===================== aperçu ===================== */
  renderPreview() {
    const box = $("pvBreak");
    if (!box) return;
    if (!this.route) { box.hidden = true; return; }
    const c = this.c, parts = [];
    const vias = this.getVias?.() || [];
    if (vias.length) parts.push(`<div class="viarow"><span class="vico">${I.flag}</span><span class="vtxt"><b>Étape : ${esc(vias[0].name)}</b><small>${esc(vias[0].sub || "Arrêt ajouté à l'itinéraire")}</small></span><button class="iconbtn" data-rmvia aria-label="Retirer l'étape">${I.close}</button></div>`);
    if (!c.isSet && !c.noBreak) {
      parts.push(`<button class="bcard unset" data-edit><span class="bico">${I.cup}</span><span class="btx"><b>Où faire ta pause ?</b><small>Indique ton temps de conduite restant</small></span><span class="bchev">${I.chevron}</span></button>`);
    } else {
      for (const k of ["pause", "day"]) {
        const zone = this.zones[k];
        if (!zone) continue;
        if (zone.after) {
          const what = k === "pause" ? "Pas de pause avant l'arrivée" : "Fin de journée après l'arrivée";
          parts.push(`<button class="bcard ok ${k}" data-edit><span class="bico">${I[TXT[k].ico]}</span><span class="btx"><b>${what}</b><small>Il te restera ${durTxt(zone.spare)} de conduite en arrivant</small></span><span class="bchev">${I.edit}</span></button>`);
          continue;
        }
        const res = this.res[k], w = res?.win || windowOf(zone, this.prof, ZONE_W), zl = this.zoneLine(k, zone, w);
        const title = zone.overdue ? (k === "pause" ? "Pause dépassée : arrête-toi" : "Journée terminée : arrête-toi") : `${TXT[k].title} vers ${zl.when}`;
        const exm = res?.exit?.mandatory ? ` · <b class="exmust">sortie obligatoire : ${esc(res.exit.ref ? "n° " + res.exit.ref : exitLabel(res.exit))}</b>` : "";
        const sub = `${zl.km} · ${this.busy && !res?.picks.length ? `<span class="spin xs"></span>Recherche des aires…` : esc(this.countTxt(res))}${exm}`;
        parts.push(`<button class="bcard ${k}" data-open="${k}"><span class="bico">${I[TXT[k].ico]}</span><span class="btx"><b>${esc(title)}</b><small>${sub}</small></span><span class="bchev">${I.chevron}</span></button>`);
      }
      if (c.noBreak && !this.zones.day) parts.push(`<button class="bline" data-edit>${I.cup}<span>Pas de pause sur ce trajet</span><u>Modifier</u></button>`);
      else if (this.dayFirst) parts.push(`<div class="bnote">Ta journée se termine avant ta prochaine pause.</div>`);
      if (!c.noBreak || this.zones.day) parts.push(`<button class="bline" data-edit>${I.clock}<span>${esc(this.summary())}</span><u>Modifier</u></button>`);
    }
    box.innerHTML = parts.join("");
    box.hidden = false;
    if (!box.onclick) box.onclick = (e) => {
      if (e.target.closest("[data-rmvia]")) return this.onRemoveVia?.();
      if (e.target.closest("[data-edit]")) return this.ask("edit");
      const o = e.target.closest("[data-open]"); if (o) this.openPanel(o.dataset.open);
    };
  }
  /** « Pause dans 3 h 12 · journée 7 h 40 » */
  summary(cl = this.c) {
    const p = [];
    if (cl.noBreak) p.push("pas de pause sur ce trajet");
    else if (cl.breakLeft != null) p.push(cl.breakLeft > 30 ? `pause dans ${fmtDur(cl.breakLeft)}` : "pause maintenant");
    if (cl.dayLeft != null) p.push(cl.dayLeft > 30 ? `journée ${fmtDur(cl.dayLeft)}` : "journée terminée");
    const s = p.join(" · ") || "Non renseigné";
    return s[0].toUpperCase() + s.slice(1);
  }

  /* ===================== liste des choix ===================== */
  bindPanel() {
    $("spTabs").addEventListener("click", (e) => { const b = e.target.closest("[data-k]"); if (b) { this.tab = b.dataset.k; this.renderPanel(); } });
    $("spBody").addEventListener("click", (e) => {
      if (e.target.closest("[data-retry]")) return this.retry();
      if (e.target.closest("[data-edit]")) { $("stopsPanel").hidden = true; return this.ask("edit"); }
      const xb = e.target.closest("[data-xstop]");
      if (xb) {
        const ex = this.res[this.tab]?.exit, list = this.exitPlaces(ex);
        const c = Array.isArray(list) && list.find((x) => x.id === xb.dataset.xstop);
        if (c) this.focus(c, this.tab);
        return;
      }
      const b = e.target.closest("[data-stop]"); if (!b) return;
      const c = this.findCand(this.tab, b.dataset.stop);
      if (c) this.focus(c, this.tab);
    });
  }
  openPanel(k) {
    const ks = ["pause", "day"].filter((x) => this.zones[x]);
    if (!this.route || !ks.length) { this.ask("edit"); return; }
    this.tab = k && this.zones[k] ? k : this.zones.pause && !this.zones.pause.after ? "pause" : ks.find((x) => !this.zones[x].after) || ks[0];
    $("stopsPanel").hidden = false;
    this.renderPanel();
    $("spBody").scrollTop = 0;
  }
  renderPanel() {
    if ($("stopsPanel").hidden) return;
    const ks = ["pause", "day"].filter((x) => this.zones[x]);
    if (!ks.includes(this.tab)) this.tab = ks[0] || "pause";
    const tabs = $("spTabs");
    tabs.hidden = ks.length < 2;
    tabs.innerHTML = ks.map((k) => `<button data-k="${k}" role="tab" class="${k === this.tab ? "on" : ""}" aria-selected="${k === this.tab}">${I[TXT[k].ico]}${TXT[k].title}</button>`).join("");
    $("spTitle").textContent = this.tab === "day" ? "Où finir ta journée" : "Où faire ta pause";
    $("spBody").innerHTML = this.panelHtml(this.tab);
  }
  panelHtml(k) {
    const zone = this.zones[k];
    if (!zone) return `<div class="sempty">Indique ton temps de conduite pour voir où t'arrêter.</div>`;
    if (zone.after) return `<div class="check ok"><div class="chead"><span class="cico">${I.check}</span><span class="ctxt"><b>${k === "pause" ? "Pas de pause nécessaire avant l'arrivée" : "Ta journée ne se termine pas avant l'arrivée"}</b><small>Il te restera ${durTxt(zone.spare)} de conduite en arrivant.</small></span></div></div>`;
    const res = this.res[k], w = res?.win || windowOf(zone, this.prof, ZONE_W), zl = this.zoneLine(k, zone, w);
    let html = `<div class="zsum ${k}"><span class="bico">${I[TXT[k].ico]}</span><span class="btx"><b>${zone.overdue ? "Temps de conduite dépassé : arrête-toi au plus vite" : esc(zl.drive)}</b><small>${esc(zl.km)} · ${esc(zl.when)}</small></span></div>`;
    if (res?.widened) html += `<div class="bnote warnish">Peu d'aires sur ce tronçon : zone élargie à ${esc(fmtDur(res.win.w))} avant ta limite.</div>`;
    if (res && res.picks.length && !res.enough) {
      const miss = res.nStations < 2 ? (res.nStations ? "Une seule station dans la zone" : "Aucune station dans la zone") : "Aucun parking de secours dans la zone";
      html += `<div class="bnote warnish">${miss} : prévois une marge et vérifie sur place.</div>`;
    }
    html += this.exitHtml(k, zone, res);
    if (!res || !res.picks.length) {
      if (this.busy) html += `<div class="loadtxt"><div class="spin sm"></div>Recherche des aires et parkings PL…</div>`;
      else html += `<div class="warn">Aucune aire ni parking PL trouvé dans cette zone${this.lastErr ? " (serveurs indisponibles)" : ""}.<button class="retry" data-retry>${I.refresh}Réessayer</button></div>`;
      return html;
    }
    html += res.picks.map((c) => this.cardHtml(c, k, zone)).join("");
    if (this.busy) html += `<div class="loadtxt"><div class="spin sm"></div>Recherche d'autres lieux…</div>`;
    if (res.others.length) html += `<details class="others"><summary>Autres lieux dans la zone (${res.others.length})</summary>${res.others.map((c) => this.cardHtml(c, k, zone, true)).join("")}</details>`;
    return html;
  }
  /** carte « Dernière sortie » (avant les choix) */
  exitHtml(k, zone, res) {
    const ex = res?.exit;
    if (!ex) return "";
    const t = this.tTo(ex, zone), left = zone.limit - t;
    const where = this.nav ? `dans ${fmtDist(Math.max(0, ex.along - this.along))}` : `à ${fmtDist(ex.along)} du départ`;
    const title = ex.mandatory ? "Dernière sortie obligatoire" : "Dernière sortie avant ta limite";
    const why = ex.mandatory
      ? "Après cette sortie, plus aucune aire sur l'autoroute avant ta limite. Si tu ne t'es pas arrêté avant, sors ici."
      : "Si les aires sont pleines, c'est ta dernière chance de quitter l'autoroute à temps.";
    let html = `<div class="exitc ${ex.mandatory ? "must" : ""}"><div class="exhead"><span class="exico">${I.exit || I.warn}</span>
      <span class="btx"><b>${title}</b><span class="exname">${esc(exitLabel(ex))}</span>
      <small>${esc(where)} · vers <b>${fmtClock(Date.now() + t * 1000)}</b> · il te restera <b>${durTxt(left)}</b></small></span></div>
      <div class="exwhy">${esc(why)}</div>`;
    const places = this.exitPlaces(ex);
    if (places === "loading") html += `<div class="loadtxt"><div class="spin sm"></div>Recherche d'où te garer près de la sortie…</div>`;
    else if (Array.isArray(places) && places.length) {
      html += `<div class="exsub">Se garer près de la sortie (secours)</div>` + places.map((c) => `<button class="exp" data-xstop="${esc(c.id)}">
        <span class="sk backup">${c.station ? I.fuel : I.parking}</span><span class="sct"><b>${esc(c.name)}</b><small>${esc(c.label)} · à ${esc(fmtDist(c.dExit))} de la sortie</small></span></button>`).join("");
    } else if (places) html += `<div class="exsub muted">Aucun lieu trouvé près de la sortie : repère une zone d'activité ou une station en sortant.</div>`;
    return html + `</div>`;
  }
  cardHtml(c, k, zone, small = false) {
    const via = this.isVia(c);
    const role = via ? "Ton étape" : c.role === "station" ? "Station" : c.role === "backup" ? "Secours" : "";
    return `<button class="stopc ${k} ${small ? "small" : ""}" data-stop="${esc(c.id)}">
      <span class="sk ${c.station ? "station" : "backup"}">${c.station ? I.fuel : I.parking}</span>
      <span class="sct"><span class="sname2"><b>${esc(c.name)}</b>${role ? `<span class="srole ${via ? "via" : c.role}">${role}</span>` : ""}</span>
        <small>${esc(this.subOf(c))}</small>
        <span class="sline">${this.infoLine(c, k, zone)}</span>
        ${small ? "" : `<span class="tags">${this.tagsHtml(c)}</span>`}</span></button>`;
  }

  /* ===================== saisie du temps de conduite ===================== */
  bindDialog() {
    const dlg = $("driveDialog");
    $("ddBreak").addEventListener("click", (e) => {
      const st = e.target.closest("[data-st]");
      if (st) {
        const cur = this.selB?.v ?? this.clock.breakLeft ?? BREAK_FULL;
        const base = this.selB?.m === "none" || this.selB?.m == null ? (this.clock.breakLeft ?? BREAK_FULL) : cur;
        this.selB = { m: "step", v: stepQ(base, +st.dataset.st, STEP, BREAK_FULL) };
        return this.renderDialog();
      }
      const b = e.target.closest("[data-v]"); if (!b) return;
      const v = b.dataset.v;
      this.selB = v === "none" ? { m: "none" } : v === "exact" ? { m: "exact", v: this.selB?.v ?? BREAK_FULL } : v === "cur" ? { m: "cur", v: this.clock.breakLeft } : { m: "preset", v: +v };
      this.renderDialog(v === "exact" ? "b" : null);
    });
    $("ddDay").addEventListener("click", (e) => {
      const st = e.target.closest("[data-st]");
      if (st) {
        const base = this.selD?.m === "none" || this.selD?.m == null ? (this.clock.dayLeft ?? DAY_STD) : this.selD.v;
        this.selD = { m: "step", v: stepQ(base, +st.dataset.st, STEP, DAY_EXT) };
        return this.renderDialog();
      }
      const b = e.target.closest("[data-v]"); if (!b) return;
      const v = b.dataset.v;
      this.selD = v === "none" ? { m: "none" } : v === "exact" ? { m: "exact", v: this.selD?.v ?? DAY_STD } : v === "cur" ? { m: "cur", v: this.clock.dayLeft } : { m: "preset", v: +v };
      this.renderDialog(v === "exact" ? "d" : null);
    });
    const exact = (which) => {
      const h = Math.max(0, parseInt($(which + "H").value, 10) || 0), m = Math.max(0, Math.min(59, parseInt($(which + "M").value, 10) || 0));
      const max = which === "ddB" ? BREAK_FULL : DAY_EXT;
      const v = Math.min(max, h * H + m * MIN);
      if (which === "ddB") this.selB = { m: "exact", v }; else this.selD = { m: "exact", v };
      $(which + "Max").hidden = h * H + m * MIN <= max;
    };
    for (const w of ["ddB", "ddD"]) for (const s of ["H", "M"]) $(w + s).addEventListener("input", () => exact(w));
    $("ddPause").onclick = () => { this.selB = { m: "preset", v: BREAK_FULL }; this.renderDialog(); toast("4 h 30 de conduite avant la prochaine pause", 2000); };
    $("ddNewDay").onclick = () => { this.selB = { m: "preset", v: BREAK_FULL }; this.selD = { m: "preset", v: DAY_STD }; this.renderDialog(); toast("Nouvelle journée : 4 h 30 avant la pause, 9 h de conduite", 2400); };
    $("ddGo").onclick = () => this.confirm();
    // fermer sans valider : rien ne change
    new MutationObserver(() => { if (dlg.hidden) this.dlgCb = null; }).observe(dlg, { attributes: true, attributeFilter: ["hidden"] });
  }
  /** kind : "go" (Démarrer), "sim" (Simuler), "edit" (Enregistrer). cb : appelé après validation */
  ask(kind = "edit", cb = null) {
    const c = this.clock;
    this.dlgKind = kind;
    const sugg = c.suggest();
    this.selB = c.noBreak ? { m: "none" } : c.breakLeft != null ? { m: "cur", v: c.breakLeft } : { m: null };
    this.selD = c.dayLeft != null ? { m: "cur", v: c.dayLeft } : { m: "none" };
    const n = $("ddNotice");
    if (sugg === "day") { n.innerHTML = `${I.info}<span>Nouvelle journée ? Touche <b>Nouvelle journée</b> pour repartir avec 4 h 30 avant la pause et 9 h de conduite.</span>`; n.hidden = false; }
    else if (sugg === "pause") { n.innerHTML = `${I.info}<span>À l'arrêt depuis ${esc(fmtDur(c.stoppedFor()))}. Si c'était ta pause, touche <b>J'ai fait ma pause</b>.</span>`; n.hidden = false; }
    else n.hidden = true;
    $("ddGo").innerHTML = kind === "go" ? `<span data-ico="play">${I.play}</span>Démarrer` : kind === "sim" ? "Simuler" : "Enregistrer";
    $("ddTitle").textContent = kind === "edit" ? "Temps de conduite" : "Avant de partir";
    this.renderDialog();
    $("driveDialog").hidden = false;
    this.dlgCb = cb; // après l'ouverture (l'observateur efface le rappel à la fermeture)
  }
  renderDialog(focusExact = null) {
    const c = this.clock;
    const chip = (v, label, on, sub = "") => `<button data-v="${v}" role="radio" aria-checked="${on}" class="${on ? "on" : ""}${sub ? " cur" : ""}">${label}${sub ? `<small>${sub}</small>` : ""}</button>`;
    // réglage par tranches de 15 min : − valeur + , puis raccourcis
    const stepper = (sel, which, empty) => {
      const has = sel.m === "cur" || sel.m === "preset" || sel.m === "exact" || sel.m === "step";
      const v = has ? sel.v : null;
      return `<div class="tstep ${has ? "on" : ""}"><button data-st="-1" aria-label="Moins 15 minutes">−15</button>
        <span class="tval">${v != null ? esc(durTxt(v)) : esc(empty)}${sel.m === "cur" ? "<small>en cours</small>" : ""}</span>
        <button data-st="1" aria-label="Plus 15 minutes">+15</button></div>`;
    };
    const b = this.selB || { m: null };
    let hb = stepper(b, "b", "Choisis");
    hb += `<div class="tquick">` + chip(BREAK_FULL, fmtDur(BREAK_FULL), (b.m === "preset" || b.m === "cur" || b.m === "step") && near(b.v, BREAK_FULL), "après une pause")
      + chip("none", "Pas de pause", b.m === "none", "sur ce trajet") + `</div>`;
    $("ddBreak").innerHTML = hb;
    const d = this.selD || { m: "none" };
    let hd = stepper(d, "d", "Sans");
    hd += `<div class="tquick">` + DAY_PRESETS.map((p) => chip(p, `${p / H} h`, (d.m === "preset" || d.m === "cur" || d.m === "step") && near(d.v, p))).join("") + chip("none", "Sans", d.m === "none") + `</div>`;
    $("ddDay").innerHTML = hd;
    for (const [w, sel] of [["ddB", b], ["ddD", d]]) {
      const box = $(w + "Exact");
      box.hidden = sel.m !== "exact";
      if (sel.m === "exact" && focusExact === w.slice(2).toLowerCase()) {
        const mins = Math.max(0, Math.round((sel.v ?? 0) / MIN));
        $(w + "H").value = Math.floor(mins / 60); $(w + "M").value = String(mins % 60).padStart(2, "0");
        $(w + "Max").hidden = true;
        setTimeout(() => $(w + "H").focus(), 50);
      }
    }
  }
  confirm() {
    const patch = {};
    const b = this.selB || { m: null }, d = this.selD || { m: "none" };
    if (b.m === "none") patch.noBreak = true;
    else if (b.m === "preset" || b.m === "exact" || b.m === "step") patch.breakLeft = b.v;
    else if (b.m === "cur" && this.clock.noBreak) patch.noBreak = false;
    if (d.m === "none") { if (this.clock.dayLeft != null) patch.dayLeft = null; }
    else if (d.m === "preset" || d.m === "exact" || d.m === "step") patch.dayLeft = d.v;
    if (Object.keys(patch).length) this.clock.set(patch);
    const cb = this.dlgCb;
    $("driveDialog").hidden = true;
    this.recompute();
    cb?.();
  }

  /* ===================== navigation ===================== */
  navStart(route, simulate) {
    this.sim = simulate ? this.clock.clone() : null;
    this.nav = true; this.navT0 = Date.now();
    this.spoken = new Set(); this.epoch = this.c.epoch;
    this.setRoute(route, { along0: 0 });
  }
  navStop() {
    this.nav = false; this.sim = null;
    $("breakPill").hidden = true;
    this.closePopup();
  }
  /** à chaque position en navigation (st : état du Navigator) */
  navUpdate(route, st) {
    if (route !== this.route) this.setRoute(route, { along0: st.along });
    this.along = st.along;
    const c = this.c;
    if (c.epoch !== this.epoch) { this.epoch = c.epoch; this.spoken.clear(); this.recompute(); }
    else if (Date.now() - this.lastZoneAt > 15000) this.recompute();
    else this.renderPill();
    if (Date.now() - this.navT0 > 8000) this.checkVoice();
  }
  /** vraie position GPS (toutes les pages) : décompte du temps de conduite */
  tick(p) {
    const moving = this.clock.tick(p);
    if (!this.nav && moving && this.route && Date.now() - this.lastZoneAt > 60000) this.recompute();
  }
  /** simulation : sec secondes de conduite simulée */
  simTick(sec) { this.sim?.advance(sec); }

  renderPill() {
    const pill = $("breakPill");
    const c = this.c;
    if (!this.nav || (!c.isSet)) { pill.hidden = true; return; }
    const parts = [];
    let level = "";
    const lv = (left, w) => (left <= 0 ? "lv-over" : left <= 10 * MIN ? "lv-urgent" : left <= w ? "lv-warn" : "");
    const rank = { "": 0, "lv-warn": 1, "lv-urgent": 2, "lv-over": 3 };
    for (const k of ["pause", "day"]) {
      const left = k === "pause" ? (this.dayFirst ? null : c.breakLeft) : c.dayLeft;
      if (left == null) continue;
      const l = lv(left, this.res[k]?.win?.w || ZONE_W);
      if (rank[l] > rank[level]) level = l;
      parts.push(`<span class="bp ${k} ${l}">${I[TXT[k].ico]}<b>${left > 30 ? esc(fmtDur(left)) : k === "pause" ? "Pause !" : "Stop"}</b></span>`);
    }
    if (!parts.length) { pill.hidden = true; return; }
    const suggest = !this.sim && this.clock.suggest() === "pause";
    const html = suggest ? `<span class="bp done">${I.check}<b>Pause faite ?</b></span>` : parts.join("");
    if (pill.innerHTML !== html) pill.innerHTML = html;
    pill.className = "bpill " + level + (suggest ? " ask" : "");
    pill.setAttribute("aria-label", this.summary() + ". Voir les choix d'arrêt");
    pill.hidden = false;
  }

  /** prochain arrêt conseillé devant le camion (étape ajoutée en priorité) */
  nextStop(k) {
    const res = this.res[k];
    if (!res) return null;
    const ahead = res.picks.filter((c) => c.along > this.along + 300).sort((a, b) => a.along - b.along);
    return ahead[0] || res.others.find((c) => c.along > this.along + 300) || null;
  }
  checkVoice() {
    const c = this.c;
    for (const k of ["pause", "day"]) {
      const left = k === "pause" ? (this.dayFirst ? null : c.breakLeft) : c.dayLeft;
      if (left == null) continue;
      if (this.zones[k]?.after) continue; // arrivée avant la limite : pas de rappel
      const W = this.res[k]?.win?.w || ZONE_W;
      const th = [{ id: "0", at: 0 }, { id: "10", at: 10 * MIN }, { id: "30", at: 30 * MIN }];
      if (W > 30 * MIN + 60) th.push({ id: "zone", at: W });
      // seuil franchi le plus urgent ; les seuils plus larges sont considérés comme dits
      const hit = th.find((x) => left <= x.at);
      if (!hit || this.spoken.has(k + hit.id)) continue;
      for (const x of th) if (x.at >= hit.at) this.spoken.add(k + x.id);
      this.voice.say(this.phrase(k, hit.id, left));
    }
    // dernière sortie obligatoire : à 5 km puis 1,5 km
    for (const k of ["pause", "day"]) {
      const ex = this.res[k]?.exit;
      if (!ex?.mandatory) continue;
      const d = ex.along - this.along;
      const id = d <= 1500 && d > 150 ? "ex1" : d <= 5000 && d > 1500 ? "ex5" : null;
      if (!id || this.spoken.has(k + id + ex.id)) continue;
      this.spoken.add(k + id + ex.id); if (id === "ex1") this.spoken.add(k + "ex5" + ex.id);
      const name = ex.ref ? `la sortie ${ex.ref}` : "la prochaine sortie";
      this.voice.say(`Dernière sortie avant ta limite de conduite : prends ${name}, dans ${spokenDist(Math.max(100, d))}. Après, plus aucune aire avant ta limite.`);
    }
  }
  phrase(k, id, left) {
    const s = this.nextStop(k);
    const stop = s ? ` ${id === "zone" || id === "30" ? "Arrêt conseillé" : "Prochain arrêt"} : ${s.name}, dans ${spokenDist(Math.max(50, s.along - this.along))}.` : "";
    if (k === "pause") {
      if (id === "0") return "Temps de conduite écoulé : arrêtez-vous pour votre pause." + stop;
      if (id === "10") return `Plus que ${spokenDur(left)} avant la pause obligatoire.` + stop;
      if (id === "30") return `Pause dans ${spokenDur(left)}.` + stop;
      return `Zone de pause : il reste ${spokenDur(left)} de conduite.` + stop;
    }
    if (id === "0") return "Temps de conduite de la journée écoulé : arrêtez-vous." + stop;
    if (id === "10") return `Plus que ${spokenDur(left)} de conduite pour aujourd'hui.` + stop;
    if (id === "30") return `Fin de journée dans ${spokenDur(left)}.` + stop;
    return `Zone de fin de journée : il reste ${spokenDur(left)} de conduite.` + stop;
  }

  /** pour le diagnostic */
  diag() {
    const st = Object.entries(this.status).map(([k, v]) => `${k === "tt" ? "TomTom" : "OSM"} ${v}`).join(", ");
    return `${this.summary(this.clock)} · ${this.pool.size} lieux en mémoire${this.official ? ` (dont ${this.official.n} aires Bison Futé)` : ""}${st ? " · " + st : ""}`;
  }
}
