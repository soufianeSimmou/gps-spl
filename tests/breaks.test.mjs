// node tests/breaks.test.mjs — pauses obligatoires (breaks.js) : compteur de conduite, zone d'arrêt sur l'itinéraire,
// regroupement des lieux (TomTom / OpenStreetMap / Bison Futé), règle « 2 stations + 1 parking de secours », étapes.
// Hors ligne : un vrai trajet TomTom enregistré (Paris -> Rouen) et des données factices.
import assert from "node:assert/strict";
import fs from "node:fs";
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = globalThis;
let spoken = [];
globalThis.SpeechSynthesisUtterance = function (t) { this.text = t; };
globalThis.speechSynthesis = { getVoices: () => [], speaking: false, pending: false, cancel() {}, speak(u) { spoken.push(u.text); } };
const B = await import("../js/breaks.js");
const U = await import("../js/util.js");
const { parseRoute } = await import("../js/tomtom.js");
const { labelWaypoints } = await import("../js/route.js");
const N = await import("../js/nav.js");

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error("ÉCHEC", name, "\n ", e.message); process.exitCode = 1; } };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} ${a} ≠ ${b} (±${tol})`);
const { H, MIN } = B;

/* ---------- itinéraire synthétique : ligne droite vers le nord, 111 km à 25 m/s ---------- */
const LON = 2.0, LAT0 = 47.0;
const KX = 111195 * Math.cos(47.5 * Math.PI / 180);
function straight(km = 111, speed = 25, waypointAt = null) {
  const coords = [];
  for (let d = 0; d <= km * 1000; d += 100) coords.push([LON, LAT0 + d / 111195]);
  const cum = U.cumulative(coords), length = cum[cum.length - 1];
  const last = coords.length - 1, time = length / speed;
  const man = (idx, type, extra = {}) => ({ type, idx, instruction: "x", length: 0, time: 0, ...extra });
  const maneuvers = [man(0, 1)];
  if (waypointAt != null) maneuvers.push(man(Math.round(waypointAt * 10), 5, { waypoint: true }));
  maneuvers.push(man(last, 4, { instruction: "Vous êtes arrivé.", verbal_pre_transition_instruction: "Vous êtes arrivé à destination." }));
  for (let i = 0; i < maneuvers.length - 1; i++) {
    const L = cum[maneuvers[i + 1].idx] - cum[maneuvers[i].idx];
    maneuvers[i].length = L / 1000; maneuvers[i].time = L / speed;
  }
  return { coords, cum, length, time, maneuvers, bbox: [LON, LAT0, LON, coords[last][1]] };
}
/** point à km du départ, décalé de off mètres (positif = à droite = à l'est en allant vers le nord) */
const at = (km, off = 0) => ({ lon: LON + off / KX, lat: LAT0 + (km * 1000) / 111195 });
const osm = (id, km, off, tags) => ({ type: "way", id, center: at(km, off), tags });

/* ---------- profil de temps ---------- */
const lng = parseRoute(JSON.parse(fs.readFileSync(new URL("./fixtures/tomtom_paris_rouen.json", import.meta.url), "utf8")).routes[0]);
t("profil : 0 au départ, durée TomTom à l'arrivée, croissant", () => {
  const p = B.timeProfile(lng);
  assert.equal(p.at(0), 0);
  near(p.at(lng.length), lng.time, 1);
  near(p.total, lng.time, 1);
  let prev = -1;
  for (let d = 0; d <= lng.length; d += 2000) { const x = p.at(d); assert.ok(x >= prev); prev = x; }
});
t("profil : distAt est l'inverse de at", () => {
  const p = B.timeProfile(lng);
  for (const d of [5000, 40000, 90000, 130000]) near(p.distAt(p.at(d)), d, 5);
});
t("profil : sans temps de manœuvre, vitesse moyenne de l'itinéraire", () => {
  const r = straight(); r.maneuvers.forEach((m) => (m.time = 0));
  const p = B.timeProfile(r);
  near(p.at(r.length / 2), r.time / 2, 2);
});

/* ---------- zones ---------- */
const r1 = straight(), p1 = B.timeProfile(r1); // 111 km en 4 440 s
t("zone : limite 1 h -> tronçon entre 30 et 60 min (45 à 90 km)", () => {
  const z = B.zoneFor(p1, 0, H);
  assert.equal(z.after, false);
  const w = B.windowOf(z, p1, B.ZONE_W);
  near(w.a0, 45000, 50); near(w.a1, 90000, 50);
});
t("zone : limite après l'arrivée -> pas de zone, temps restant à l'arrivée", () => {
  const z = B.zoneFor(p1, 0, 2 * H);
  assert.equal(z.after, true);
  near(z.spare, 2 * H - r1.time, 1);
});
t("zone : 20 min restantes -> la zone commence tout de suite", () => {
  const z = B.zoneFor(p1, 10000, 20 * MIN);
  const w = B.windowOf(z, p1, B.ZONE_W);
  near(w.a0, 10000, 1); near(w.a1, 10000 + 20 * 60 * 25, 50);
});
t("zone : en route, la zone part de la position actuelle", () => {
  const z = B.zoneFor(p1, 10000, H);
  const w = B.windowOf(z, p1, B.ZONE_W);
  near(w.a0, 10000 + 45000, 50); near(w.a1, 10000 + 90000, 50);
  assert.equal(B.zoneFor(p1, 30000, H).after, true); // 30 + 90 km > 111 km : arrivée avant la limite
});
t("zone : limite dépassée -> s'arrêter au plus vite (20 prochaines minutes)", () => {
  const z = B.zoneFor(p1, 20000, -5 * MIN);
  assert.equal(z.overdue, true);
  const w = B.windowOf(z, p1, B.ZONE_W);
  near(w.a0, 20000, 1); near(w.a1, 20000 + 1200 * 25, 50);
});
t("zones : la fin de journée avant la pause remplace la pause", () => {
  const c = new B.DriveClock(null); c.set({ breakLeft: 70 * MIN, dayLeft: 40 * MIN });
  const z = B.planZones(p1, c, 0);
  assert.equal(z.pause, null); assert.equal(z.dayFirst, true); assert.ok(z.day && !z.day.after);
});
t("zones : pause puis fin de journée (+45 min à l'heure d'arrivée)", () => {
  const c = new B.DriveClock(null); c.set({ breakLeft: 30 * MIN, dayLeft: 70 * MIN });
  const z = B.planZones(p1, c, 0);
  assert.ok(z.pause && !z.pause.after); assert.ok(z.day && z.day.pauseBefore);
});
t("zones : « pas de pause sur ce trajet »", () => {
  const c = new B.DriveClock(null); c.set({ breakLeft: 30 * MIN }); c.set({ noBreak: true });
  assert.equal(B.planZones(p1, c, 0).pause, null);
});

/* ---------- compteur de conduite ---------- */
function mkStore() { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; }
t("compteur : décompte en roulant, pas à l'arrêt, enregistré", () => {
  let now = Date.UTC(2026, 11, 1, 8, 0); const store = mkStore();
  const c = new B.DriveClock(store, () => now);
  c.set({ breakLeft: B.BREAK_FULL, dayLeft: B.DAY_STD });
  let p = at(0);
  c.tick({ ...p, speed: 0 });
  for (let i = 1; i <= 600; i++) { now += 1000; p = at(i * 0.022); c.tick({ ...p, speed: 22 }); }  // 10 min à 80 km/h
  near(c.breakLeft, B.BREAK_FULL - 600, 1);
  near(c.dayLeft, B.DAY_STD - 600, 1);
  for (let i = 1; i <= 300; i++) { now += 1000; c.tick({ ...p, speed: 0 }); }                    // 5 min à l'arrêt
  near(c.breakLeft, B.BREAK_FULL - 600, 1);
  c.save();
  const again = new B.DriveClock(store, () => now);
  near(again.breakLeft, B.BREAK_FULL - 600, 1);
});
t("compteur : vitesse GPS absente -> déplacement mesuré (le bruit GPS à l'arrêt ne compte pas)", () => {
  let now = 1e12; const c = new B.DriveClock(null, () => now);
  c.set({ breakLeft: H });
  const p = at(10);
  c.tick({ ...p, speed: null, acc: 10 });
  for (let i = 0; i < 60; i++) { now += 1000; c.tick({ ...at(10, (i % 2 ? 6 : -6)), speed: null, acc: 10 }); }
  near(c.breakLeft, H, 1);
  for (let i = 1; i <= 60; i++) { now += 1000; c.tick({ ...at(10 + i * 0.025), speed: null, acc: 8 }); }
  near(c.breakLeft, H - 60, 2);
});
t("compteur : app en arrière-plan 20 min en roulant -> comptées ; à l'arrêt -> non", () => {
  let now = 1e12; const c = new B.DriveClock(null, () => now);
  c.set({ breakLeft: 2 * H });
  c.tick({ ...at(0), speed: 20 });
  now += 20 * 60e3; c.tick({ ...at(25), speed: 20 });  // 25 km en 20 min
  near(c.breakLeft, 2 * H - 1200, 1);
  now += 50 * 60e3; c.tick({ ...at(25.05), speed: 0 }); // 50 min sans bouger
  near(c.breakLeft, 2 * H - 1200, 1);
  assert.equal(c.suggest(now), "pause");                 // arrêt ≥ 45 min : « J'ai fait ma pause ? »
});
t("compteur : pause faite, nouvelle journée, proposition le lendemain", () => {
  let now = Date.UTC(2026, 11, 1, 15, 0); const c = new B.DriveClock(null, () => now);
  c.set({ breakLeft: 20 * MIN, dayLeft: 2 * H });
  c.pauseDone(); assert.equal(c.breakLeft, B.BREAK_FULL); assert.equal(c.dayLeft, 2 * H);
  c.tick({ ...at(0), speed: 20 }); now += 1000; c.tick({ ...at(0.02), speed: 20 });
  now += 16 * H * 1000;
  assert.equal(c.suggest(now), "day");
  c.newDay(); assert.equal(c.breakLeft, B.BREAK_FULL); assert.equal(c.dayLeft, B.DAY_STD);
});
t("compteur : la simulation travaille sur une copie", () => {
  const c = new B.DriveClock(null); c.set({ breakLeft: H });
  const s = c.clone(); s.advance(600);
  assert.equal(c.breakLeft, H); assert.equal(s.breakLeft, H - 600);
});

/* ---------- lieux : regroupement, côté de la route, choix ---------- */
const elements = [
  osm(1, 80, 120, { highway: "services", name: "Aire A" }),
  osm(2, 80.1, 160, { amenity: "parking", hgv: "designated", "capacity:hgv": "25", toilets: "yes", shower: "yes", fee: "no" }),
  osm(3, 80.05, 180, { amenity: "parking", "capacity:hgv": "15" }),
  osm(4, 60, 90, { highway: "rest_area", name: "Aire C", toilets: "yes" }),
  osm(5, 75, -90, { highway: "services", name: "Aire D (autre sens)" }),
  osm(6, 98, 100, { highway: "services", name: "Aire E (après la limite)" }),
  osm(7, 50, 40, { amenity: "parking", access: "private", hgv: "yes" }),
];
const tt = [
  { id: "b", position: at(70, 300), detourTime: 150, poi: { name: "Relais B", categorySet: [{ id: 7358 }] }, address: { municipality: "Ville B" } },
  { id: "car", position: at(52, 30), detourTime: 30, poi: { name: "Station voitures", categorySet: [{ id: 7311 }] }, vehicleTypes: ["Car"], address: {} },
  { id: "a", position: at(80.02, 140), detourTime: 60, poi: { name: "TotalEnergies Aire A", categorySet: [{ id: 7311 }] }, vehicleTypes: ["Truck", "Car"], address: {} },
];
const raw = () => [...B.fromOsm(elements), ...B.fromTomTom(tt)];
t("OSM : parking privé ignoré, catégories reconnues", () => {
  const x = B.fromOsm(elements);
  assert.equal(x.length, 6);
  assert.deepEqual(x.map((e) => e.cat).sort(), ["parking", "parking", "rest", "services", "services", "services"]);
});
t("TomTom : relais routier, station PL, catégories", () => {
  const x = B.fromTomTom(tt);
  assert.equal(x.find((e) => e.name === "Relais B").cat, "truckstop");
  assert.equal(x.find((e) => e.name === "TotalEnergies Aire A").truck, true);
});
t("regroupement : une aire = aire + parkings PL + station (places additionnées)", () => {
  const cs = B.buildCandidates(r1, raw(), 0, r1.length);
  const a = cs.find((c) => c.name === "Aire A");
  assert.ok(a); assert.equal(a.kind, "services"); assert.equal(a.cap, 40); assert.equal(a.shower, true); assert.equal(a.fuel, true);
  assert.deepEqual(a.src.sort(), ["osm", "tt"]);
  assert.equal(a.side, "right");
});
t("station-service pour voitures seule : écartée", () => {
  assert.ok(!B.buildCandidates(r1, raw(), 0, r1.length).some((c) => c.name === "Station voitures"));
});
t("aire de l'autre côté de l'autoroute : écartée", () => {
  const d = B.buildCandidates(r1, raw(), 0, r1.length).find((c) => /Aire D/.test(c.name));
  assert.equal(d.side, "left"); assert.equal(B.isOpposite(d), true);
});
const zone1 = B.zoneFor(p1, 0, H); // zone 45 -> 90 km
t("choix : 2 stations + 1 parking de secours dans la zone de 30 min", () => {
  const ch = B.chooseStops(B.buildCandidates(r1, raw(), 0, r1.length), zone1, p1);
  assert.equal(ch.widened, false); assert.equal(ch.enough, true);
  assert.deepEqual(ch.picks.map((c) => c.name), ["Aire C", "Relais B", "Aire A"]);
  assert.deepEqual(ch.picks.map((c) => c.role), ["backup", "station", "station"]);
});
t("choix : jamais après la limite, jamais de l'autre côté", () => {
  const ch = B.chooseStops(B.buildCandidates(r1, raw(), 0, r1.length), zone1, p1);
  const all = [...ch.picks, ...ch.others].map((c) => c.name);
  assert.ok(!all.some((x) => /Aire E|Aire D/.test(x)), all.join(", "));
});
t("choix : zone élargie (45 min, 1 h…) quand il manque une station, et c'est signalé", () => {
  const ttNoB = tt.filter((x) => x.id !== "b");
  const more = [...elements, osm(20, 30, 120, { highway: "services", name: "Aire F" })];
  const ch = B.chooseStops(B.buildCandidates(r1, [...B.fromOsm(more), ...B.fromTomTom(ttNoB)], 0, r1.length), zone1, p1);
  assert.equal(ch.widened, true); assert.equal(ch.win.w, 45 * MIN); assert.equal(ch.enough, true);
  assert.ok(ch.picks.some((c) => c.name === "Aire F"));
  assert.ok(ch.win.a0 < ch.core.a0);
});
t("choix : pas le lieu où l'on est déjà (moins de 2 km devant), sauf limite dépassée", () => {
  const els = [osm(40, 0.5, 100, { highway: "services", name: "Ici" }), osm(41, 8, 100, { highway: "services", name: "Plus loin" })];
  const cs = B.buildCandidates(r1, B.fromOsm(els), 0, r1.length);
  const z = B.zoneFor(p1, 0, 20 * MIN);
  assert.deepEqual(B.chooseStops(cs, z, p1).picks.map((c) => c.name), ["Plus loin"]);
  const over = B.zoneFor(p1, 0, -60);
  assert.deepEqual(B.chooseStops(cs, over, p1).picks.map((c) => c.name).sort(), ["Ici", "Plus loin"]);
});
t("choix : moins de 3 lieux même élargi -> ce qui existe, sans en inventer", () => {
  const ch = B.chooseStops(B.buildCandidates(r1, B.fromOsm([elements[3]]), 0, r1.length), zone1, p1);
  assert.equal(ch.enough, false); assert.equal(ch.picks.length, 1); assert.equal(ch.win.w, 60 * MIN); // la fenêtre touche le départ
});
t("choix : 3 choix complétés avec l'autre type s'il n'y a pas de parking de secours", () => {
  const els = [osm(30, 50, 100, { highway: "services", name: "S1" }), osm(31, 65, 100, { highway: "services", name: "S2" }), osm(32, 85, 100, { highway: "services", name: "S3" })];
  const ch = B.chooseStops(B.buildCandidates(r1, B.fromOsm(els), 0, r1.length), zone1, p1);
  assert.equal(ch.picks.length, 3); assert.equal(ch.enough, false);
});
t("Bison Futé : places officielles, sécurisé, nom proche malgré des coordonnées décalées", () => {
  const bf = B.fromBisonFute({ fields: ["lat", "lon", "places", "paid", "secure", "name", "road", "operator"],
    rows: [[at(80.6, 150).lat, at(80.6, 150).lon, 85, 0, 1, "Les Tilleuls", "A0 / Nord", "X"], [at(65, 200).lat, at(65, 200).lon, 30, 30, null, "Les Pins", "A0 / Nord", "X"]] });
  const els = elements.map((e) => (e.id === 1 ? { ...e, tags: { ...e.tags, name: "Aire des Tilleuls" } } : e));
  const cs = B.buildCandidates(r1, [...B.fromOsm(els), ...B.fromTomTom(tt), ...bf], 0, r1.length);
  const a = cs.find((c) => c.name === "Aire des Tilleuls");
  assert.equal(a.cap, 85); assert.equal(a.supervised, true); assert.equal(a.capOfficial, true);
  const pins = cs.find((c) => c.name === "Les Pins");
  assert.ok(pins && pins.kind === "bfaire" && pins.fee === "paid" && pins.cap === 30);
});
t("noms : « Lisses » = « Aire de Lisses », « Aire de la Réserve » = « LA RESERVE »", () => {
  assert.ok(B.sameName("Lisses", "Aire de Lisses"));
  assert.ok(B.sameName("Aire de la Réserve", "LA RESERVE"));
  assert.ok(!B.sameName("Aire de Villabé", "Aire de Lisses"));
});
t("Overpass : boîtes le long du tronçon (pas de « around » sur toute la ligne)", () => {
  const q = B.osmQuery(B.corridorPoints(r1, 40000, 90000, 1000));
  assert.ok(!/around/.test(q));
  assert.ok((q.match(/"highway"="services"/g) || []).length >= 3);
});
t("cache : tronçon déjà cherché reconnu", () => {
  const pts = B.corridorPoints(r1, 40000, 90000, 2000);
  assert.ok(B.covered([{ at: Date.now(), pts }], B.corridorPoints(r1, 50000, 80000, 1500)));
  assert.ok(!B.covered([{ at: Date.now(), pts }], B.corridorPoints(r1, 50000, 100000, 1500)));
  assert.ok(!B.covered([{ at: Date.now() - 2 * 86400e3, pts }], B.corridorPoints(r1, 50000, 80000, 1500)));
});

/* ---------- étapes intermédiaires ---------- */
t("TomTom : étape intermédiaire (WAYPOINT_RIGHT) = manœuvre « étape », pas une arrivée", () => {
  const pts = (a, b) => [{ latitude: a, longitude: 2 }, { latitude: b, longitude: 2 }];
  const route = {
    summary: { travelTimeInSeconds: 200 }, sections: [],
    legs: [{ points: pts(47, 47.001) }, { points: pts(47.001, 47.002) }],
    guidance: { instructions: [
      { maneuver: "DEPART", pointIndex: 0, routeOffsetInMeters: 0, travelTimeInSeconds: 0, message: "Partez" },
      { maneuver: "WAYPOINT_RIGHT", pointIndex: 1, routeOffsetInMeters: 111, travelTimeInSeconds: 100, message: "Vous avez atteint votre étape" },
      { maneuver: "ARRIVE", pointIndex: 2, routeOffsetInMeters: 222, travelTimeInSeconds: 200, message: "Vous êtes arrivé" },
    ] },
  };
  const r = parseRoute(route);
  const w = r.maneuvers[1];
  assert.equal(w.waypoint, true); assert.equal(w.type, 5); assert.equal(w.passive, false);
  labelWaypoints(r, [{ name: "Aire de Test" }]);
  assert.equal(w.instruction, "Étape : Aire de Test");
  assert.match(w.verbal_pre_transition_instruction, /votre étape, Aire de Test, sur la droite/);
  assert.ok(!r.maneuvers[2].waypoint);
});
t("guidage : l'étape est annoncée, l'arrivée n'est déclarée qu'au bout du trajet", () => {
  const r = straight(20, 25, 10);
  labelWaypoints(r, [{ name: "Aire de Test" }]);
  const nav = new N.Navigator(r);
  spoken = [];
  let arrivedAt = null, now = 1e12; Date.now = () => now;
  for (let d = 0; d <= r.length; d += 25) {
    now += 1000;
    const p = U.pointAlong(r.coords, r.cum, d).p;
    const st = nav.update({ lon: p[0], lat: p[1], speed: 25, acc: 5, heading: 0 });
    if (st.arrived && arrivedAt == null) arrivedAt = d;
  }
  assert.ok(spoken.some((x) => /votre étape, Aire de Test/.test(x)), spoken.join(" | "));
  assert.ok(spoken.some((x) => /Vous êtes à votre étape/.test(x)), spoken.join(" | "));
  assert.ok(arrivedAt > r.length - 100, "arrivée à " + arrivedAt);
});


/* ---------- dernière sortie d'autoroute ---------- */
t("dernière sortie : obligatoire quand plus aucune aire après", () => {
  const r = straight(111, 25); r.motorways = [[0, r.length]];
  const prof = B.timeProfile(r);
  const zone = B.zoneFor(prof, 0, 3600, "pause");                 // limite à 90 km (25 m/s)
  const j = (km, ref) => ({ id: "jx:" + ref, ref, name: "Ville " + ref, lon: LON, lat: LAT0 + km * 1000 / 111195 });
  const exits = B.exitsOnRoute(r, [j(40, "10"), j(70, "11"), j(88, "12"), j(100, "13")], 0, r.length);
  assert.equal(exits.length, 4);
  // 88 km : moins de 6 min de marge avant la limite (90 km = 3 600 s) -> la dernière utile est la 11 (70 km)
  const stops = [{ along: 50000, detour: 60, side: "right", lateral: 50, kind: "services" }];
  const ex = B.lastExit(r, prof, zone, exits, stops);
  assert.equal(ex.ref, "11"); assert.equal(ex.mandatory, true);
  // une aire sur la route après la sortie 11 et avant la limite : plus obligatoire
  const ex2 = B.lastExit(r, prof, zone, exits, [...stops, { along: 80000, detour: 60, side: "right", lateral: 50, kind: "services" }]);
  assert.equal(ex2.ref, "11"); assert.equal(ex2.mandatory, false);
});
t("dernière sortie : rien si la limite n'est pas sur autoroute", () => {
  const r = straight(111, 25); r.motorways = [[0, 50000]];
  const prof = B.timeProfile(r);
  const zone = B.zoneFor(prof, 0, 3600, "pause");
  const exits = B.exitsOnRoute(r, [{ id: "jx:1", ref: "1", lon: LON, lat: LAT0 + 40000 / 111195 }], 0, r.length);
  assert.equal(B.lastExit(r, prof, zone, exits, []), null);
});
t("sorties : jonction de l'autre chaussée (40 m) ignorée, doublons fusionnés", () => {
  const r = straight(50, 25);
  const off = (km, m) => [LON + m / KX, LAT0 + km * 1000 / 111195];
  const [a, b] = off(20, 40), [c, d] = off(30, 5), [e, f] = off(30.05, 3);
  const ex = B.exitsOnRoute(r, [{ id: "x1", ref: "", lon: a, lat: b }, { id: "x2", ref: "", lon: c, lat: d }, { id: "x3", ref: "7", lon: e, lat: f }], 0, r.length);
  assert.equal(ex.length, 1); assert.equal(ex[0].ref, "7");
});
t("lieux près d'une sortie : priorité parking PL / relais, pas la bretelle", () => {
  const j = { lon: 2, lat: 47 };
  const at = (m) => [2 + m / KX, 47];
  const items = [
    { id: "a", cat: "fuel", lon: at(800)[0], lat: 47 }, { id: "b", cat: "zone", lon: at(1500)[0], lat: 47 },
    { id: "c", cat: "parking", lon: at(2500)[0], lat: 47 }, { id: "d", cat: "fuel", lon: at(30)[0], lat: 47 },
    { id: "e", cat: "fuel", lon: at(9000)[0], lat: 47 },
  ];
  const got = B.rankNearExit(items, j, 3).map((x) => x.id);
  assert.deepEqual(got, ["c", "a", "b"]);
});
t("entrées d'aires, péages et échangeurs : pas des sorties", () => {
  const n = (id, tags) => ({ type: "node", id, lat: 47, lon: 2, tags: { highway: "motorway_junction", ...tags } });
  const got = B.fromJunctions([n(1, { name: "Aire de Beaune-Tailly" }), n(2, {}), n(3, { ref: "24", name: "Beaune" }), n(4, { name: "Échangeur de Beaune" }), n(5, { name: "Nuits-Saint-Georges" })]);
  assert.deepEqual(got.map((j) => j.id), ["jx:3", "jx:5"]);
});
t("libellé de sortie", () => {
  assert.equal(B.exitLabel({ ref: "24", name: "Beaune" }), "Sortie 24 – Beaune");
  assert.equal(B.exitLabel({ ref: "", to: "Lyon;Mâcon" }), "Sortie – Lyon");
});

console.log(`breaks : ${n} cas OK`);
