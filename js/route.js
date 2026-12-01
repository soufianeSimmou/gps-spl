import { decode6, cumulative, fetchJson } from "./util.js";
import { costing, vehicle } from "./vehicle.js";
import { tomtomRoutes } from "./tomtom.js";
import { tomtomKey } from "./config.js";

const VALHALLA = "https://valhalla1.openstreetmap.de/route";

const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;
// erreur réseau du navigateur (Chrome « Failed to fetch », Safari « Load failed », Firefox « NetworkError »)
const isNetErr = (e) => !!e && (e.name === "TypeError" || /failed to fetch|load failed|networkerror/i.test(e.message || ""));
export const NO_NETWORK = "Pas de connexion réseau : itinéraire impossible à calculer pour l'instant.";

/**
 * Calcule un itinéraire poids lourd.
 * from/to : {lon, lat}; heading : cap actuel (pour éviter un demi-tour au recalcul);
 * exclude : polygones à éviter (rues interdites détectées par la double vérification)
 * via : étapes intermédiaires [{lon, lat}] (arrêt pour la pause) ; pas d'alternatives dans ce cas
 * Moteur principal : TomTom (données PL plus complètes + trafic temps réel).
 * Secours automatique : Valhalla / OpenStreetMap si TomTom est indisponible (quota, réseau, panne).
 */
export async function getRoutes(from, to, opts = {}) {
  if (offline()) throw new Error(NO_NETWORK); // tunnel, zone blanche : on n'attend pas 50 s pour rien
  if (opts.via && opts.via.length) opts = { ...opts, alternates: 0 }; // aucun des deux moteurs ne propose d'alternative avec étapes
  if (vehicle.engine !== "osm" && tomtomKey()) {
    let rs;
    try { rs = await tomtomRoutes(from, to, opts); }
    catch (e) {
      if (e.noRoute) throw e;
      if (offline()) throw new Error(NO_NETWORK);
      console.warn("TomTom indisponible, secours OpenStreetMap :", e.message);
      try {
        const vs = await valhallaRoutes(from, to, opts);
        vs.forEach((r) => { r.fallback = true; r.fallbackWhy = e.message; });
        return vs;
      } catch (e2) {
        if (e2.netErr && isNetErr(e.cause || e)) throw new Error(NO_NETWORK); // les deux injoignables : réseau
        throw e2;
      }
    }
    // Zones à éviter (rues interdites trouvées par la vérification) : TomTom les traite comme une simple préférence
    // et passe quand même dedans quand il ne trouve pas mieux (mesuré : 5 cas sur 6 en ville). Valhalla, lui,
    // les respecte strictement : s'il trouve un trajet qui les évite, on le prend.
    const ex = opts.exclude;
    if (ex && ex.length && rs.length && crossesAreas(rs[0].coords, ex)) {
      try {
        const [v] = await valhallaRoutes(from, to, { ...opts, alternates: 0 });
        if (v && !crossesAreas(v.coords, ex)) {
          v.fallback = true; v.fallbackWhy = "TomTom ne contourne pas une rue interdite";
          return [v];
        }
      } catch (e) { console.warn("secours OpenStreetMap impossible :", e.message); }
      rs[0].exclusionsIgnored = true; // aucun moteur ne sait l'éviter : la vérification la signalera
    }
    return rs;
  }
  return valhallaRoutes(from, to, opts);
}

