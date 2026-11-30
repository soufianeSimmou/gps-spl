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

export function chipText() {
  const v = vehicle;
  const f = (x) => String(x).replace(".", ",");
  const truck = `<svg viewBox="0 0 24 24"><path d="M1.5 6.5h12v9h-12zM13.5 9.5h4.5l3 3.2v2.8h-7.5"/><circle cx="5.5" cy="17" r="1.8"/><circle cx="17" cy="17" r="1.8"/></svg>`;
  return `${truck}<span>${f(v.weight)} t · ${f(v.height.toFixed(2))} m · ${f(v.length)} m</span>${v.hazmat ? '<span class="adr">ADR</span>' : ""}`;
}

/* ---- panneau ---- */
const fields = { vHeight: "height", vWidth: "width", vLength: "length", vWeight: "weight", vAxle: "axle", vAxles: "axles", vSpeed: "topSpeed" };

export function initVehiclePanel(onChange) {
  const sel = $("vPreset");
  sel.innerHTML = Object.entries(PRESETS).map(([k, p]) => `<option value="${k}">${p.label}</option>`).join("");
  const fill = (v) => {
    for (const [id, key] of Object.entries(fields)) $(id).value = v[key] == null ? "" : String(v[key]).replace(".", ",");
    $("vHazmat").checked = !!v.hazmat;
  };
  sel.onchange = () => { if (sel.value !== "custom") fill({ ...vehicle, ...PRESETS[sel.value] }); };
  Object.keys(fields).forEach((id) => $(id).addEventListener("input", () => (sel.value = "custom")));
  $("vHazmat").addEventListener("change", () => (sel.value = "custom"));

  $("vehChip").onclick = open;
  function open() {
    sel.value = vehicle.preset; fill(vehicle);
    $("vEngine").value = vehicle.engine || "tomtom";
    $("vKey").value = tomtomKey();
    $("vTolls").checked = vehicle.avoidTolls; $("vHighways").checked = vehicle.avoidHighways; $("vFerry").checked = vehicle.avoidFerry;
    $("vehPanel").hidden = false;
  }
  $("vSave").onclick = () => {
    const v = { preset: sel.value };
    for (const [id, key] of Object.entries(fields)) v[key] = num($(id).value);
    const bad = [["height", 1.5, 5], ["width", 1.5, 4], ["length", 4, 30], ["weight", 3, 100], ["axle", 1, 20], ["axles", 2, 12], ["topSpeed", 30, 130]]
      .find(([k, a, b]) => v[k] == null || v[k] < a || v[k] > b);
    if (bad) return toast("Valeur invalide : vérifie les dimensions");
    Object.assign(v, { hazmat: $("vHazmat").checked, avoidTolls: $("vTolls").checked, avoidHighways: $("vHighways").checked, avoidFerry: $("vFerry").checked, engine: $("vEngine").value });
    const newKey = $("vKey").value.trim();
    if (newKey && !/^[A-Za-z0-9]{20,64}$/.test(newKey)) return toast("Clé TomTom invalide");
    const keyChanged = newKey !== tomtomKey();
    setTomtomKey(newKey);
    vehicle = { ...vehicle, ...v };
    localStorage.setItem(KEY, JSON.stringify(vehicle));
    $("vehPanel").hidden = true;
    onChange(keyChanged);
  };
  return open;
}
