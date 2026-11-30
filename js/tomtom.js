// Itinéraire camion TomTom (données PL propriétaires + trafic temps réel).
// Converti au même format que les itinéraires Valhalla pour que le guidage fonctionne à l'identique.
import { tomtomKey } from "./config.js";
import { cumulative, fetchJson } from "./util.js";
import { vehicle } from "./vehicle.js";

// manœuvres TomTom -> types Valhalla (utilisés pour les icônes et l'arrivée)
const TYPE = {
  DEPART: 1, ARRIVE: 4, ARRIVE_RIGHT: 5, ARRIVE_LEFT: 6, WAYPOINT_REACHED: 4, WAYPOINT_LEFT: 4, WAYPOINT_RIGHT: 4,
  STRAIGHT: 8, FOLLOW: 8, KEEP_RIGHT: 23, BEAR_RIGHT: 9, TURN_RIGHT: 10, SHARP_RIGHT: 11,
  KEEP_LEFT: 24, BEAR_LEFT: 16, TURN_LEFT: 15, SHARP_LEFT: 14, MAKE_UTURN: 13, TRY_MAKE_UTURN: 13,
  ENTER_MOTORWAY: 17, ENTER_FREEWAY: 17, ENTER_HIGHWAY: 17, TAKE_EXIT: 20, MOTORWAY_EXIT_RIGHT: 20, MOTORWAY_EXIT_LEFT: 21,
  TAKE_FERRY: 28, SWITCH_PARALLEL_ROAD: 22, SWITCH_MAIN_ROAD: 22, ENTRANCE_RAMP: 17,
  ROUNDABOUT_CROSS: 26, ROUNDABOUT_RIGHT: 26, ROUNDABOUT_LEFT: 26, ROUNDABOUT_BACK: 26,
};
const SHORT = {
  TURN_LEFT: "Tournez à gauche.", TURN_RIGHT: "Tournez à droite.", BEAR_LEFT: "Serrez à gauche.", BEAR_RIGHT: "Serrez à droite.",
  KEEP_LEFT: "Gardez la gauche.", KEEP_RIGHT: "Gardez la droite.", SHARP_LEFT: "Tournez franchement à gauche.", SHARP_RIGHT: "Tournez franchement à droite.",
  MAKE_UTURN: "Faites demi-tour.", TAKE_EXIT: "Prenez la sortie.", MOTORWAY_EXIT_LEFT: "Prenez la sortie à gauche.", MOTORWAY_EXIT_RIGHT: "Prenez la sortie.",
  ROUNDABOUT_CROSS: "Au rond-point, continuez tout droit.", ROUNDABOUT_RIGHT: "Au rond-point, tournez à droite.", ROUNDABOUT_LEFT: "Au rond-point, tournez à gauche.",
  ROUNDABOUT_BACK: "Au rond-point, faites demi-tour.", STRAIGHT: "Continuez tout droit.",
};

function params(from, heading) {
  const v = vehicle;
  const p = new URLSearchParams({
    key: tomtomKey(), travelMode: "truck", vehicleCommercial: "true",
    vehicleWeight: String(Math.round(v.weight * 1000)), vehicleAxleWeight: String(Math.round(v.axle * 1000)),
    vehicleNumberOfAxles: String(v.axles), vehicleLength: String(v.length), vehicleWidth: String(v.width), vehicleHeight: String(v.height),
    vehicleMaxSpeed: String(v.topSpeed || 90),
    traffic: "true", routeType: "fastest", computeTravelTimeFor: "all",
    instructionsType: "text", language: "fr-FR", routeRepresentation: "polyline",
  });
  for (const s of ["traffic", "tollRoad", "motorway", "ferry"]) p.append("sectionType", s);
  if (v.hazmat) p.append("vehicleLoadType", "otherHazmatGeneral");
  if (v.avoidTolls) p.append("avoid", "tollRoads");
  if (v.avoidHighways) p.append("avoid", "motorways");
  if (v.avoidFerry) p.append("avoid", "ferries");
  if (heading != null) p.set("vehicleHeading", String(Math.round(heading) % 360));
  return p;
}