/** Le tracé traverse-t-il une des zones à éviter ? (rectangle englobant de chaque anneau, comme envoyé à TomTom) */
export function crossesAreas(coords, rings) {
  const boxes = rings.map((ring) => {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const [x, y] of ring) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); }
    return [a, b, c, d];
  });
  for (let i = 0; i < coords.length - 1; i++) {
    const [x0, y0] = coords[i], [x1, y1] = coords[i + 1];
    const sx = Math.min(x0, x1), sy = Math.min(y0, y1), ex = Math.max(x0, x1), ey = Math.max(y0, y1);
    for (const [a, b, c, d] of boxes) {
      if (ex < a || sx > c || ey < b || sy > d) continue;
      // découpage de Liang-Barsky : le segment entre-t-il dans le rectangle ?
      let t0 = 0, t1 = 1, ok = true;
      const dx = x1 - x0, dy = y1 - y0;
      for (const [p, q] of [[-dx, x0 - a], [dx, c - x0], [-dy, y0 - b], [dy, d - y0]]) {
        if (p === 0) { if (q < 0) { ok = false; break; } continue; }
        const t = q / p;
        if (p < 0) { if (t > t1) { ok = false; break; } if (t > t0) t0 = t; }
        else { if (t < t0) { ok = false; break; } if (t < t1) t1 = t; }
      }
      if (ok) return true;
    }
  }
  return false;
}

async function valhallaRoutes(from, to, { heading = null, alternates = 2, exclude = null, via = null } = {}) {
  const start = { lat: from.lat, lon: from.lon, type: "break" };
  if (heading != null) { start.heading = Math.round(heading); start.heading_tolerance = 60; }
  const truck = {
    ...costing(),
    hgv_no_access_penalty: 43200,   // = interdit (ne jamais baisser)
    ignore_restrictions: false, ignore_access: false, ignore_oneways: false,
    exclude_unpaved: true, use_living_streets: 0, use_tracks: 0,
    low_class_penalty: 60, service_penalty: 60, use_truck_route: 0,
  };
  const body = (strictDest) => ({
    // destination : ne pas se caler sur une rue interdite au véhicule (sinon on la parcourt sans contrôle)
    locations: [start, ...(via || []).map((v) => ({ lat: v.lat, lon: v.lon, type: "break" })),
      { lat: to.lat, lon: to.lon, type: "break", ...(strictDest ? { search_filter: { exclude_restricted: true } } : {}) }],
    costing: "truck",
    costing_options: { truck },
    language: "fr-FR", units: "kilometers",
    alternates,
    ...(exclude && exclude.length ? { exclude_polygons: exclude } : {}),
  });
  const call = (strictDest) => fetchJson(VALHALLA, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body(strictDest)) }, heading != null ? 20000 : 30000);
  let data, destRestricted = false;
  try {
    try { data = await call(true); }
    catch (e) {
      const code = e.data && e.data.error_code;
      if (code !== 442 && code !== 170 && code !== 171) throw e;
      data = await call(false); // la destination elle-même est dans une rue restreinte
      destRestricted = true;
    }
  } catch (e) {
    const code = e.data && e.data.error_code;
    if (code === 442 || code === 443) throw new Error("Aucun itinéraire autorisé pour ce véhicule n'a été trouvé.");
    if (code === 170) throw new Error("Destination inaccessible : elle n'est desservie que par des routes interdites à ce véhicule.");
    if (code === 171) throw new Error("Point de départ ou d'arrivée trop loin d'une route praticable.");
    if (e.status === 429) throw new Error("Serveur d'itinéraire saturé, réessaie dans quelques secondes.");
    if (e.name === "AbortError") throw new Error("Le serveur d'itinéraire ne répond pas, réessaie dans un instant.");
    if (isNetErr(e)) {
      const err = new Error(offline() ? NO_NETWORK : "Réseau trop faible : serveur d'itinéraire injoignable, réessaie dans un instant.");
      err.netErr = true; throw err;
    }
    if (e.status >= 500) throw new Error("Serveur d'itinéraire momentanément en panne, réessaie dans quelques secondes.");
    throw new Error("Impossible de calculer l'itinéraire (" + e.message + ").");
  }
  if (data.warnings && data.warnings.length) console.warn("Valhalla :", data.warnings);
  if (!data || !data.trip) throw new Error("Impossible de calculer l'itinéraire (réponse vide).");
  const trips = [data.trip, ...(data.alternates || []).map((a) => a.trip)];
  return trips.map((t) => ({ ...parseTrip(t), destRestricted, engine: "osm" }));
}

