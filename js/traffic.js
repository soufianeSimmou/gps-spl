// Trafic temps réel TomTom : routes colorées selon la fluidité + incidents (accidents, travaux, fermetures).
import { tomtomKey } from "./config.js";
import { esc, fetchJson, toast } from "./util.js";
import { ttTraffic } from "./tomtom.js";

const CAT = { // iconCategory TomTom -> [libellé, couleur]
  0: ["Incident", "#8a94a6"], 1: ["Accident", "#ff3b30"], 2: ["Brouillard", "#8a94a6"], 3: ["Conditions dangereuses", "#ff9500"],
  4: ["Pluie", "#5aa7ff"], 5: ["Verglas", "#5aa7ff"], 6: ["Bouchon", "#ff9500"], 7: ["Voie fermée", "#ff9500"],
  8: ["Route fermée", "#c4001a"], 9: ["Travaux", "#f5b700"], 10: ["Vent fort", "#8a94a6"], 11: ["Inondation", "#5aa7ff"], 14: ["Véhicule en panne", "#ff9500"],
};
const LAYERS = ["traffic-flow", "incident-line", "incident-pt"];
const REFRESH_MS = 120000;   // fluidité + incidents : toutes les 2 min au plus
const KEEP_MS = 180000;      // zone d'incidents déjà chargée : gardée 3 min

