// Favoris : « Maison », « Dépôt » et lieux perso (stockés sur le téléphone).
import { $, esc, toast, dist } from "./util.js";

const KEY = "gpsspl-favs";
export const SPECIAL = { home: { label: "Maison", ico: "home" }, depot: { label: "Dépôt", ico: "depot" } };

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY)) || {};
    return { home: d.home || null, depot: d.depot || null, list: Array.isArray(d.list) ? d.list : [] };
  } catch { return { home: null, depot: null, list: [] }; }
}
let data = load();
const listeners = new Set();
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {}
  listeners.forEach((f) => { try { f(); } catch (e) { console.warn(e); } });
}
const clean = (p) => ({ name: p.name || "Lieu", sub: p.sub || "", lon: +p.lon, lat: +p.lat });
const near = (a, b, m = 40) => a && b && dist([a.lon, a.lat], [b.lon, b.lat]) < m;

export const favs = {
  special(kind) { return data[kind]; },
  list() { return data.list; },
  count() { return (data.home ? 1 : 0) + (data.depot ? 1 : 0) + data.list.length; },
  setSpecial(kind, place) { data = { ...data, [kind]: clean(place) }; save(); },
  clearSpecial(kind) { data = { ...data, [kind]: null }; save(); },
  add(place, label) {
    const f = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), label: (label || place.name || "Favori").trim(), ...clean(place) };
    data = { ...data, list: [f, ...data.list.filter((x) => !near(x, f, 30))].slice(0, 40) };
    save();
    return f;
  },
  rename(id, label) { data = { ...data, list: data.list.map((x) => (x.id === id ? { ...x, label: label.trim() || x.label } : x)) }; save(); },
  remove(id) { data = { ...data, list: data.list.filter((x) => x.id !== id) }; save(); },
  /** Le lieu est-il déjà enregistré ? → { kind: "home"|"depot"|"fav", fav } */
  match(p) {
    if (!p) return null;
    for (const k of ["home", "depot"]) if (near(data[k], p)) return { kind: k, fav: data[k] };
    const f = data.list.find((x) => near(x, p));
    return f ? { kind: "fav", fav: f } : null;
  },
  /** Lieu utilisable comme destination (nom affiché = libellé du favori) */
  asPlace(kind, fav) {
    if (kind === "home" || kind === "depot") return { name: SPECIAL[kind].label, sub: [fav.name, fav.sub].filter(Boolean).join(", "), lon: fav.lon, lat: fav.lat };
    return { name: fav.label || fav.name, sub: fav.label && fav.label !== fav.name ? [fav.name, fav.sub].filter(Boolean).join(", ") : fav.sub, lon: fav.lon, lat: fav.lat };
  },
  onChange(fn) { listeners.add(fn); },
};

/* ---------- fenêtre « Enregistrer ce lieu » ---------- */
let current = null;
export function openSaveDialog(place, { kind = null, renameId = null } = {}) {
  if (!place) return;
  const dlg = $("favDialog");
  const already = renameId ? null : favs.match(place);
  current = { place, kind: kind || (already && already.kind !== "fav" ? already.kind : "fav"), renameId };
  $("favTitle").textContent = renameId ? "Renommer le favori" : "Enregistrer ce lieu";
  $("favPlaceName").textContent = place.name || "Lieu";
  $("favPlaceSub").textContent = place.sub || "";
  $("favKind").hidden = !!renameId;
  $("favName").value = renameId ? (favs.list().find((x) => x.id === renameId)?.label || place.name) : (already?.kind === "fav" ? already.fav.label : place.name || "");
  paintKind();
  dlg.hidden = false;
}
function paintKind() {
  const k = current.kind;
  $("favKind").querySelectorAll("[data-k]").forEach((b) => { b.classList.toggle("on", b.dataset.k === k); b.setAttribute("aria-checked", b.dataset.k === k); });
  $("favNameField").hidden = k !== "fav";
  const old = k !== "fav" && !current.renameId ? favs.special(k) : null;
  const rep = $("favReplace");
  rep.hidden = !(old && !near(old, current.place));
  if (!rep.hidden) rep.innerHTML = `Remplace l'adresse actuelle : <b>${esc(old.name)}</b>`;
}
export function initSaveDialog() {
  $("favKind").addEventListener("click", (e) => {
    const b = e.target.closest("[data-k]"); if (!b || !current) return;
    current.kind = b.dataset.k; paintKind();
  });
  $("favName").addEventListener("keydown", (e) => { if (e.key === "Enter") $("favSave").click(); });
  $("favSave").onclick = () => {
    if (!current) return;
    const { place, kind, renameId } = current;
    if (renameId) { favs.rename(renameId, $("favName").value); toast("Favori renommé"); }
    else if (kind === "home" || kind === "depot") { favs.setSpecial(kind, place); toast(`${SPECIAL[kind].label} enregistré${kind === "home" ? "e" : ""}`); }
    else {
      const m = favs.match(place);
      if (m && m.kind === "fav") favs.remove(m.fav.id);
      favs.add(place, $("favName").value); toast("Ajouté aux favoris");
    }
    $("favDialog").hidden = true; current = null;
  };
}
