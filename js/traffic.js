// Trafic temps réel TomTom : routes colorées selon la fluidité + incidents (accidents, travaux, fermetures).
import { tomtomKey } from "./config.js";
import { toast } from "./util.js";
import { esc, fetchJson } from "./util.js";

const CAT = { // iconCategory TomTom -> [libellé, couleur]
  0: ["Incident", "#8a94a6"], 1: ["Accident", "#ff3b30"], 2: ["Brouillard", "#8a94a6"], 3: ["Conditions dangereuses", "#ff9500"],
  4: ["Pluie", "#5aa7ff"], 5: ["Verglas", "#5aa7ff"], 6: ["Bouchon", "#ff9500"], 7: ["Voie fermée", "#ff9500"],
  8: ["Route fermée", "#c4001a"], 9: ["Travaux", "#f5b700"], 10: ["Vent fort", "#8a94a6"], 11: ["Inondation", "#5aa7ff"], 14: ["Véhicule en panne", "#ff9500"],
};

export class TrafficLayer {
  constructor(map, button, getTheme) {
    this.map = map; this.btn = button; this.getTheme = getTheme;
    this.on = localStorage.getItem("gpsspl-traffic") !== "0" && !!tomtomKey(); // activé par défaut si une clé existe
    this.area = null; this.fetchedAt = 0; this.data = { type: "FeatureCollection", features: [] };
    button.classList.toggle("on", this.on);
    button.onclick = () => this.toggle();
    map.on("moveend", () => { clearTimeout(this.t); this.t = setTimeout(() => this.loadIncidents(), 1500); });
    setInterval(() => this.refresh(), 120000); // le trafic change : rafraîchir toutes les 2 min
  }
  tiles() {
    // tuiles vectorielles « relative » : toutes les routes suivies par TomTom ;
    // traffic_level = vitesse actuelle / vitesse normale (0 à 1)
    return [`https://api.tomtom.com/traffic/map/4/tile/flow/relative/{z}/{x}/{y}.pbf?key=${tomtomKey()}&t=${Math.floor(Date.now() / 120000)}`];
  }
  addLayers(beforeId) {
    const map = this.map;
    if (map.getSource("traffic-flow")) return;
    map.addSource("traffic-flow", { type: "vector", tiles: this.tiles(), minzoom: 6, maxzoom: 18 });
    const lvl = ["coalesce", ["get", "traffic_level"], 1];
    map.addLayer({ id: "traffic-flow", type: "line", source: "traffic-flow", "source-layer": "Traffic flow", minzoom: 7,
      // ralenti partout ; fluide (vert) seulement sur les grands axes pour ne pas surcharger la carte
      filter: ["any", ["==", ["get", "road_closure"], true], ["<", lvl, 0.75],
        ["match", ["get", "road_type"], ["Motorway", "International road", "Major road"], true, false]],
      layout: { visibility: this.on ? "visible" : "none", "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["case", ["==", ["get", "road_closure"], true], "#8b0016",
          ["<", lvl, 0.15], "#a50013", ["<", lvl, 0.35], "#ff3b30", ["<", lvl, 0.6], "#ff9500", ["<", lvl, 0.75], "#ffcc00", "#22c55e"],
        "line-width": ["interpolate", ["linear"], ["zoom"], 7, 1.5, 12, 3, 16, 6, 18, 9],
        "line-opacity": ["case", [">=", lvl, 0.75], 0.55, 0.9],
      } }, beforeId);
    map.addSource("incidents", { type: "geojson", data: this.data });
    map.addLayer({ id: "incident-line", type: "line", source: "incidents", filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "cat"], 8]],
      layout: { visibility: this.on ? "visible" : "none", "line-cap": "round" }, paint: { "line-color": "#c4001a", "line-width": 5, "line-dasharray": [1, 1.5] } });
    map.addLayer({ id: "incident-pt", type: "circle", source: "incidents", filter: ["==", ["geometry-type"], "Point"], minzoom: 9,
      layout: { visibility: this.on ? "visible" : "none" },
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
    for (const id of ["traffic-flow", "incident-line", "incident-pt"]) if (this.map.getLayer(id)) this.map.setLayoutProperty(id, "visibility", this.on ? "visible" : "none");
    if (this.on) { this.loadIncidents(true); toast("Trafic activé : vert = fluide, orange/rouge = ralenti", 3500); }
    else toast("Trafic désactivé", 2000);
  }
  /** À appeler quand la clé change */
  keyChanged() {
    const has = !!tomtomKey();
    if (has && !this.on) this.toggle();
    if (!has && this.on) this.toggle();
    this.map.getSource("traffic-flow")?.setTiles(this.tiles());
    this.area = null; this.loadIncidents(true);
  }
  refresh() {
    if (!this.on) return;
    this.map.getSource("traffic-flow")?.setTiles(this.tiles());
    this.loadIncidents(true);
  }
  /** Incidents de la zone visible (requête limitée : on charge une zone élargie et on la garde 3 min) */
  async loadIncidents(force = false) {
    if (!this.on || this.busy || !tomtomKey() || this.map.getZoom() < 9.5) return;
    const b = this.map.getBounds();
    const cur = { s: b.getSouth(), w: b.getWest(), n: b.getNorth(), e: b.getEast() };
    const inside = this.area && this.area.s <= cur.s && this.area.w <= cur.w && this.area.n >= cur.n && this.area.e >= cur.e;
    if (inside && !force && Date.now() - this.fetchedAt < 180000) return;
    if (force && inside && Date.now() - this.fetchedAt < 100000) return;
    // zone élargie, bornée à ~ 90 x 90 km (limite TomTom : 10 000 km²)
    const cy = (cur.n + cur.s) / 2, cx = (cur.e + cur.w) / 2;
    const hy = Math.min(Math.max((cur.n - cur.s) * 0.8, 0.05), 0.4), hx = Math.min(Math.max((cur.e - cur.w) * 0.8, 0.07), 0.6);
    const area = { s: cy - hy, w: cx - hx, n: cy + hy, e: cx + hx };
    const fields = "{incidents{type,geometry{type,coordinates},properties{iconCategory,magnitudeOfDelay,events{description},from,to,delay,roadNumbers}}}";
    const url = `https://api.tomtom.com/traffic/services/5/incidentDetails?key=${tomtomKey()}&bbox=${area.w.toFixed(4)},${area.s.toFixed(4)},${area.e.toFixed(4)},${area.n.toFixed(4)}&fields=${encodeURIComponent(fields)}&language=fr-FR&timeValidityFilter=present`;
    this.busy = true;
    try {
      const d = await fetchJson(url, {}, 15000);
      const feats = [];
      for (const inc of d.incidents || []) {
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
      this.area = area; this.fetchedAt = Date.now();
    } catch (e) { console.warn("incidents :", e.message); }
    finally { this.busy = false; }
  }
}
