// Calque des restrictions poids lourds (données OpenStreetMap via Overpass)
import { vehicle } from "./vehicle.js";
import { toast, esc } from "./util.js";

const SERVERS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const MIN_ZOOM = 11.5;

function parseLen(v) {
  if (!v) return null;
  v = v.trim().toLowerCase();
  let m = v.match(/^(\d+)\s*'\s*(?:(\d+)\s*")?$/);
  if (m) return +m[1] * 0.3048 + (+m[2] || 0) * 0.0254;
  m = v.match(/^(\d+(?:[.,]\d+)?)\s*(m|cm)?$/);
  if (!m) return null;
  let x = parseFloat(m[1].replace(",", "."));
  if (m[2] === "cm") x /= 100;
  return x;
}
function parseWeight(v) {
  if (!v) return null;
  v = v.trim().toLowerCase();
  const m = v.match(/^(\d+(?:[.,]\d+)?)\s*(t|kg|st|lbs)?$/);
  if (!m) return null;
  let x = parseFloat(m[1].replace(",", "."));
  if (m[2] === "kg") x /= 1000; else if (m[2] === "lbs") x *= 0.000453592; else if (m[2] === "st") x *= 0.907185;
  return x;
}
const f2 = (x, u) => `${x.toFixed(x < 10 && x % 1 ? 2 : 1).replace(/\.?0+$/, "").replace(".", ",")} ${u}`;

/** Transforme les tags OSM en étiquette + niveau (block = interdit pour MON véhicule) */
export function classify(t) {
  const v = vehicle, out = [];
  let block = false;
  // limitation de poids levée pour la desserte locale (ex. maxweightrating:conditional=none @ destination)
  const weightDesserte = Object.entries(t).some(([k, val]) => /^max(weight|weightrating)(:hgv)?:conditional$/.test(k) && /none\s*@\s*\(?\s*(destination|delivery)/i.test(val));
  const chk = (key, parse, limit, unit, name) => {
    const x = parse(t[key]);
    if (x == null) return;
    const exempt = unit === "t" && name.startsWith("Poids") && weightDesserte;
    const b = x < limit && !exempt;
    block ||= b;
    out.push({ txt: `${name} ${f2(x, unit)}${exempt ? " (sauf desserte)" : ""}`, b });
  };
  chk("maxheight", parseLen, v.height, "m", "Hauteur");
  chk("maxheight:physical", parseLen, v.height, "m", "Hauteur");
  chk("maxwidth", parseLen, v.width, "m", "Largeur");
  chk("maxlength", parseLen, v.length, "m", "Longueur");
  chk("maxweight", parseWeight, v.weight, "t", "Poids");
  chk("maxweightrating", parseWeight, v.weight, "t", "Poids");
  chk("maxweight:hgv", parseWeight, v.weight, "t", "Poids PL");
  chk("maxweightrating:hgv", parseWeight, v.weight, "t", "Poids PL");
  chk("maxaxleload", parseWeight, v.axle, "t", "Essieu");
  const hgv = t.hgv;
  if (hgv === "no") { block = true; out.push({ txt: "Interdit PL", b: true }); }
  else if (["destination", "delivery", "private", "permissive"].includes(hgv)) out.push({ txt: hgv === "destination" ? "PL : desserte locale" : hgv === "delivery" ? "PL : livraisons" : "PL : accès restreint", b: false });
  if (v.hazmat && (t.hazmat === "no" || t["hazmat:water"] === "no")) { block = true; out.push({ txt: "Interdit ADR", b: true }); }
  if (!out.length) return null;
  return { label: out.map((o) => o.txt).join(" · "), reason: (out.find((o) => o.b) || out[0]).txt, short: out[0].txt.replace(/^(Hauteur|Largeur|Longueur|Poids PL|Poids|Essieu) /, ""), block };
}

function query(b) {
  const bb = `(${b.s.toFixed(4)},${b.w.toFixed(4)},${b.n.toFixed(4)},${b.e.toFixed(4)})`;
  return `[out:json][timeout:25];
(
 way["highway"]["maxheight"]${bb};
 way["highway"]["maxheight:physical"]${bb};
 way["highway"]["maxweight"]${bb};
 way["highway"]["maxweightrating"]${bb};
 way["highway"]["maxweight:hgv"]${bb};
 way["highway"]["maxweightrating:hgv"]${bb};
 way["highway"]["maxwidth"]${bb};
 way["highway"]["maxlength"]${bb};
 way["highway"]["maxaxleload"]${bb};
 way["highway"]["hgv"~"^(no|destination|delivery|private)$"]${bb};
 way["highway"]["hazmat"="no"]${bb};
 node["maxheight"]${bb};
);
out tags geom;`;
}

/** Interroge tous les serveurs Overpass EN MÊME TEMPS : le premier qui répond gagne, les autres sont annulés.
 *  Délai total borné (les serveurs publics sont souvent saturés). */
export async function overpass(q, timeoutMs = 25000) {
  const t0 = Date.now();
  try { return await overpassOnce(q, timeoutMs); }
  catch (e) {
    // refus rapides (serveurs saturés) : une seconde tentative s'il reste du temps
    const left = timeoutMs - (Date.now() - t0);
    if (left < 8000) throw e;
    await new Promise((r) => setTimeout(r, 2000));
    return overpassOnce(q, left - 2000);
  }
}

async function overpassOnce(q, timeoutMs) {
  const ctls = SERVERS.map(() => new AbortController());
  const timer = setTimeout(() => ctls.forEach((c) => c.abort()), timeoutMs);
  try {
    return await Promise.any(SERVERS.map(async (url, i) => {
      const r = await fetch(url, { method: "POST", body: "data=" + encodeURIComponent(q), headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: ctls[i].signal });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const d = await r.json();
      if (d.remark && /runtime error|timed out|out of memory/i.test(d.remark)) throw new Error(d.remark);
      ctls.forEach((c, j) => j !== i && c.abort());
      return d;
    }));
  } catch (e) {
    throw new Error("Serveurs de panneaux saturés");
  } finally { clearTimeout(timer); }
}

export class RestrictionLayer {
  constructor(map, button) {
    this.map = map; this.btn = button;
    this.on = localStorage.getItem("gpsspl-restr") === "1";
    this.elements = new Map(); // id -> élément OSM brut
    this.areas = [];            // zones déjà chargées
    this.busy = false;
    this.timer = null;
    button.classList.toggle("on", this.on);
    button.onclick = () => this.toggle();
    map.on("moveend", () => this.schedule());
  }
  toggle() {
    this.on = !this.on;
    localStorage.setItem("gpsspl-restr", this.on ? "1" : "0");
    this.btn.classList.toggle("on", this.on);
    if (this.on) {
      if (this.map.getZoom() < MIN_ZOOM) toast("Restrictions PL activées : zoome sur une zone pour les voir");
      this.schedule(0);
    }
    this.render();
  }
  schedule(ms = 700) { clearTimeout(this.timer); this.timer = setTimeout(() => this.load(), ms); }
  async load() {
    if (!this.on || this.busy || this.map.getZoom() < MIN_ZOOM) return;
    const bo = this.map.getBounds();
    const cur = { s: bo.getSouth(), w: bo.getWest(), n: bo.getNorth(), e: bo.getEast() };
    if (this.areas.some((a) => a.s <= cur.s && a.w <= cur.w && a.n >= cur.n && a.e >= cur.e)) return;
    // zone chargée : au moins ~6 km de côté, pour ne pas relancer une requête à chaque déplacement
    const cy = (cur.n + cur.s) / 2, cx = (cur.e + cur.w) / 2;
    const hy = Math.max((cur.n - cur.s) * 0.75, 0.03), hx = Math.max((cur.e - cur.w) * 0.75, 0.045);
    const area = { s: cy - hy, w: cx - hx, n: cy + hy, e: cx + hx };
    this.busy = true; this.btn.classList.add("busy");
    try {
      const d = await overpass(query(area));
      for (const el of d.elements || []) this.elements.set(el.type + el.id, el);
      this.areas.push(area);
      this.render();
    } catch (e) {
      toast("Restrictions PL momentanément indisponibles (serveur saturé)");
    } finally { this.busy = false; this.btn.classList.remove("busy"); }
  }
  /** (Re)construit le GeoJSON : à rappeler quand le véhicule change */
  render() {
    const feats = [];
    if (this.on) for (const el of this.elements.values()) {
      const c = classify(el.tags || {});
      if (!c) continue;
      const props = { label: c.label, short: c.short, block: c.block ? 1 : 0, name: (el.tags && (el.tags.name || el.tags.ref)) || "" };
      if (el.type === "node") feats.push({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: [el.lon, el.lat] } });
      else if (el.geometry && el.geometry.length > 1) feats.push({ type: "Feature", properties: props, geometry: { type: "LineString", coordinates: el.geometry.map((g) => [g.lon, g.lat]) } });
    }
    this.data = { type: "FeatureCollection", features: feats };
    const src = this.map.getSource("restr");
    if (src) src.setData(this.data);
  }
  addLayers() {
    const map = this.map;
    if (map.getSource("restr")) return;
    map.addSource("restr", { type: "geojson", data: this.data || { type: "FeatureCollection", features: [] } });
    const color = ["case", ["==", ["get", "block"], 1], "#ef4444", "#f59e0b"];
    map.addLayer({ id: "restr-line", type: "line", source: "restr", filter: ["==", ["geometry-type"], "LineString"],
      paint: { "line-color": color, "line-width": ["interpolate", ["linear"], ["zoom"], 11, 3, 16, 8], "line-opacity": 0.85 },
      layout: { "line-cap": "round" } });
    map.addLayer({ id: "restr-pt", type: "circle", source: "restr", filter: ["==", ["geometry-type"], "Point"],
      paint: { "circle-color": color, "circle-radius": 7, "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
    map.addLayer({ id: "restr-label", type: "symbol", source: "restr", minzoom: 13,
      layout: { "text-field": ["get", "short"], "text-font": ["Noto Sans Bold"], "text-size": 13, "symbol-placement": "point",
        "text-allow-overlap": false, "text-offset": [0, -1.2] },
      paint: { "text-color": "#fff", "text-halo-color": color, "text-halo-width": 3 } });
    for (const id of ["restr-line", "restr-pt"]) {
      map.on("click", id, (e) => {
        const p = e.features[0].properties;
        new maplibregl.Popup({ closeButton: false, maxWidth: "260px" }).setLngLat(e.lngLat)
          .setHTML(`<div class="restr-pop">${p.block ? '<b class="block">Interdit pour ton véhicule</b>' : "<b>Restriction</b>"}${esc(p.label)}${p.name ? `<div class="muted">${esc(p.name)}</div>` : ""}</div>`)
          .addTo(map);
      });
    }
  }
}
