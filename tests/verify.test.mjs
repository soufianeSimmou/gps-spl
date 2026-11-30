// node tests/verify.test.mjs — tests de la détection « rue interdite empruntée » (verify.js), hors ligne.
// Géométries synthétiques en mètres autour d'un point de Paris ; Overpass est simulé.
import assert from "node:assert/strict";
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const V = await import("../js/verify.js");
const { cumulative } = await import("../js/util.js");

const LON0 = 2.35, LAT0 = 48.85, KX = 111195 * Math.cos(LAT0 * Math.PI / 180), KY = 111195;
const ll = ([x, y]) => [LON0 + x / KX, LAT0 + y / KY];
/** polyligne en mètres -> points tous les ~10 m (comme un tracé réel) */
const line = (pts, step = 10) => {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1], n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / step));
    for (let k = 0; k < n; k++) out.push([ax + (bx - ax) * k / n, ay + (by - ay) * k / n]);
  }
  out.push(pts[pts.length - 1]);
  return out.map(ll);
};
const route = (pts, engine = "osm") => { const coords = line(pts); const cum = cumulative(coords); return { coords, cum, length: cum[cum.length - 1], engine }; };
let nextId = 1;
const way = (pts, tags) => ({ type: "way", id: nextId++, tags: { highway: "residential", ...tags }, geometry: pts.map(ll).map(([lon, lat]) => ({ lon, lat })) });
const W35 = { maxweightrating: "3.5" };
const now = new Date(2026, 10, 30, 10, 0);
let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error("ÉCHEC", name, "\n ", e.message); process.exitCode = 1; } };
const ids = (v) => v.map((x) => x.id).sort();

/* ---------- matchViolations (géométrie pure) ---------- */
t("rue interdite empruntée", () => {
  const w = way([[-100, 0], [100, 0]], W35), r = way([[-300, 0], [-100, 0]]), r2 = way([[100, 0], [300, 0]]);
  const v = V.matchViolations(route([[-300, 0], [300, 0]]), [w, r, r2], now);
  assert.deepEqual(ids(v), [w.id]);
  assert.ok(v[0].along > 180 && v[0].runs.length === 1 && !v[0].atEnd && !v[0].local);
});
t("simple croisement (rue perpendiculaire)", () => {
  const w = way([[0, -100], [0, 100]], W35), r = way([[-300, 0], [300, 0]]);
  assert.deepEqual(V.matchViolations(route([[-300, 0], [300, 0]]), [w, r], now), []);
});
t("rue parallèle à 6 m (contre-allée interdite)", () => {
  const w = way([[-150, 6], [150, 6]], W35), r = way([[-300, 0], [300, 0]], { highway: "primary" });
  assert.deepEqual(V.matchViolations(route([[-300, 0], [300, 0]]), [w, r], now), []);
});
t("tunnel limité en hauteur sous la route empruntée", () => {
  const w = way([[-200, 2], [200, 2]], { maxheight: "3.5", tunnel: "yes", layer: "-1", highway: "trunk" });
  const r = way([[-300, 0], [300, 0]], { highway: "primary" });
  assert.deepEqual(V.matchViolations(route([[-300, 0], [300, 0]]), [w, r], now), []);
});
t("pont interdit qui passe au-dessus", () => {
  const w = way([[0, -80], [0, 80]], { ...W35, bridge: "yes", layer: "1" }), r = way([[-300, 0], [300, 0]]);
  assert.deepEqual(V.matchViolations(route([[-300, 0], [300, 0]]), [w, r], now), []);
});
t("sens unique interdit, tracé en sens inverse sur l'autre chaussée", () => {
  const w = way([[-150, 4], [150, 4]], { ...W35, oneway: "yes" }); // vers l'est
  assert.deepEqual(V.matchViolations(route([[300, 0], [-300, 0]]), [w], now), []); // tracé vers l'ouest
  assert.deepEqual(ids(V.matchViolations(route([[-300, 4], [300, 4]]), [w], now)), [w.id]); // même sens : empruntée
});
t("rue courte (20 m) empruntée", () => {
  const w = way([[0, 0], [20, 0]], W35), a = way([[-200, 0], [0, 0]]), b = way([[20, 0], [200, 0]]);
  assert.deepEqual(ids(V.matchViolations(route([[-200, 0], [200, 0]]), [a, w, b], now)), [w.id]);
});
t("frôlement de 15 m d'une longue rue au carrefour : pas empruntée", () => {
  const w = way([[0, 0], [0, 400]], W35), r = way([[-300, 0], [300, 0]]);
  assert.deepEqual(V.matchViolations(route([[-300, 0], [-15, 0], [0, 15], [15, 0], [300, 0]]), [w, r], now), []);
});
t("M7 : interdit aux PL > 7,5 t (hgv:conditional)", () => {
  const w = way([[-200, 0], [200, 0]], { highway: "motorway", "hgv:conditional": "no @ (weight>7.5)" });
  const v = V.matchViolations(route([[-300, 0], [300, 0]]), [w], now);
  assert.equal(v.length, 1); assert.match(v[0].reason, /Interdit PL/);
});
t("trottoir / piste cyclable ignorés", () => {
  const w = way([[-200, 0], [200, 0]], { highway: "cycleway", maxweight: "3.5" });
  assert.deepEqual(V.matchViolations(route([[-300, 0], [300, 0]]), [w], now), []);
});
t("desserte : rue « sauf livraisons » marquée local", () => {
  const w = way([[-100, 0], [100, 0]], { ...W35, "maxweightrating:conditional": "none @ delivery" });
  const v = V.matchViolations(route([[-300, 0], [300, 0]]), [w], now);
  assert.equal(v.length, 1); assert.equal(v[0].local, true);
});

