// Itinéraire camion TomTom (données PL propriétaires + trafic temps réel).
// Converti au même format que les itinéraires Valhalla pour que le guidage fonctionne à l'identique.
import { tomtomKey } from "./config.js";
import { cumulative, fetchJson, spokenDist, fixFr } from "./util.js";
import { vehicle } from "./vehicle.js";

/**
 * État de la clé TomTom, par service (itinéraire / trafic) : quand le quota est épuisé (403/429) ou la clé refusée,
 * on arrête d'appeler ce service pendant un moment au lieu d'échouer (et d'attendre) à chaque requête.
 * Changer de clé lève le blocage.
 */
class Gate {
  constructor() { this.until = 0; this.reason = ""; this.key = ""; }
  blocked() { return this.key === tomtomKey() && Date.now() < this.until; }
  /** e : erreur de fetchJson. Renvoie true si elle signifie « quota épuisé / clé refusée ». */
  note(e) {
    if (!e || (e.status !== 403 && e.status !== 429)) return false;
    this.key = tomtomKey();
    this.until = Date.now() + (e.status === 429 ? 60e3 : 20 * 60e3);
    this.reason = e.status === 429 || /over|limit|quota|rate|exceed/i.test(e.message || "") ? "quota TomTom épuisé" : "clé TomTom refusée";
    return true;
  }
  reset() { this.until = 0; this.reason = ""; }
}
export const ttRouting = new Gate(), ttTraffic = new Gate();

// manœuvres TomTom -> types Valhalla (utilisés pour les icônes et l'arrivée)
const TYPE = {
  DEPART: 1, ARRIVE: 4, ARRIVE_RIGHT: 5, ARRIVE_LEFT: 6, WAYPOINT_REACHED: 4, WAYPOINT_LEFT: 6, WAYPOINT_RIGHT: 5,
  STRAIGHT: 8, FOLLOW: 8, KEEP_RIGHT: 23, BEAR_RIGHT: 9, TURN_RIGHT: 10, SHARP_RIGHT: 11,
  KEEP_LEFT: 24, BEAR_LEFT: 16, TURN_LEFT: 15, SHARP_LEFT: 14, MAKE_UTURN: 13, TRY_MAKE_UTURN: 13,
  ENTER_MOTORWAY: 17, ENTER_FREEWAY: 17, ENTER_HIGHWAY: 17, TAKE_EXIT: 20, MOTORWAY_EXIT_RIGHT: 20, MOTORWAY_EXIT_LEFT: 21,
  TAKE_FERRY: 28, SWITCH_PARALLEL_ROAD: 22, SWITCH_MAIN_ROAD: 22, ENTRANCE_RAMP: 17,
  ROUNDABOUT_CROSS: 26, ROUNDABOUT_RIGHT: 26, ROUNDABOUT_LEFT: 26, ROUNDABOUT_BACK: 26,
};
const SHORT = {
  TURN_LEFT: "Tournez à gauche.", TURN_RIGHT: "Tournez à droite.", BEAR_LEFT: "Serrez à gauche.", BEAR_RIGHT: "Serrez à droite.",
  KEEP_LEFT: "Gardez la gauche.", KEEP_RIGHT: "Gardez la droite.", SHARP_LEFT: "Tournez franchement à gauche.", SHARP_RIGHT: "Tournez franchement à droite.",
  MAKE_UTURN: "Faites demi-tour.", TRY_MAKE_UTURN: "Faites demi-tour dès que possible.",
  TAKE_EXIT: "Prenez la sortie.", MOTORWAY_EXIT_LEFT: "Prenez la sortie à gauche.", MOTORWAY_EXIT_RIGHT: "Prenez la sortie.",
  ROUNDABOUT_CROSS: "Au rond-point, continuez tout droit.", ROUNDABOUT_RIGHT: "Au rond-point, tournez à droite.", ROUNDABOUT_LEFT: "Au rond-point, tournez à gauche.",
  ROUNDABOUT_BACK: "Au rond-point, faites demi-tour.", STRAIGHT: "Continuez tout droit.", TAKE_FERRY: "Prenez le ferry.",
  SWITCH_PARALLEL_ROAD: "Prenez la voie parallèle.", SWITCH_MAIN_ROAD: "Prenez la voie principale.",
};
const ORD = ["", "première", "deuxième", "troisième", "quatrième", "cinquième", "sixième", "septième", "huitième", "neuvième", "dixième"];

function params(heading) {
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
  if (heading != null) p.set("vehicleHeading", String((Math.round(heading) % 360 + 360) % 360));
  return p;
}

export const MAX_AVOID_AREAS = 10; // limite TomTom

