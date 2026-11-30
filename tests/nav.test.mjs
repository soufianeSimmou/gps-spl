// node tests/nav.test.mjs — guidage vocal (nav.js + tomtom.js) sur deux vrais itinéraires TomTom enregistrés :
// Lyon urbain 16 km (rond-points) et Paris -> Rouen 147 km (autoroute). Conduite simulée, GPS bruité.
import assert from "node:assert/strict";
import fs from "node:fs";
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = globalThis;
// synthèse vocale simulée : durée ~ longueur du texte ; repère les annonces coupées
let T = 0, until = 0, cur = null, log = [];
globalThis.SpeechSynthesisUtterance = function (t) { this.text = t; };
globalThis.speechSynthesis = {
  getVoices: () => [],
  get speaking() { return T < until; }, get pending() { return false; },
  cancel() { if (T < until && cur) cur.cut = true; until = T; },
  speak(u) { const start = Math.max(T, until); cur = { t: T, text: u.text }; log.push(cur); until = start + 0.6 + u.text.length * 0.065; },
};
Date.now = () => 1.7e12 + T * 1000;
const U = await import("../js/util.js");
const { parseRoute } = await import("../js/tomtom.js");
const N = await import("../js/nav.js");

let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const offset = (p, brg, dm) => { const k = Math.PI / 180, b = (brg + 90) * k; return [p[0] + dm * Math.sin(b) / (111195 * Math.cos(p[1] * k)), p[1] + dm * Math.cos(b) / 111195]; };
/** roule le long de r depuis d0 (m) ; vitesse = celle prévue par TomTom ; renvoie l'écart max de temps restant */
function drive(r, d0 = 0, nav = new N.Navigator(r)) {
  const ms = r.maneuvers; let d = d0, worst = 0; const samples = [];
  while (d < r.length && T < 1e5) {
    let k = 0; while (k + 1 < ms.length && r.cum[ms[k + 1].idx] <= d) k++;
    const v = ms[k].time ? Math.min(26, ms[k].length * 1000 / ms[k].time) : 10;
    const a = U.pointAlong(r.coords, r.cum, d), b = U.pointAlong(r.coords, r.cum, Math.min(d + 15, r.length));
    const p = offset(a.p, U.bearing(a.p, b.p), (rnd() - 0.5) * 8);
    const st = nav.update({ lon: p[0], lat: p[1], speed: v, acc: 6, heading: U.bearing(a.p, b.p) });
    if (T % 30 === 0) samples.push([T, st.remTime]);
    d += v; T++;
  }
  for (const [t, rem] of samples) worst = Math.max(worst, Math.abs(rem - (T - t)));
  return worst;
}
const load = (f) => parseRoute(JSON.parse(fs.readFileSync(new URL(`./fixtures/${f}.json`, import.meta.url), "utf8")).routes[0]);
let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error("ÉCHEC", name, "\n ", e.message); process.exitCode = 1; } };

/* ---- Lyon urbain ---- */
const urb = load("tomtom_lyon_urbain");
T = 0; until = 0; log = [];
const etaUrb = drive(urb);
const urbLog = log;
t("urbain : aucune annonce coupée", () => assert.equal(urbLog.filter((e) => e.cut).length, 0));
t("urbain : sortie de rond-point dite au moment de la manœuvre", () => assert.ok(urbLog.some((e) => e.text === "Au rond-point, prenez la deuxième sortie.")));
t("urbain : français corrigé (« première sortie », « sur Rue »)", () => {
  assert.ok(!urbLog.some((e) => /premier sortie|tout droit à /.test(e.text)));
  assert.ok(urbLog.some((e) => /première sortie/.test(e.text)));
});
t("urbain : pas de barre oblique ni de route européenne à l'oral", () => assert.ok(!urbLog.some((e) => /\/|\bE ?\d/.test(e.text))));
t("urbain : aucune phrase répétée à moins de 15 s", () => {
  for (let i = 1; i < urbLog.length; i++) for (let j = 0; j < i; j++) if (urbLog[j].text === urbLog[i].text) assert.ok(urbLog[i].t - urbLog[j].t >= 15, urbLog[i].text);
});
t("urbain : temps restant juste (±60 s)", () => assert.ok(etaUrb < 60, `écart ${etaUrb} s`));
t("urbain : « Prenez l'autoroute » redondant retiré, « Suivez … vers Strasbourg » gardé", () => {
  assert.ok(!urb.maneuvers.some((m) => /^Prenez l'autoroute A46/.test(m.instruction)));
  assert.ok(urb.maneuvers.some((m) => /Suivez .*STRASBOURG/.test(m.instruction)));
});
t("urbain : message combiné seulement si la manœuvre suivante est proche (≤ 300 m)", () => {
  for (const m of urb.maneuvers) if (/ puis /.test(m.verbal_pre_transition_instruction)) assert.ok(m.length <= 0.3, m.verbal_pre_transition_instruction);
});

/* ---- Paris -> Rouen (autoroute) ---- */
const lng = load("tomtom_paris_rouen");
T = 0; until = 0; log = [];
const etaLong = drive(lng);
const longLog = log;
t("autoroute : aucune annonce coupée", () => assert.equal(longLog.filter((e) => e.cut).length, 0));
t("autoroute : sortie annoncée à ~2 km puis ~500 m", () => {
  assert.ok(longLog.some((e) => /^Dans 2 kilomètres, prenez la sortie sur A139/.test(e.text)));
  assert.ok(longLog.some((e) => /^Dans (400|500) mètres, prenez la sortie sur A139/.test(e.text)));
});
t("autoroute : « Continuez sur N kilomètres » après une manœuvre", () => assert.ok(longLog.some((e) => /^Continuez sur \d+(,5)? kilomètres\.$/.test(e.text))));
t("autoroute : temps restant juste (±90 s sur 2 h)", () => assert.ok(etaLong < 90, `écart ${etaLong} s`));
t("autoroute : arrivée annoncée une fois", () => assert.equal(longLog.filter((e) => /^Vous êtes arrivé/.test(e.text)).length, 1));

/* ---- recalcul : nouveau Navigator en cours de route ---- */
T = 0; until = 0; log = [];
const nav2 = new N.Navigator(lng);
const p = U.pointAlong(lng.coords, lng.cum, 40000).p, q = U.pointAlong(lng.coords, lng.cum, 40015).p;
nav2.along = 40000; nav2.seg = p ? U.pointAlong(lng.coords, lng.cum, 40000).i : 0;
nav2.update({ lon: p[0], lat: p[1], speed: 25, acc: 5, heading: U.bearing(p, q) });
t("recalcul : la prochaine indication est donnée tout de suite", () => assert.ok(log.length === 1 && /^(Continuez sur|Dans)/.test(log[0].text), log.map((e) => e.text).join(" | ")));

/* ---- seuils ---- */
t("seuils : plus tôt à 90 km/h qu'en ville", () => {
  const a = N.thresholds(25), b = N.thresholds(8);
  assert.ok(a.far >= 1800 && a.near >= 400 && a.now >= 100);
  assert.ok(b.far <= 700 && b.near <= 200);
});
t("distances dites", () => {
  assert.equal(U.spokenDist(1500), "1,5 kilomètre");
  assert.equal(U.spokenDist(2400), "2,5 kilomètres");
  assert.equal(U.spokenDist(180), "200 mètres");
});
console.log(process.exitCode ? "nav : ÉCHECS" : `nav : ${n} cas OK`);