/* ---------- findViolations / verifyAndFix avec Overpass simulé ---------- */
let fake = { elements: [] }, opCalls = 0;
globalThis.fetch = async (u) => {
  if (!String(u).includes("interpreter")) throw new Error("réseau interdit dans les tests : " + u);
  opCalls++;
  return new Response(JSON.stringify({ osm3s: { timestamp_osm_base: new Date().toISOString() }, elements: fake.elements }), { status: 200 });
};
const tests2 = [];
const ta = (name, fn) => tests2.push([name, fn]);

ta("desserte à l'arrivée : autorisée (pas de violation)", async () => {
  V.clearVerifyCache();
  const w = way([[150, 0], [300, 0]], { ...W35, "maxweightrating:conditional": "none @ destination" });
  const w2 = way([[0, 0], [140, 0]], { hgv: "destination" }); // s'enchaîne (10 m de rue normale)
  fake = { elements: [w, w2, way([[-300, 0], [0, 0]])] };
  const d = await V.findViolationsDetailed(route([[-300, 0], [300, 0]]));
  assert.deepEqual(d.violations, []);
  assert.deepEqual(ids(d.allowed), [w.id, w2.id].sort());
});
ta("desserte au milieu du trajet : bloquante (transit)", async () => {
  V.clearVerifyCache();
  const w = way([[-100, 0], [100, 0]], { ...W35, "maxweightrating:conditional": "none @ destination" });
  fake = { elements: [w, way([[-400, 0], [-100, 0]]), way([[100, 0], [400, 0]])] };
  const d = await V.findViolationsDetailed(route([[-400, 0], [400, 0]]));
  assert.deepEqual(ids(d.violations), [w.id]); assert.equal(d.violations[0].local, true);
});
ta("verifyAndFix : rue évitée après recalcul", async () => {
  V.clearVerifyCache();
  const w = way([[-100, 0], [100, 0]], W35);
  fake = { elements: [w, way([[-300, 0], [-100, 0]]), way([[100, 0], [300, 0]])] };
  let got = null;
  const res = await V.verifyAndFix(route([[-300, 0], [300, 0]], "tomtom"), async (ex) => { got = ex; return route([[-300, 0], [-300, 200], [300, 200], [300, 0]], "tomtom"); });
  assert.ok(got && got.length >= 1 && got.length <= 10);
  assert.deepEqual(res.avoided.map((x) => x.id), [w.id]);
  assert.deepEqual(res.remaining, []);
});
ta("verifyAndFix TomTom : 10 zones max, une par rue d'abord", async () => {
  V.clearVerifyCache();
  // 12 rues interdites de 300 m à la suite : 12 zones principales + des zones supplémentaires
  const ws = []; for (let k = 0; k < 12; k++) ws.push(way([[k * 300, 0], [k * 300 + 300, 0]], W35));
  fake = { elements: ws };
  let got = null;
  const res = await V.verifyAndFix(route([[-50, 0], [3650, 0]], "tomtom"), async (ex) => { got = ex; return route([[-50, 0], [-50, 300], [3650, 300], [3650, 0]], "tomtom"); });
  assert.equal(got.length, 10);
  // chaque zone envoyée est sur une rue différente (zones principales d'abord)
  const centerX = got.map((ring) => ((ring[0][0] + ring[2][0]) / 2 - LON0) * KX);
  assert.equal(new Set(centerX.map((x) => Math.floor(x / 300))).size, 10);
  assert.equal(res.exclusions.length, 10);
});
ta("verifyAndFix : rue impossible à éviter -> un seul recalcul, signalée", async () => {
  V.clearVerifyCache();
  const w = way([[-100, 0], [100, 0]], W35);
  fake = { elements: [w, way([[-300, 0], [-100, 0]]), way([[100, 0], [300, 0]])] };
  let calls = 0;
  const res = await V.verifyAndFix(route([[-300, 0], [300, 0]], "tomtom"), async () => { calls++; const r = route([[-300, 0], [300, 0]], "tomtom"); r.exclusionsIgnored = true; return r; });
  assert.equal(calls, 1);
  assert.deepEqual(res.remaining.map((x) => x.id), [w.id]);
  assert.deepEqual(res.avoided, []);
});
ta("verifyAndFix : recalcul en échec -> violations signalées (pas d'erreur)", async () => {
  V.clearVerifyCache();
  const w = way([[-100, 0], [100, 0]], W35);
  fake = { elements: [w] };
  const res = await V.verifyAndFix(route([[-300, 0], [300, 0]]), async () => { throw new Error("Aucun itinéraire autorisé"); });
  assert.deepEqual(res.remaining.map((x) => x.id), [w.id]);
});
ta("verifyAndFix Valhalla : jusqu'à 20 zones", async () => {
  V.clearVerifyCache();
  const ws = []; for (let k = 0; k < 12; k++) ws.push(way([[k * 300, 0], [k * 300 + 300, 0]], W35));
  fake = { elements: ws };
  let got = null;
  await V.verifyAndFix(route([[-50, 0], [3650, 0]]), async (ex) => { got = ex; return route([[-50, 0], [-50, 300], [3650, 300], [3650, 0]]); });
  assert.equal(got.length, 20);
});
ta("cache : un recalcul qui reprend le même tracé ne réinterroge pas Overpass", async () => {
  V.clearVerifyCache();
  fake = { elements: [way([[-300, 0], [300, 0]])] };
  await V.findViolations(route([[-300, 0], [300, 0]]));
  const c1 = opCalls; // (overpass() interroge plusieurs serveurs en parallèle : on compare avant / après)
  await V.findViolations(route([[-250, 0], [280, 0]]));
  assert.equal(opCalls, c1);
  await V.findViolations(route([[-300, 0], [0, 0], [0, 300]])); // nouvelle portion : nouvelle requête
  assert.ok(opCalls > c1);
});
for (const [name, fn] of tests2) { try { await fn(); n++; } catch (e) { console.error("ÉCHEC", name, "\n ", e.message); process.exitCode = 1; } }
console.log(process.exitCode ? "verify : ÉCHECS" : `verify : ${n} cas OK`);