export class TrafficLayer {
  constructor(map, button, getTheme) {
    this.map = map; this.btn = button; this.getTheme = getTheme;
    this.on = localStorage.getItem("gpsspl-traffic") !== "0" && !!tomtomKey(); // activé par défaut si une clé existe
    this.area = null; this.fetchedAt = 0; this.data = { type: "FeatureCollection", features: [] };
    this.calls = 0;          // requêtes incidents (diagnostic)
    this.suspended = false;  // quota épuisé / clé refusée : couches masquées jusqu'au prochain essai
    button.classList.toggle("on", this.on);
    button.onclick = () => this.toggle();
    // Pas de requête à chaque mouvement de carte : en navigation la carte bouge à chaque position GPS.
    // On attend que la carte soit immobile 1,5 s, et la zone chargée est large (voir loadIncidents).
    map.on("moveend", () => { clearTimeout(this.t); this.t = setTimeout(() => this.loadIncidents(), 1500); });
    // tuiles de fluidité refusées (403/429) : on suspend proprement au lieu d'afficher une carte vide en silence
    map.on("error", (e) => {
      const st = e.error?.status;
      if (e.sourceId === "traffic-flow" && (st === 403 || st === 429)) this.suspend({ status: st, message: e.error?.message || "" });
    });
    setInterval(() => this.refresh(), REFRESH_MS);
  }
  tiles() {
    // tuiles vectorielles « relative » : toutes les routes suivies par TomTom ;
    // traffic_level = vitesse actuelle / vitesse normale (0 à 1)
    return [`https://api.tomtom.com/traffic/map/4/tile/flow/relative/{z}/{x}/{y}.pbf?key=${tomtomKey()}&t=${Math.floor(Date.now() / REFRESH_MS)}`];
  }
  visible() { return this.on && !this.suspended; }
  setVisibility() {
    for (const id of LAYERS) if (this.map.getLayer(id)) this.map.setLayoutProperty(id, "visibility", this.visible() ? "visible" : "none");
  }
  addLayers(beforeId) {
    const map = this.map;
    if (map.getSource("traffic-flow")) return;
    map.addSource("traffic-flow", { type: "vector", tiles: this.tiles(), minzoom: 6, maxzoom: 18 });
    const lvl = ["coalesce", ["get", "traffic_level"], 1];
    const vis = this.visible() ? "visible" : "none";
    map.addLayer({ id: "traffic-flow", type: "line", source: "traffic-flow", "source-layer": "Traffic flow", minzoom: 7,
      // ralenti partout ; fluide (vert) seulement sur les grands axes pour ne pas surcharger la carte
      filter: ["any", ["==", ["get", "road_closure"], true], ["<", lvl, 0.75],
        ["match", ["get", "road_type"], ["Motorway", "International road", "Major road"], true, false]],
      layout: { visibility: vis, "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["case", ["==", ["get", "road_closure"], true], "#8b0016",
          ["<", lvl, 0.15], "#a50013", ["<", lvl, 0.35], "#ff3b30", ["<", lvl, 0.6], "#ff9500", ["<", lvl, 0.75], "#ffcc00", "#22c55e"],
        "line-width": ["interpolate", ["linear"], ["zoom"], 7, 1.5, 12, 3, 16, 6, 18, 9],
        "line-opacity": ["case", [">=", lvl, 0.75], 0.55, 0.9],
      } }, beforeId);
    map.addSource("incidents", { type: "geojson", data: this.data });
    // routes fermées : seulement de près (sinon des taches rouges couvrent l'aperçu d'un long trajet)
    map.addLayer({ id: "incident-line", type: "line", source: "incidents", minzoom: 10, filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "cat"], 8]],
      layout: { visibility: vis, "line-cap": "round" }, paint: { "line-color": "#c4001a", "line-width": 5, "line-dasharray": [1, 1.5] } });
    map.addLayer({ id: "incident-pt", type: "circle", source: "incidents", filter: ["==", ["geometry-type"], "Point"], minzoom: 9,
      layout: { visibility: vis },
      paint: { "circle-color": ["get", "color"], "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 5, 15, 10], "circle-stroke-color": "#fff", "circle-stroke-width": 2.5 } });
    map.on("click", "incident-pt", (e) => {
      const p = e.features[0].properties;
      const delay = p.delay > 60 ? `<div>Retard : ${Math.round(p.delay / 60)} min</div>` : "";
      new maplibregl.Popup({ closeButton: false, maxWidth: "260px" }).setLngLat(e.lngLat)
        .setHTML(`<div class="restr-pop"><b>${esc(p.label)}</b>${esc(p.desc)}${p.where ? `<div class="muted">${esc(p.where)}</div>` : ""}${delay}</div>`).addTo(map);
    });
  }
  toggle() {
    if (!this.on && !tomtomKey()) { toast("Ajoute ta clé TomTom dans « Mon véhicule » pour voir le trafic", 4000); return; }
    this.on = !this.on;
    localStorage.setItem("gpsspl-traffic", this.on ? "1" : "0");
    this.btn.classList.toggle("on", this.on);
    if (this.on && this.suspended && !ttTraffic.blocked()) this.suspended = false;
    this.setVisibility();
    if (this.on && this.suspended) toast(`Trafic indisponible pour l'instant (${ttTraffic.reason}). Nouvel essai automatique.`, 4500);
    else if (this.on) { this.loadIncidents(true); toast("Trafic activé : vert = fluide, orange/rouge = ralenti", 3500); }
    else toast("Trafic désactivé", 2000);
  }
  /** Quota épuisé ou clé refusée : masque le trafic, prévient une fois, réessaie plus tard (refresh) */
  suspend(e) {
    ttTraffic.note(e);
    if (this.suspended) return;
    this.suspended = true;
    this.setVisibility();
    const mins = Math.max(1, Math.round((ttTraffic.until - Date.now()) / 60000));
    toast(`Trafic TomTom indisponible (${ttTraffic.reason || "erreur"}) : masqué, nouvel essai dans ${mins} min.`, 5000);
  }
  /** À appeler quand la clé change */
  keyChanged() {
    const has = !!tomtomKey();
    ttTraffic.reset(); this.suspended = false;
    if (has && !this.on) this.toggle();
    if (!has && this.on) this.toggle();
    this.map.getSource("traffic-flow")?.setTiles(this.tiles());
    this.setVisibility();
    this.area = null; this.fetchedAt = 0; this.loadIncidents(true);
  }
  refresh() {
    if (!this.on) return;
    if (this.suspended) {
      if (ttTraffic.blocked()) return;
      this.suspended = false; this.setVisibility(); // nouvel essai
    }
    if (typeof document !== "undefined" && document.hidden) return; // app en arrière-plan : rien à afficher
    this.map.getSource("traffic-flow")?.setTiles(this.tiles());
    this.loadIncidents(true);
  }
  /** Incidents de la zone visible : zone élargie (au moins ~25 x 25 km) gardée 3 min, 1 requête / 2 min au plus */
  async loadIncidents(force = false) {
    if (!this.on || this.suspended || this.busy || !tomtomKey() || this.map.getZoom() < 9.5) return;
    if (ttTraffic.blocked()) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const b = this.map.getBounds();
    const cur = { s: b.getSouth(), w: b.getWest(), n: b.getNorth(), e: b.getEast() };
    const inside = this.area && this.area.s <= cur.s && this.area.w <= cur.w && this.area.n >= cur.n && this.area.e >= cur.e;
    const age = Date.now() - this.fetchedAt;
    if (inside && age < (force ? REFRESH_MS - 20000 : KEEP_MS)) return;
    if (age < 20000) { // jamais plus d'une requête toutes les 20 s (carte déplacée sans arrêt) : on réessaiera
      clearTimeout(this.t); this.t = setTimeout(() => this.loadIncidents(), 20100 - age);
      return;
    }
    // zone élargie (en navigation la vue est petite : on prend large pour couvrir la route devant),
    // bornée à ~ 90 x 90 km (limite TomTom : 10 000 km²)
    const cy = (cur.n + cur.s) / 2, cx = (cur.e + cur.w) / 2;
    const hy = Math.min(Math.max((cur.n - cur.s) * 0.8, 0.12), 0.4), hx = Math.min(Math.max((cur.e - cur.w) * 0.8, 0.17), 0.6);
    const area = { s: cy - hy, w: cx - hx, n: cy + hy, e: cx + hx };
    const fields = "{incidents{type,geometry{type,coordinates},properties{iconCategory,magnitudeOfDelay,events{description},from,to,delay,roadNumbers}}}";
    const url = `https://api.tomtom.com/traffic/services/5/incidentDetails?key=${tomtomKey()}&bbox=${area.w.toFixed(4)},${area.s.toFixed(4)},${area.e.toFixed(4)},${area.n.toFixed(4)}&fields=${encodeURIComponent(fields)}&language=fr-FR&timeValidityFilter=present`;
    this.busy = true;
    this.fetchedAt = Date.now(); // compte aussi les échecs (pas de rafale de requêtes si le réseau est mauvais)
    try {
      this.calls++;
      const d = await fetchJson(url, {}, 15000);
      const feats = [];
      for (const inc of d?.incidents || []) {
        const p = inc.properties || {}, g = inc.geometry;
        const [label, color] = CAT[p.iconCategory] || CAT[0];
        const props = { cat: p.iconCategory, label, color, desc: (p.events || []).map((e) => e.description).join(" · "),
          where: [p.roadNumbers?.join(" "), p.from && p.to ? `${p.from} → ${p.to}` : p.from].filter(Boolean).join(" · "), delay: p.delay || 0 };
        if (!g || p.iconCategory === 6) continue; // bouchons : déjà visibles via les routes colorées
        const first = g.type === "Point" ? g.coordinates : g.coordinates[0];
        feats.push({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: first } });
        if (g.type === "LineString") feats.push({ type: "Feature", properties: props, geometry: g });
      }
      this.data = { type: "FeatureCollection", features: feats };
      this.map.getSource("incidents")?.setData(this.data);
      this.area = area;
    } catch (e) {
      if (e.status === 403 || e.status === 429) this.suspend(e);
      else console.warn("incidents :", e.message);
    } finally { this.busy = false; }
  }
}
