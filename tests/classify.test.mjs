// node tests/classify.test.mjs  — tests de classify() (tags OSM -> interdit / autorisé pour un SPL 44 t)
import assert from "node:assert/strict";
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const { classify, parseConditional } = await import("../js/restrictions.js");

const mon10 = new Date(2026, 10, 30, 10, 0);   // lundi 30/11/2026 10:00
const mon21 = new Date(2026, 10, 30, 21, 0);   // lundi 21:00
const sun12 = new Date(2026, 10, 29, 12, 0);   // dimanche 12:00
const mon02 = new Date(2026, 10, 30, 2, 0);    // lundi 02:00 (nuit de dimanche)
let n = 0;
const t = (name, tags, now, exp) => {
  const c = classify(tags, now);
  const got = c ? { block: c.block, local: !!c.local } : null;
  try { assert.deepEqual(got && { block: got.block, ...(exp && "local" in exp ? { local: got.local } : {}) }, exp); n++; }
  catch (e) { console.error("ÉCHEC", name, JSON.stringify(tags), "->", c); process.exitCode = 1; }
};
assert.deepEqual(parseConditional("no @ (weight>7.5)"), [{ value: "no", cond: "weight>7.5" }]);
assert.deepEqual(parseConditional("none @ (Apr-Sep Su 10:00-19:30; Oct-Mar Su 10:00-18:00); 3.5 @ wet").map((r) => r.value), ["none", "3.5"]);

// poids simples
t("3,5 t", { maxweightrating: "3.5" }, mon10, { block: true, local: false });
t("44 t", { maxweight: "44" }, mon10, { block: false });
t("hgv=no", { hgv: "no" }, mon10, { block: true });
// M7 Lyon : interdit aux PL de plus de 7,5 t
t("hgv:conditional weight>7.5", { highway: "motorway", "hgv:conditional": "no @ (weight>7.5)" }, mon10, { block: true });
t("hgv:conditional weight>50", { "hgv:conditional": "no @ (weight>50)" }, mon10, null);
// desserte : bloquant (transit) mais « local »
t("3,5 t sauf livraison", { maxweightrating: "3.5", "maxweightrating:conditional": "none @ delivery" }, mon10, { block: true, local: true });
t("3,5 t sauf desserte", { maxweightrating: "3.5", "maxweightrating:conditional": "no @ destination" }, mon10, { block: true, local: true });
t("3,5 t sauf (agri, desserte, bus)", { maxweightrating: "3.5", "maxweightrating:conditional": "none @ (agricultural, destination, psv)" }, mon10, { block: true, local: true });
t("3,5 t sauf (livraison OU desserte)", { maxweightrating: "3.5", "maxweightrating:conditional": "none @ (delivery OR destination)" }, mon10, { block: true, local: true });
t("3,5 t sauf permis", { maxweightrating: "3.5", "maxweightrating:conditional": "no @ permit" }, mon10, { block: true, local: false });
t("3,5 t sauf desserte 6-11h", { maxweightrating: "3.5", "maxweightrating:conditional": "no @ destination 06:00-11:00" }, mon10, { block: true, local: true });
t("hauteur 3,5 + poids sauf desserte -> pas local", { maxheight: "3.5", maxweightrating: "3.5", "maxweightrating:conditional": "none @ destination" }, mon10, { block: true, local: false });
t("hgv=destination", { hgv: "destination" }, mon10, { block: true, local: true });
t("hgv=private (info)", { hgv: "private" }, mon10, { block: false });
// conditions horaires
t("PL interdits Lu-Ve 7-19h (10h)", { "hgv:conditional": "no @ (Mo-Fr 07:00-19:00)" }, mon10, { block: true });
t("PL interdits Lu-Ve 7-19h (21h)", { "hgv:conditional": "no @ (Mo-Fr 07:00-19:00)" }, mon21, null);
t("PL interdits Th-Su 22-06 (lundi 2h)", { "hgv:conditional": "no @ (Th-Su 22:00-06:00)" }, mon02, { block: true });
t("PL interdits dimanche", { "hgv:conditional": "no @ (Su,PH 11:00-18:00)" }, sun12, { block: true });
t("PL autorisés 4-11h", { hgv: "no", "hgv:conditional": "yes @ 04:00-11:00" }, mon10, null);
t("PL autorisés 4-11h (21h)", { hgv: "no", "hgv:conditional": "yes @ 04:00-11:00" }, mon21, { block: true });
t("limite horaire", { "maxweight:conditional": "7.5 @ (Mo-Fr 07:00-19:00)" }, mon10, { block: true });
t("limite horaire (nuit)", { "maxweight:conditional": "7.5 @ (Mo-Fr 07:00-19:00)" }, mon21, null);
t("limite levée la nuit", { maxweight: "12", "maxweight:conditional": "none @ (20:00-06:00)" }, mon21, null);
t("access destination >3,5 t", { "access:conditional": "destination @ (weight>3.5)" }, mon10, { block: true, local: true });
t("access agricole léger", { "access:conditional": "yes @ (agricultural AND weight < 1.5)" }, mon10, null);
t("motor_vehicle horaire (non PL) ignoré", { "motor_vehicle:conditional": "no @ (Su,PH 11:00-18:00)" }, sun12, null);
t("plage de dates", { "hgv:conditional": "no @ (2026 Nov 20-2026 Dec 05)" }, mon10, { block: true });
t("condition inconnue ignorée", { "hgv:conditional": "no @ (snow)" }, mon10, null);
t("vitesse conditionnelle ignorée", { "maxspeed:hgv:conditional": "90 @ (weight>3.5)" }, mon10, null);
console.log(process.exitCode ? "classify : ÉCHECS" : `classify : ${n} cas OK`);
