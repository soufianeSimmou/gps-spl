import { $, num, toast } from "./util.js";
import { tomtomKey, setTomtomKey } from "./config.js";

export const PRESETS = {
  semi: { label: "SPL – Semi-remorque 44 t", height: 4.0, width: 2.55, length: 16.5, weight: 44, axle: 11.5, axles: 5, hazmat: false },
  citerne: { label: "SPL – Citerne ADR 44 t", height: 3.8, width: 2.55, length: 16.5, weight: 44, axle: 11.5, axles: 5, hazmat: true },
  megatrailer: { label: "SPL – Méga-remorque (4,00 m+)", height: 4.2, width: 2.55, length: 16.5, weight: 44, axle: 11.5, axles: 5, hazmat: false },
  train: { label: "Porteur + remorque 44 t", height: 4.0, width: 2.55, length: 18.75, weight: 44, axle: 11.5, axles: 5, hazmat: false },
  porteur: { label: "PL – Porteur 19 t", height: 3.8, width: 2.55, length: 12.0, weight: 19, axle: 11.5, axles: 2, hazmat: false },
  custom: { label: "Personnalisé" },
};

const KEY = "gpsspl-vehicle";
const DEFAULT = { preset: "semi", ...PRESETS.semi, avoidTolls: false, avoidHighways: false, avoidFerry: true, topSpeed: 90, engine: "tomtom" };

export let vehicle = load();
function load() {
  try { return { ...DEFAULT, ...JSON.parse(localStorage.getItem(KEY)) }; } catch { return { ...DEFAULT }; }
}
function store(patch) {
  vehicle = { ...vehicle, ...patch };
  localStorage.setItem(KEY, JSON.stringify(vehicle));
}

/** Options "truck" pour le moteur Valhalla */
export function costing() {
  const v = vehicle;
  return {
    height: v.height, width: v.width, length: v.length, weight: v.weight,
    axle_load: v.axle, axle_count: v.axles, hazmat: !!v.hazmat,
    use_tolls: v.avoidTolls ? 0 : 0.5,
    use_highways: v.avoidHighways ? 0 : 1,
    use_ferry: v.avoidFerry ? 0 : 0.5,
    top_speed: v.topSpeed || 90,
  };
}

const f = (x) => String(x).replace(".", ",");
const TRUCK = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M1.5 6.5h12v9h-12zM13.5 9.5h4.5l3 3.2v2.8h-7.5"/><circle cx="5.5" cy="17" r="1.8"/><circle cx="17" cy="17" r="1.8"/></svg>`;

export function chipText() {
  const v = vehicle;
  return `${TRUCK}<span>${f(v.weight)} t · ${f(v.height.toFixed(2))} m · ${f(v.length)} m</span>${v.hazmat ? '<span class="adr">ADR</span>' : ""}`;
}
/** Résumés pour le menu */
export function vehicleSummary() {
  const v = vehicle;
  const name = v.preset && v.preset !== "custom" ? PRESETS[v.preset].label : "Personnalisé";
  return `${name} · ${f(v.height.toFixed(2))} m${v.hazmat ? " · ADR" : ""}`;
}
export function routeSummary() {
  const v = vehicle;
  const av = [v.avoidTolls && "péages", v.avoidHighways && "autoroutes", v.avoidFerry && "ferries"].filter(Boolean);
  return `${v.engine === "osm" ? "OpenStreetMap" : "TomTom + trafic"} · ${av.length ? "évite " + av.join(", ") : "aucun évitement"}`;
}

/* ---- pages « Mon véhicule » et « Itinéraire » du menu ---- */
const fields = { vHeight: "height", vWidth: "width", vLength: "length", vWeight: "weight", vAxle: "axle", vAxles: "axles", vSpeed: "topSpeed" };

/**
 * onChange({ what: "vehicle" | "prefs" | "key", keyChanged }) est appelé après chaque enregistrement.
 * Renvoie { fillVehicle, fillRoute } pour remplir les pages à l'ouverture.
 */
export function initVehiclePanel(onChange) {
  const sel = $("vPreset");
  sel.innerHTML = Object.entries(PRESETS).map(([k, p]) => `<option value="${k}">${p.label}</option>`).join("");
  const fill = (v) => {
    for (const [id, key] of Object.entries(fields)) $(id).value = v[key] == null ? "" : String(v[key]).replace(".", ",");
    $("vHazmat").checked = !!v.hazmat;
  };
  sel.onchange = () => { if (sel.value !== "custom") fill({ ...vehicle, ...PRESETS[sel.value] }); };
  Object.keys(fields).filter((id) => id !== "vSpeed").forEach((id) => $(id).addEventListener("input", () => (sel.value = "custom")));
  $("vHazmat").addEventListener("change", () => (sel.value = "custom"));

  function fillVehicle() { sel.value = vehicle.preset; fill(vehicle); document.querySelectorAll("#menu .field.bad").forEach((e) => e.classList.remove("bad")); }
  $("vSave").onclick = () => {
    const v = { preset: sel.value };
    for (const [id, key] of Object.entries(fields)) v[key] = num($(id).value);
    const limits = { height: [1.5, 5], width: [1.5, 4], length: [4, 30], weight: [3, 100], axle: [1, 20], axles: [2, 12], topSpeed: [30, 130] };
    let firstBad = null;
    for (const [id, key] of Object.entries(fields)) {
      const [a, b] = limits[key];
      const bad = v[key] == null || v[key] < a || v[key] > b;
      $(id).closest(".field").classList.toggle("bad", bad);
      if (bad && !firstBad) firstBad = $(id);
    }
    if (firstBad) { firstBad.focus(); return toast("Valeur invalide : vérifie le champ en rouge"); }
    store({ ...v, hazmat: $("vHazmat").checked });
    onChange({ what: "vehicle" });
  };

  /* préférences d'itinéraire : enregistrées dès qu'on les touche */
  function fillRoute() {
    $("vTolls").checked = vehicle.avoidTolls; $("vHighways").checked = vehicle.avoidHighways; $("vFerry").checked = vehicle.avoidFerry;
    paintEngine();
    $("vKey").value = tomtomKey();
  }
  const paintEngine = () => document.querySelectorAll("#vEngine [data-v]").forEach((b) => {
    const on = b.dataset.v === (vehicle.engine || "tomtom");
    b.classList.toggle("on", on); b.setAttribute("aria-checked", on);
  });
  for (const [id, key] of [["vTolls", "avoidTolls"], ["vHighways", "avoidHighways"], ["vFerry", "avoidFerry"]])
    $(id).addEventListener("change", () => { store({ [key]: $(id).checked }); onChange({ what: "prefs" }); });
  $("vEngine").addEventListener("click", (e) => {
    const b = e.target.closest("[data-v]"); if (!b || b.dataset.v === vehicle.engine) return;
    store({ engine: b.dataset.v }); paintEngine(); onChange({ what: "prefs" });
  });
  $("vKey").addEventListener("change", () => {
    const newKey = $("vKey").value.trim();
    if (newKey && !/^[A-Za-z0-9]{20,64}$/.test(newKey)) { toast("Clé TomTom invalide"); $("vKey").value = tomtomKey(); return; }
    const before = tomtomKey();
    setTomtomKey(newKey);
    const keyChanged = before !== tomtomKey();
    $("vKey").value = tomtomKey();
    if (keyChanged) { toast("Clé TomTom enregistrée"); onChange({ what: "key", keyChanged: true }); }
  });
  return { fillVehicle, fillRoute };
}