/** Calcule jusqu'à 3 itinéraires camion. exclude = anneaux de polygones (rues interdites à éviter). */
export async function tomtomRoutes(from, to, { heading = null, alternates = 2, exclude = null } = {}) {
  const p = params(from, heading);
  if (alternates) p.set("maxAlternatives", String(alternates));
  const url = `https://api.tomtom.com/routing/1/calculateRoute/${from.lat},${from.lon}:${to.lat},${to.lon}/json?${p}`;
  let opts = {};
  if (exclude && exclude.length) {
    // TomTom : zones à éviter = rectangles (10 max)
    const rectangles = exclude.slice(0, 10).map((ring) => {
      const lons = ring.map((q) => q[0]), lats = ring.map((q) => q[1]);
      return { southWestCorner: { latitude: Math.min(...lats), longitude: Math.min(...lons) }, northEastCorner: { latitude: Math.max(...lats), longitude: Math.max(...lons) } };
    });
    opts = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ avoidAreas: { rectangles } }) };
  }
  let data;
  try { data = await fetchJson(url, opts, 25000); }
  catch (e) {
    const msg = (e.data && (e.data.detailedError?.message || e.data.error?.description)) || e.message;
    const err = new Error(e.status === 400 && /no route|NO_ROUTE_FOUND|cannot find/i.test(msg) ? "Aucun itinéraire autorisé pour ce véhicule n'a été trouvé." : "TomTom : " + msg);
    err.status = e.status; err.noRoute = e.status === 400 && /no route|NO_ROUTE/i.test(msg);
    throw err;
  }
  return (data.routes || []).map(parseRoute);
}

function parseRoute(r) {
  const coords = r.legs.flatMap((l, i) => (i ? l.points.slice(1) : l.points)).map((p) => [p.longitude, p.latitude]);
  const cum = cumulative(coords);
  const ins = r.guidance?.instructions || [];
  const maneuvers = ins.map((x, i) => {
    const next = ins[i + 1];
    const arrival = /^ARRIVE|^WAYPOINT/.test(x.maneuver);
    return {
      type: TYPE[x.maneuver] ?? 8,
      idx: Math.min(x.pointIndex, coords.length - 1),
      instruction: x.message,
      verbal_pre_transition_instruction: x.combinedMessage && !arrival ? x.combinedMessage : x.message,
      verbal_transition_alert_instruction: arrival ? "Vous arriverez à destination." : x.message,
      verbal_succinct_transition_instruction: SHORT[x.maneuver] || x.message,
      length: next ? (next.routeOffsetInMeters - x.routeOffsetInMeters) / 1000 : 0,
      time: next ? next.travelTimeInSeconds - x.travelTimeInSeconds : 0,
    };
  });
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  for (const [lo, la] of coords) { minLon = Math.min(minLon, lo); maxLon = Math.max(maxLon, lo); minLat = Math.min(minLat, la); maxLat = Math.max(maxLat, la); }
  const sec = r.sections || [];
  const s = r.summary;
  return {
    engine: "tomtom",
    coords, cum, maneuvers,
    length: cum[cum.length - 1],
    time: s.travelTimeInSeconds,
    trafficDelay: s.trafficDelayInSeconds || 0,
    jams: sec.filter((x) => x.sectionType === "TRAFFIC").map((x) => ({ from: x.startPointIndex, to: x.endPointIndex, level: x.magnitudeOfDelay ?? 1, delay: x.delayInSeconds || 0 })),
    hasToll: sec.some((x) => x.sectionType === "TOLL_ROAD"),
    hasHighway: sec.some((x) => x.sectionType === "MOTORWAY"),
    hasFerry: sec.some((x) => x.sectionType === "FERRY"),
    bbox: [minLon, minLat, maxLon, maxLat],
  };
}