function parseTrip(trip) {
  const coords = [];
  const maneuvers = [];
  trip.legs.forEach((leg, li) => {
    const off = coords.length ? coords.length - 1 : 0;
    const pts = decode6(leg.shape);
    coords.push(...(coords.length ? pts.slice(1) : pts));
    const last = leg.maneuvers.length - 1;
    // fin d'une étape intermédiaire : « destination » de la jambe, ce n'est pas l'arrivée
    for (const [j, m] of leg.maneuvers.entries()) maneuvers.push({ ...m, idx: m.begin_shape_index + off, ...(j === last && li < trip.legs.length - 1 ? { waypoint: true } : {}) });
  });
  const cum = cumulative(coords);
  const s = trip.summary;
  return {
    coords, cum, maneuvers,
    length: cum[cum.length - 1],
    time: s.time,
    hasToll: !!s.has_toll, hasHighway: !!s.has_highway, hasFerry: !!s.has_ferry,
    bbox: [s.min_lon, s.min_lat, s.max_lon, s.max_lat],
  };
}

/**
 * Nomme les étapes intermédiaires d'un itinéraire (manœuvres waypoint) pour le bandeau et la voix.
 * vias : [{name}] dans l'ordre du trajet.
 */
export function labelWaypoints(r, vias = []) {
  let k = 0;
  for (const m of r.maneuvers) {
    if (!m.waypoint) continue;
    const name = vias[k++]?.name || "";
    const side = m.type === 5 ? ", sur la droite" : m.type === 6 ? ", sur la gauche" : "";
    m.viaName = name;
    m.instruction = name ? `Étape : ${name}` : "Étape";
    m.verbal_pre_transition_instruction = m.verbal_transition_alert_instruction = `votre étape${name ? ", " + name : ""}${side}.`;
    m.verbal_succinct_transition_instruction = `Vous êtes à votre étape${side}.`;
    m.verbal_post_transition_instruction = undefined;
  }
  return r;
}

/* ---- icônes de manœuvre ---- */
// Types Valhalla -> angle de flèche (degrés, 0 = tout droit, + = droite)
const ANGLE = { 7: 0, 8: 0, 17: 0, 22: 0, 25: 0, 9: 35, 18: 35, 20: 35, 23: 25, 37: 25, 10: 90, 11: 135, 16: -35, 19: -35, 21: -35, 24: -25, 38: -25, 15: -90, 14: -135 };

export function maneuverSvg(type) {
  if (type === 4 || type === 5 || type === 6) // arrivée
    return `<svg viewBox="0 0 24 24"><path d="M12 22s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg>`;
  if (type === 12 || type === 13) // demi-tour
    return `<svg viewBox="0 0 24 24"><path d="M15 21V9a5 5 0 0 0-10 0v3"/><path d="M2 9l3 3 3-3" transform="translate(0 3)"/></svg>`;
  if (type === 26 || type === 27) // rond-point
    return `<svg viewBox="0 0 24 24"><circle cx="12" cy="11" r="4"/><path d="M12 22v-7M16 11h5M18 8l3 3-3 3"/></svg>`;
  if (type === 28 || type === 29) // ferry
    return `<svg viewBox="0 0 24 24"><path d="M3 17c2 2 4 2 6 0s4-2 6 0 4 2 6 0M5 14l1-5h12l1 5M9 9V5h6v4"/></svg>`;
  const a = (ANGLE[type] ?? 0) * Math.PI / 180;
  const cx = 12, cy = 11, L = 8;
  const ex = cx + L * Math.sin(a), ey = cy - L * Math.cos(a);
  const h = (da) => { const b = a + Math.PI + da; return `${(ex + 5 * Math.sin(b)).toFixed(2)} ${(ey - 5 * Math.cos(b)).toFixed(2)}`; };
  return `<svg viewBox="0 0 24 24"><path d="M12 22V${cy}L${ex.toFixed(2)} ${ey.toFixed(2)}"/><path d="M${h(-0.6)}L${ex.toFixed(2)} ${ey.toFixed(2)}L${h(0.6)}"/></svg>`;
}