/** Calcule jusqu'à 3 itinéraires camion. exclude = anneaux de polygones (rues interdites à éviter) ; via = étapes [{lon, lat}]. */
export async function tomtomRoutes(from, to, { heading = null, alternates = 2, exclude = null, via = null } = {}) {
  if (ttRouting.blocked()) { const e = new Error("TomTom : " + ttRouting.reason); e.status = 429; throw e; }
  const p = params(heading);
  if (alternates) p.set("maxAlternatives", String(alternates));
  const locs = [from, ...(via || []), to].map((q) => `${(+q.lat).toFixed(6)},${(+q.lon).toFixed(6)}`).join(":");
  const url = `https://api.tomtom.com/routing/1/calculateRoute/${locs}/json?${p}`;
  let opts = {};
  if (exclude && exclude.length) {
    // TomTom : zones à éviter = rectangles (10 max) ; les premiers anneaux sont les plus importants (voir verify.js)
    const rectangles = exclude.slice(0, MAX_AVOID_AREAS).map((ring) => {
      const lons = ring.map((q) => q[0]), lats = ring.map((q) => q[1]);
      return { southWestCorner: { latitude: Math.min(...lats), longitude: Math.min(...lons) }, northEastCorner: { latitude: Math.max(...lats), longitude: Math.max(...lons) } };
    });
    opts = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ avoidAreas: { rectangles } }) };
  }
  let data;
  try { data = await fetchJson(url, opts, 20000); }
  catch (e) {
    const msg = (e.data && (e.data.detailedError?.message || e.data.error?.description || e.data.errorText)) || e.message;
    if (e.message) e.message = msg;
    const quota = ttRouting.note(e);
    const noRoute = e.status === 400 && /no route|NO_ROUTE|cannot find|unable to find/i.test(msg);
    const err = new Error(noRoute ? "Aucun itinéraire autorisé pour ce véhicule n'a été trouvé."
      : quota ? "TomTom : " + ttRouting.reason
      : e.name === "AbortError" ? "TomTom ne répond pas" : "TomTom : " + msg);
    err.status = e.status; err.noRoute = noRoute; err.cause = e;
    throw err;
  }
  if (!data || !data.routes || !data.routes.length) { const e = new Error("TomTom : réponse vide"); throw e; }
  return data.routes.map(parseRoute);
}

/** Texte court prononcé au moment de la manœuvre */
function succinct(x) {
  const n = x.roundaboutExitNumber;
  if (/^ROUNDABOUT/.test(x.maneuver) && n > 0) return x.maneuver === "ROUNDABOUT_BACK" ? "Au rond-point, faites demi-tour." : `Au rond-point, prenez la ${ORD[n] || n + "e"} sortie.`;
  if ((x.maneuver === "TAKE_EXIT" || x.maneuver === "MOTORWAY_EXIT_RIGHT") && x.exitNumber) return `Prenez la sortie ${x.exitNumber}.`;
  if (/^(KEEP|BEAR)_/.test(x.maneuver) && x.signpostText) return `${SHORT[x.maneuver].replace(/\.$/, "")}, direction ${x.signpostText}.`;
  return SHORT[x.maneuver] || x.message;
}

// manœuvres qui ne demandent rien au conducteur (on suit la route) : annoncées une seule fois, au passage
const passiveIns = (x) => x.maneuver === "DEPART" || x.instructionType === "DIRECTION_INFO" || x.instructionType === "ROAD_CHANGE";

/** Retire les confirmations redondantes : « Prenez l'autoroute A46 » suivi 100 m plus loin de « Suivez A46 vers Strasbourg » */
export function pruneInstructions(ins) {
  const out = [];
  for (let i = 0; i < ins.length; i++) {
    const x = ins[i], next = ins[i + 1], prev = out[out.length - 1];
    if (i > 0 && passiveIns(x) && x.maneuver !== "DEPART") {
      if (next && passiveIns(next) && next.routeOffsetInMeters - x.routeOffsetInMeters < 300) continue; // le suivant dit mieux la même chose
      if (prev && !passiveIns(prev) && x.routeOffsetInMeters - prev.routeOffsetInMeters < 150) continue; // déjà couvert par la manœuvre précédente
    }
    out.push(x);
  }
  return out;
}

export function parseRoute(r) {
  const coords = r.legs.flatMap((l, i) => (i ? l.points.slice(1) : l.points)).map((p) => [p.longitude, p.latitude]);
  const cum = cumulative(coords);
  const ins = pruneInstructions(r.guidance?.instructions || []);
  const maneuvers = ins.map((x, i) => {
    const next = ins[i + 1];
    const waypoint = /^WAYPOINT/.test(x.maneuver);
    const arrival = /^ARRIVE/.test(x.maneuver) || waypoint;
    const gap = next ? next.routeOffsetInMeters - x.routeOffsetInMeters : 0;
    const msg = fixFr(x.message);
    // message combiné (« … puis tournez à gauche ») seulement si la manœuvre suivante est vraiment proche
    const combined = x.combinedMessage && !arrival && gap <= 300 ? fixFr(x.combinedMessage) : null;
    const side = x.maneuver === "ARRIVE_LEFT" ? ", sur votre gauche" : x.maneuver === "ARRIVE_RIGHT" ? ", sur votre droite" : "";
    return {
      type: TYPE[x.maneuver] ?? 8,
      idx: Math.min(x.pointIndex, coords.length - 1),
      instruction: msg,
      passive: waypoint ? false : passiveIns(x),
      ...(waypoint ? { waypoint: true } : {}),
      verbal_pre_transition_instruction: combined || msg,
      verbal_transition_alert_instruction: waypoint ? "Vous arriverez à votre étape." : arrival ? `Vous arriverez à destination${side}.` : msg,
      verbal_succinct_transition_instruction: arrival ? msg : succinct(x),
      verbal_post_transition_instruction: !arrival && gap > 3000 ? `Continuez sur ${spokenDist(gap)}.` : undefined,
      exit: x.roundaboutExitNumber || undefined,
      length: gap / 1000,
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
    // tronçons d'autoroute en mètres depuis le départ (pour la « dernière sortie » avant une limite de conduite)
    motorways: sec.filter((x) => x.sectionType === "MOTORWAY")
      .map((x) => [cum[Math.min(x.startPointIndex, cum.length - 1)], cum[Math.min(x.endPointIndex, cum.length - 1)]]),
    hasFerry: sec.some((x) => x.sectionType === "FERRY"),
    bbox: [minLon, minLat, maxLon, maxLat],
  };
}
