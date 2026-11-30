import { decode6, cumulative, fetchJson } from "./util.js";
import { costing } from "./vehicle.js";

const VALHALLA = "https://valhalla1.openstreetmap.de/route";

/**
 * Calcule un itinéraire poids lourd.
 * from/to : {lon, lat}; heading : cap actuel (pour éviter un demi-tour au recalcul)
 */
export async function getRoutes(from, to, { heading = null, alternates = 2 } = {}) {
  const start = { lat: from.lat, lon: from.lon, type: "break" };
  if (heading != null) { start.heading = Math.round(heading); start.heading_tolerance = 60; }
  const body = {
    locations: [start, { lat: to.lat, lon: to.lon, type: "break" }],
    costing: "truck",
    costing_options: { truck: costing() },
    directions_options: { language: "fr-FR", units: "kilometers" },
    alternates,
  };
  let data;
  try {
    data = await fetchJson(VALHALLA, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, 30000);
  } catch (e) {
    const code = e.data && e.data.error_code;
    if (code === 442 || code === 443) throw new Error("Aucun itinéraire autorisé pour ce véhicule n'a été trouvé.");
    if (code === 171 || code === 170) throw new Error("Point de départ ou d'arrivée trop loin d'une route.");
    if (e.status === 429) throw new Error("Serveur d'itinéraire saturé, réessaie dans quelques secondes.");
    if (e.name === "AbortError") throw new Error("Le serveur d'itinéraire ne répond pas.");
    throw new Error("Impossible de calculer l'itinéraire (" + e.message + ").");
  }
  const trips = [data.trip, ...(data.alternates || []).map((a) => a.trip)];
  return trips.map(parseTrip);
}

function parseTrip(trip) {
  const coords = [];
  const maneuvers = [];
  for (const leg of trip.legs) {
    const off = coords.length ? coords.length - 1 : 0;
    const pts = decode6(leg.shape);
    coords.push(...(coords.length ? pts.slice(1) : pts));
    for (const m of leg.maneuvers) maneuvers.push({ ...m, idx: m.begin_shape_index + off });
  }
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
