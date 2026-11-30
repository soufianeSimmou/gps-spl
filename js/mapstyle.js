// Style de carte maison (jour / nuit) pensé pour la conduite d'un poids lourd :
// hiérarchie routière nette, ponts et tunnels lisibles, cartouches de routes à la française,
// pictos utiles au routier, zones industrielles repérables, bâtiments 3D en vue navigation.
// Données : tuiles vectorielles OpenFreeMap (schéma OpenMapTiles), polices Noto Sans.
// Les images (cartouches, pictos, flèches) sont dessinées par mapicons.js (installMapIcons).

const PALETTES = {
  day: {
    bg: "#f3f2ee", urban: "#ebe9e4", farm: "#edefe0", grass: "#deedd2", wood: "#cfe5c2", wet: "#d8ece4", sand: "#f3ecd6",
    park: "#d3eac4", pitch: "#cde8c0", cemetery: "#dce7d4", hospital: "#f6e4e4", school: "#f2ecdc",
    ind: "#e8e1f2", indLine: "#cfc2e6", comm: "#f0e9ee", rail: "#e6e4e8", military: "#ece4e0",
    water: "#a6d3f3", waterLine: "#a6d3f3",
    building: "#dedad2", buildingLine: "#c9c4ba", b3d: ["#e1ddd5", "#d3cec4"],
    aeroArea: "#e7e7ee", runway: "#d6d7e0",
    railLine: "#b4b8c2", ferry: "#6fa9d8", path: "#c6cad1", track: "#c8b89b", boundary: "#a996cf",
    // routes : remplissage / bordure
    mw: "#fdb54c", mwC: "#d98617", trunk: "#fed36b", trunkC: "#d6a12e", prim: "#ffe8a3", primC: "#d7b766",
    sec: "#ffffff", secC: "#b9c0ca", minor: "#ffffff", minorC: "#cdd2d9", service: "#ffffff", serviceC: "#d9dce1",
    bridgeC: "#8f97a3", tunnelFill: "#f7f6f2",
    label: "#46505c", roadLabel: "#3f4853", halo: "#ffffff", city: "#1d232b", town: "#283039", village: "#3c4550",
    suburb: "#737c88", waterLabel: "#3b78a8", poiLabel: "#56606c",
  },
  night: {
    // bleu-gris profond (cohérent avec l'interface #1d2630) ; routes nettement plus claires que le fond
    bg: "#19212b", urban: "#1e2731", farm: "#1b232b", grass: "#1a2a25", wood: "#182b22", wet: "#182a2c", sand: "#262a2b",
    park: "#1b2f25", pitch: "#1c3127", cemetery: "#1d2a26", hospital: "#2a2229", school: "#25252a",
    ind: "#262640", indLine: "#3a3a60", comm: "#25232f", rail: "#222631", military: "#272326",
    water: "#103a5e", waterLine: "#103a5e",
    building: "#26303c", buildingLine: "#2f3a48", b3d: ["#2b3644", "#344152"],
    aeroArea: "#1f2731", runway: "#323d4b",
    railLine: "#4c586a", ferry: "#3f7fb5", path: "#3d4858", track: "#5a5142", boundary: "#7f71b3",
    mw: "#f2a23a", mwC: "#6a420d", trunk: "#e0bb5e", trunkC: "#544115", prim: "#c7b483", primC: "#3f3721",
    sec: "#90a0b3", secC: "#10161d", minor: "#6c7c90", minorC: "#10161d", service: "#57667a", serviceC: "#10161d",
    bridgeC: "#05080c", tunnelFill: "#2a3440",
    label: "#d7dfe8", roadLabel: "#dbe3ec", halo: "#111820", city: "#ffffff", town: "#f1f5f9", village: "#d3dce6",
    suburb: "#9aa8b8", waterLabel: "#86bde6", poiLabel: "#b3bfcc",
  },
};

/* ---------- expressions utiles ---------- */
const NAME = ["coalesce", ["get", "name:fr"], ["get", "name:latin"], ["get", "name"]];
const CLASS = ["get", "class"];
const cls = (...c) => ["match", CLASS, c, true, false];
const brunnel = (b) => ["==", ["get", "brunnel"], b];
const ground = ["!", ["match", ["get", "brunnel"], ["bridge", "tunnel"], true, false]];
const RAMP = ["==", ["get", "ramp"], 1];
const exp15 = (stops) => ["interpolate", ["exponential", 1.5], ["zoom"], ...stops.flat()];
const lin = (stops) => ["interpolate", ["linear"], ["zoom"], ...stops.flat()];

/* ---------- hiérarchie routière ---------- */
// Largeurs (px) aux niveaux de zoom ZS ; « link » = bretelles.
const ZS = [5, 7, 9, 11, 13, 15, 17, 19];
const WIDTH = {
  motorway:  [1.1, 1.7, 2.4, 3.4, 5.0, 10, 19, 38],
  trunk:     [0.5, 0.9, 1.7, 2.8, 4.6, 9.2, 17, 34],
  primary:   [0, 0.55, 1.2, 2.2, 4.2, 8.4, 15.5, 31],
  secondary: [0, 0, 0.8, 1.7, 3.4, 7.2, 13.5, 27],
  tertiary:  [0, 0, 0.5, 1.2, 2.8, 6.4, 12, 24],
  minor:     [0, 0, 0, 0.5, 1.5, 4.4, 9, 18],
  service:   [0, 0, 0, 0, 0.5, 2, 5, 10],
  link:      [0, 0, 0.6, 1, 2, 4.4, 8, 16],
};
// surplus de bordure de chaque côté
const EDGE = [0.25, 0.4, 0.55, 0.75, 1, 1.3, 1.8, 2.6];
const BRIDGE_EDGE = [0.4, 0.6, 0.8, 1, 1.3, 1.8, 2.5, 3.4];
const ROAD_CLASSES = ["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service"];
const RANK = { motorway: 10, trunk: 9, primary: 8, secondary: 7, tertiary: 6, minor: 5, service: 4 };

/** valeur par classe (bretelles à part) — expression évaluée par entité */
function byClass(get, linkVal) {
  const m = ["match", CLASS];
  for (const c of ROAD_CLASSES) m.push(c, get(c));
  m.push(get("service"));
  return linkVal === undefined ? m : ["case", RAMP, linkVal, m];
}
function roadWidth(edge) {
  const stops = [];
  ZS.forEach((z, i) => {
    const w = (k) => { const v = WIDTH[k][i]; return v > 0 ? +(v + (edge ? 2 * edge[i] : 0)).toFixed(2) : 0; };
    stops.push([z, byClass((c) => w(c), w("link"))]);
  });
  return exp15(stops);
}
const colorOf = (P, kind) => {
  const k = { motorway: "mw", trunk: "trunk", primary: "prim", secondary: "sec", tertiary: "sec", minor: "minor", service: "service" };
  return byClass((c) => P[k[c] + kind]);
};
const SORT = (bonus = 0) => ["+", bonus, ["case", RAMP, ["-", byClass((c) => RANK[c]), 1.5], byClass((c) => RANK[c])]];

export function buildStyle(theme = "day") {
  const P = PALETTES[theme] || PALETTES.day;
  const night = theme === "night";
  const T = night ? "n" : "d";
  const L = [];
  const add = (l) => { L.push(l); return l; };
  const src = (layer) => ({ source: "omt", "source-layer": layer });
  const ROUND = { "line-cap": "round", "line-join": "round" };

  /* ===== fond et occupation du sol ===== */
  add({ id: "bg", type: "background", paint: { "background-color": P.bg } });
  add({ id: "lc-farm", type: "fill", ...src("landcover"), filter: cls("farmland"), paint: { "fill-color": P.farm } });
  add({ id: "lc-grass", type: "fill", ...src("landcover"), filter: cls("grass"),
    paint: { "fill-color": P.grass, "fill-opacity": lin([[6, 0.5], [11, 0.9]]) } });
  add({ id: "lc-wood", type: "fill", ...src("landcover"), filter: cls("wood", "forest"),
    paint: { "fill-color": P.wood, "fill-opacity": lin([[6, 0.7], [11, 1]]) } });
  add({ id: "lc-wet", type: "fill", ...src("landcover"), filter: cls("wetland"), paint: { "fill-color": P.wet } });
  add({ id: "lc-sand", type: "fill", ...src("landcover"), filter: cls("sand", "beach"), paint: { "fill-color": P.sand } });
  add({ id: "lu-urban", type: "fill", ...src("landuse"), filter: cls("residential", "suburb", "neighbourhood", "quarter"),
    paint: { "fill-color": P.urban, "fill-opacity": lin([[5, 0.6], [10, 1]]) } });
  add({ id: "lu-comm", type: "fill", ...src("landuse"), minzoom: 11, filter: cls("commercial", "retail"), paint: { "fill-color": P.comm } });
  add({ id: "lu-rail", type: "fill", ...src("landuse"), minzoom: 11, filter: cls("railway"), paint: { "fill-color": P.rail } });
  add({ id: "lu-military", type: "fill", ...src("landuse"), minzoom: 10, filter: cls("military"), paint: { "fill-color": P.military } });
  // zones industrielles / logistiques : teinte dédiée + liseré
  add({ id: "lu-ind", type: "fill", ...src("landuse"), minzoom: 9, filter: cls("industrial", "garages", "quarry"),
    paint: { "fill-color": P.ind, "fill-opacity": lin([[9, 0.5], [11, 1]]) } });
  add({ id: "lu-health", type: "fill", ...src("landuse"), minzoom: 12, filter: cls("hospital"), paint: { "fill-color": P.hospital } });
  add({ id: "lu-school", type: "fill", ...src("landuse"), minzoom: 13, filter: cls("school", "university", "college", "kindergarten"), paint: { "fill-color": P.school } });
  add({ id: "park", type: "fill", ...src("park"), paint: { "fill-color": P.park, "fill-opacity": lin([[6, 0.6], [11, 1]]) } });
  add({ id: "lu-green", type: "fill", ...src("landuse"), minzoom: 12, filter: cls("stadium", "pitch", "playground", "zoo"), paint: { "fill-color": P.pitch } });
  add({ id: "lu-cemetery", type: "fill", ...src("landuse"), minzoom: 12, filter: cls("cemetery"), paint: { "fill-color": P.cemetery } });
  add({ id: "aero-area", type: "fill", ...src("aeroway"), minzoom: 10, filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": P.aeroArea } });

  /* ===== eau ===== */
  add({ id: "water", type: "fill", ...src("water"), filter: ["!=", ["get", "brunnel"], "tunnel"], paint: { "fill-color": P.water } });
  add({ id: "waterway", type: "line", ...src("waterway"), minzoom: 8, filter: ["!=", ["get", "brunnel"], "tunnel"], layout: ROUND,
    paint: { "line-color": P.waterLine,
      "line-width": exp15([[8, ["match", CLASS, "river", 0.8, 0.2]], [12, ["match", CLASS, "river", 1.8, ["canal"], 1.4, 0.6]], [17, ["match", CLASS, "river", 7, ["canal"], 5, 2.5]]]) } });

  add({ id: "lu-ind-line", type: "line", ...src("landuse"), minzoom: 12, filter: cls("industrial", "garages"),
    paint: { "line-color": P.indLine, "line-width": lin([[12, 0.6], [16, 1.6]]), "line-opacity": lin([[12, 0], [13, 1]]) } });
  add({ id: "runway", type: "line", ...src("aeroway"), minzoom: 10, filter: ["all", ["==", ["geometry-type"], "LineString"], cls("runway", "taxiway")],
    paint: { "line-color": P.runway, "line-width": exp15([[10, ["match", CLASS, "runway", 1.2, 0.4]], [14, ["match", CLASS, "runway", 14, 3]], [18, ["match", CLASS, "runway", 90, 18]]]) } });

  /* ===== bâtiments (à plat, puis en 3D à partir du z15.5) ===== */
  add({ id: "building", type: "fill", ...src("building"), minzoom: 13, maxzoom: 17,
    paint: { "fill-color": P.building, "fill-outline-color": P.buildingLine, "fill-opacity": lin([[13, 0], [14, 1]]) } });

  /* ===== tunnels (pointillés, estompés) ===== */
  add({ id: "tunnel-case", type: "line", ...src("transportation"), minzoom: 11, filter: ["all", brunnel("tunnel"), cls(...ROAD_CLASSES)],
    layout: { "line-join": "round", "line-sort-key": SORT() },
    paint: { "line-color": colorOf(P, "C"), "line-width": roadWidth(EDGE), "line-dasharray": [0.5, 0.35], "line-opacity": 0.8 } });
  add({ id: "tunnel-fill", type: "line", ...src("transportation"), minzoom: 11, filter: ["all", brunnel("tunnel"), cls(...ROAD_CLASSES)],
    layout: { ...ROUND, "line-sort-key": SORT() },
    paint: { "line-color": night ? colorOf(P, "") : P.tunnelFill, "line-width": roadWidth(), "line-opacity": night ? 0.45 : 1 } });

  /* ===== chemins, voies ferrées, bacs ===== */
  add({ id: "path", type: "line", ...src("transportation"), minzoom: 15.5, filter: ["all", cls("path"), ["!=", ["get", "brunnel"], "tunnel"]],
    layout: ROUND, paint: { "line-color": P.path, "line-width": lin([[15.5, 0.6], [18, 1.6]]), "line-dasharray": [1.2, 1.8],
      "line-opacity": lin([[15.5, 0], [16.5, ["match", ["get", "subclass"], ["footway", "steps", "platform", "corridor"], 0.55, 0.9]]]) } });
  add({ id: "rail", type: "line", ...src("transportation"), minzoom: 9, filter: ["all", cls("rail", "transit"), ["!=", ["get", "brunnel"], "tunnel"]],
    paint: { "line-color": P.railLine, "line-width": lin([[9, 0.5], [14, 1.3], [18, 2.6]]),
      "line-opacity": ["case", ["==", CLASS, "transit"], 0.6, 1] } });
  add({ id: "rail-hatch", type: "line", ...src("transportation"), minzoom: 14.5, filter: ["all", cls("rail"), ["!=", ["get", "brunnel"], "tunnel"]],
    paint: { "line-color": P.railLine, "line-width": lin([[14.5, 3], [18, 6]]), "line-dasharray": [0.15, 2.5] } });
  add({ id: "ferry", type: "line", ...src("transportation"), minzoom: 8, filter: cls("ferry"),
    paint: { "line-color": P.ferry, "line-width": lin([[8, 0.6], [14, 1.6]]), "line-dasharray": [3, 2] } });

  /* ===== routes au sol : toutes les bordures, puis tous les remplissages (carrefours propres) ===== */
  const roadFilter = ["all", ground, cls(...ROAD_CLASSES)];
  add({ id: "road-case", type: "line", ...src("transportation"), minzoom: 5, filter: roadFilter,
    layout: { ...ROUND, "line-sort-key": SORT() },
    paint: { "line-color": colorOf(P, "C"), "line-width": roadWidth(EDGE),
      // à petite échelle, seules les grandes routes ont une bordure
      "line-opacity": lin([[5, ["match", CLASS, "motorway", 0.8, 0]], [8, ["match", CLASS, "motorway", 1, "trunk", 0.5, 0]],
        [10, ["match", CLASS, ["motorway", "trunk", "primary"], 1, 0.6]], [12, 1]]) } });
  add({ id: "road-fill", type: "line", ...src("transportation"), minzoom: 5, filter: roadFilter,
    layout: { ...ROUND, "line-sort-key": SORT() },
    paint: { "line-color": colorOf(P, ""), "line-width": roadWidth() } });
  add({ id: "track", type: "line", ...src("transportation"), minzoom: 13, filter: ["all", ground, cls("track")],
    layout: ROUND, paint: { "line-color": P.track, "line-width": exp15([[13, 0.6], [16, 1.6], [19, 4]]), "line-dasharray": [2.5, 1.2] } });

  /* ===== ponts : bordure foncée, posés au-dessus ===== */
  const bridgeFilter = ["all", brunnel("bridge"), cls(...ROAD_CLASSES)];
  const bridgeSort = SORT(["*", 20, ["coalesce", ["get", "layer"], 1]]);
  add({ id: "bridge-case", type: "line", ...src("transportation"), minzoom: 11, filter: bridgeFilter,
    layout: { "line-cap": "butt", "line-join": "round", "line-sort-key": bridgeSort },
    paint: { "line-color": P.bridgeC, "line-width": roadWidth(BRIDGE_EDGE), "line-opacity": night ? 0.9 : 0.75 } });
  add({ id: "bridge-fill", type: "line", ...src("transportation"), minzoom: 11, filter: bridgeFilter,
    layout: { "line-cap": "butt", "line-join": "round", "line-sort-key": bridgeSort },
    paint: { "line-color": colorOf(P, ""), "line-width": roadWidth() } });

  /* ===== sens uniques (motif discret, à fort zoom) ===== */
  for (const [dir, img] of [[1, "oneway"], [-1, "oneway-r"]])
    add({ id: "oneway" + (dir < 0 ? "-r" : ""), type: "line", ...src("transportation"), minzoom: 16,
      filter: ["all", ["==", ["get", "oneway"], dir], cls("trunk", "primary", "secondary", "tertiary", "minor", "service"), ["!=", ["get", "brunnel"], "tunnel"]],
      layout: { "line-join": "round" },
      paint: { "line-pattern": `${img}-${T}`, "line-width": lin([[16, 6], [19, 8]]), "line-opacity": lin([[16, 0], [16.6, night ? 0.85 : 0.75]]) } });

  add({ id: "boundary", type: "line", ...src("boundary"), filter: ["all", ["<=", ["get", "admin_level"], 2], ["!=", ["get", "maritime"], 1]],
    paint: { "line-color": P.boundary, "line-width": lin([[3, 0.8], [10, 2]]), "line-dasharray": [3, 1.5, 1, 1.5] } });

  /* ===== bâtiments 3D (vue navigation) ===== */
  add({ id: "building-3d", type: "fill-extrusion", ...src("building"), minzoom: 15.5, filter: ["!", ["has", "hide_3d"]],
    paint: {
      "fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["get", "render_height"], 6], 4, P.b3d[0], 40, P.b3d[1]],
      "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
      "fill-extrusion-height": ["interpolate", ["linear"], ["zoom"], 15.5, 0, 16.3, ["coalesce", ["get", "render_height"], 6]],
      "fill-extrusion-opacity": night ? 0.92 : 0.88,
      "fill-extrusion-vertical-gradient": true,
    } });

  /* ===================== textes et pictos ===================== */
  // (le premier calque « symbol » sert de repère : main.js insère l'itinéraire juste en dessous)
  const REG = ["Noto Sans Regular"], BOLD = ["Noto Sans Bold"], ITAL = ["Noto Sans Italic"];

  add({ id: "housenum", type: "symbol", ...src("housenumber"), minzoom: 17.5,
    layout: { "text-field": ["get", "housenumber"], "text-font": REG, "text-size": 11, "text-padding": 4 },
    paint: { "text-color": P.label, "text-halo-color": P.halo, "text-halo-width": 1.4, "text-opacity": 0.7 } });
  add({ id: "waterway-name", type: "symbol", ...src("waterway"), minzoom: 13, filter: ["all", ["has", "name"], cls("river", "canal")],
    layout: { "text-field": NAME, "text-font": ITAL, "text-size": 12.5, "symbol-placement": "line", "symbol-spacing": 400, "text-letter-spacing": 0.1 },
    paint: { "text-color": P.waterLabel, "text-halo-color": P.halo, "text-halo-width": 1.4 } });
  add({ id: "water-name", type: "symbol", ...src("water_name"), minzoom: 9, filter: ["==", ["geometry-type"], "Point"],
    layout: { "text-field": NAME, "text-font": ITAL, "text-size": lin([[9, 12], [15, 15]]), "text-max-width": 7, "text-letter-spacing": 0.08 },
    paint: { "text-color": P.waterLabel, "text-halo-color": P.halo, "text-halo-width": 1.4 } });
  add({ id: "water-name-line", type: "symbol", ...src("water_name"), minzoom: 9, filter: ["==", ["geometry-type"], "LineString"],
    layout: { "text-field": NAME, "text-font": ITAL, "text-size": 13, "symbol-placement": "line", "text-letter-spacing": 0.1 },
    paint: { "text-color": P.waterLabel, "text-halo-color": P.halo, "text-halo-width": 1.4 } });

  // noms de rues
  add({ id: "road-name-minor", type: "symbol", ...src("transportation_name"), minzoom: 14.5, filter: cls("minor", "service"),
    layout: { "text-field": NAME, "text-font": REG, "symbol-placement": "line", "text-max-angle": 28, "symbol-spacing": 280, "text-padding": 2,
      "text-size": lin([[14.5, 11], [17, 14], [19, 16]]) },
    paint: { "text-color": P.roadLabel, "text-halo-color": P.halo, "text-halo-width": 1.8 } });
  add({ id: "road-name", type: "symbol", ...src("transportation_name"), minzoom: 12.5, filter: cls("trunk", "primary", "secondary", "tertiary"),
    layout: { "text-field": NAME, "text-font": REG, "symbol-placement": "line", "text-max-angle": 28, "symbol-spacing": 320, "text-padding": 2,
      "text-size": lin([[12.5, 11], [17, 15], [19, 17]]), "text-letter-spacing": 0.01 },
    paint: { "text-color": P.roadLabel, "text-halo-color": P.halo, "text-halo-width": 2 } });

  // pictos utiles au routier
  const poi = (id, filter, img, minzoom, extra = {}) => add({ id, type: "symbol", ...src("poi"), minzoom, filter,
    layout: { "icon-image": img, "icon-size": lin([[minzoom, 0.8], [Math.max(16, minzoom + 1), 1]]), "icon-padding": 3,
      "text-field": ["step", ["zoom"], "", 15.5, NAME], "text-font": REG, "text-size": 11.5, "text-anchor": "top", "text-offset": [0, 1.25],
      "text-optional": true, "text-max-width": 8, ...extra },
    paint: { "text-color": P.poiLabel, "text-halo-color": P.halo, "text-halo-width": 1.6 } });
  poi("poi-parking", ["all", cls("parking"), ["==", ["get", "subclass"], "parking"]], `poi-parking-${T}`, 18, { "text-field": "", "icon-padding": 8 });
  poi("poi-aire", cls("picnic_site"), `poi-aire-${T}`, 14);
  poi("poi-logistics", ["all", cls("office"), ["==", ["get", "subclass"], "logistics"]], `poi-logistics-${T}`, 14);
  poi("poi-toll", ["all", cls("toll_booth"), ["<=", ["get", "rank"], 1]], `poi-toll-${T}`, 11.5, { "text-field": ["step", ["zoom"], "", 14, NAME] });
  poi("poi-fuel", ["all", cls("fuel"), ["==", ["get", "subclass"], "fuel"]], `poi-fuel-${T}`, 12.5);

  // numéros de sortie d'autoroute
  add({ id: "exit-num", type: "symbol", ...src("transportation_name"), minzoom: 12,
    filter: ["all", ["==", ["geometry-type"], "Point"], ["==", ["get", "subclass"], "junction"], ["has", "ref"], ["<=", ["get", "ref_length"], 4]],
    layout: { "text-field": ["get", "ref"], "text-font": BOLD, "text-size": lin([[12, 10], [16, 12]]), "icon-image": "sh-exit",
      "icon-text-fit": "both", "icon-text-fit-padding": [1, 3, 1, 3], "text-padding": 4, "text-anchor": "bottom-left", "text-offset": [0.4, -0.3] },
    paint: { "text-color": "#ffffff", "text-halo-color": "#2b3644", "text-halo-width": 1 } });

  // cartouches de routes : A rouge, N rouge, D/M jaune, E vert (image choisie selon la 1re lettre)
  const REF = ["get", "ref"];
  const KIND = ["match", ["slice", REF, 0, 1], "A", "a", "N", "n", "D", "d", "M", "d", "E", "e", "x"];
  const SHIELD_COL = { a: "#d0202d", n: "#d0202d", d: "#ffd33d", e: "#1d8a4b", x: "#ffffff" };
  const shield = (id, filter, minzoom, field = REF, kind = KIND, spacing = 380) => add({ id, type: "symbol", ...src("transportation_name"), minzoom,
    filter: ["all", ["==", ["geometry-type"], "LineString"], ...filter],
    layout: { "symbol-placement": "line", "symbol-spacing": spacing, "text-field": field, "text-font": BOLD,
      "text-size": lin([[minzoom, 10.5], [14, 12], [17, 13]]), "text-rotation-alignment": "viewport", "icon-rotation-alignment": "viewport",
      "icon-image": ["concat", "sh-", kind], "icon-text-fit": "both", "icon-text-fit-padding": [1.5, 3.5, 1.5, 3.5],
      "text-padding": 6, "text-letter-spacing": 0.02 },
    // le halo de la couleur du cartouche sert de repli si l'image manque
    paint: { "text-color": ["match", kind, ["d", "x"], "#1b1b1b", "#ffffff"],
      "text-halo-color": ["match", kind, "a", SHIELD_COL.a, "n", SHIELD_COL.n, "d", SHIELD_COL.d, "e", SHIELD_COL.e, SHIELD_COL.x], "text-halo-width": 2 } });
  const hasRef = [["has", "ref"], ["<=", ["get", "ref_length"], 6]];
  const EREF = ["case",
    ["==", ["get", "route_1_network"], "e-road"], ["get", "route_1_ref"],
    ["==", ["get", "route_2_network"], "e-road"], ["get", "route_2_ref"],
    ["==", ["get", "route_3_network"], "e-road"], ["get", "route_3_ref"], ""];
  shield("shield-e", [cls("motorway", "trunk"), ["!=", EREF, ""]], 7, EREF, "e", 700);
  shield("shield-ter", [cls("tertiary"), ...hasRef], 13.5, REF, KIND, 320);
  shield("shield-sec", [cls("secondary"), ...hasRef], 11.5, REF, KIND, 360);
  shield("shield-major", [cls("trunk", "primary"), ...hasRef], 8.5);
  shield("shield-mw", [cls("motorway"), ...hasRef], 5.5);

  // lieux
  add({ id: "place-small", type: "symbol", ...src("place"), minzoom: 12.5, filter: cls("suburb", "quarter", "neighbourhood"),
    layout: { "text-field": NAME, "text-font": BOLD, "text-size": lin([[12.5, 10.5], [16, 13]]), "text-transform": "uppercase",
      "text-letter-spacing": 0.12, "text-max-width": 8, "text-padding": 6 },
    paint: { "text-color": P.suburb, "text-halo-color": P.halo, "text-halo-width": 1.6 } });
  add({ id: "place-hamlet", type: "symbol", ...src("place"), minzoom: 13, filter: cls("hamlet", "isolated_dwelling"),
    layout: { "text-field": NAME, "text-font": REG, "text-size": lin([[13, 11.5], [16, 14]]), "text-max-width": 8 },
    paint: { "text-color": P.village, "text-halo-color": P.halo, "text-halo-width": 1.8 } });
  add({ id: "place-village", type: "symbol", ...src("place"), minzoom: 10.5, filter: cls("village"),
    layout: { "text-field": NAME, "text-font": BOLD, "text-size": lin([[10.5, 10.5], [13, 12.5], [16, 15]]), "text-max-width": 8 },
    paint: { "text-color": P.village, "text-halo-color": P.halo, "text-halo-width": 1.8 } });
  add({ id: "place-town", type: "symbol", ...src("place"), minzoom: 7, maxzoom: 16, filter: cls("town"),
    layout: { "text-field": NAME, "text-font": BOLD, "text-size": lin([[7, 10.5], [10, 12], [14, 17]]), "text-max-width": 8,
      "icon-image": ["step", ["zoom"], `dot-${T}`, 10, ""], "text-variable-anchor": ["step", ["zoom"], ["literal", ["left", "right", "top", "bottom"]], 10, ["literal", ["center"]]],
      "text-radial-offset": ["step", ["zoom"], 0.55, 10, 0], "icon-optional": true },
    paint: { "text-color": P.town, "text-halo-color": P.halo, "text-halo-width": 2 } });
  add({ id: "place-city", type: "symbol", ...src("place"), minzoom: 4, maxzoom: 15, filter: cls("city"),
    layout: { "text-field": NAME, "text-font": BOLD, "text-max-width": 8, "text-letter-spacing": 0.01,
      "text-size": ["interpolate", ["linear"], ["zoom"], 4, ["step", ["get", "rank"], 14, 3, 12, 6, 10.5], 8, ["step", ["get", "rank"], 18, 3, 15, 6, 13],
        10, ["step", ["get", "rank"], 21, 3, 17, 6, 14.5], 13, ["step", ["get", "rank"], 25, 3, 20, 6, 18]],
      "icon-image": ["step", ["zoom"], `dot-big-${T}`, 9, ""], "text-variable-anchor": ["step", ["zoom"], ["literal", ["right", "left", "top", "bottom"]], 9, ["literal", ["center"]]],
      "text-radial-offset": ["step", ["zoom"], 0.6, 9, 0], "icon-optional": true },
    paint: { "text-color": P.city, "text-halo-color": P.halo, "text-halo-width": 2.2 } });
  add({ id: "place-country", type: "symbol", ...src("place"), maxzoom: 7, filter: cls("country"),
    layout: { "text-field": NAME, "text-font": BOLD, "text-size": lin([[3, 12], [6, 15]]), "text-transform": "uppercase", "text-letter-spacing": 0.2, "text-max-width": 7 },
    paint: { "text-color": P.suburb, "text-halo-color": P.halo, "text-halo-width": 2 } });

  return {
    version: 8,
    name: "GPS SPL " + theme,
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: { omt: { type: "vector", url: "https://tiles.openfreemap.org/planet" } },
    light: { anchor: "viewport", color: "#ffffff", intensity: night ? 0.22 : 0.3, position: [1.4, 200, 40] },
    sky: night
      ? { "sky-color": "#0d1520", "horizon-color": "#1f2b3a", "fog-color": P.bg, "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.7, "fog-ground-blend": 0.85, "atmosphere-blend": 0 }
      : { "sky-color": "#a9d8fb", "horizon-color": "#e8f3fb", "fog-color": P.bg, "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.7, "fog-ground-blend": 0.85, "atmosphere-blend": 0 },
    layers: L,
  };
}

/* ===================== trait d'itinéraire ===================== */
// Calques à ajouter (dans cet ordre, sous le 1er calque symbol) sur la source GeoJSON « routes »
// (propriété sel = 1 pour l'itinéraire choisi, 0 pour les variantes). Les id route-alt / route-casing /
// route-main sont conservés (traffic.js se place sous « route-alt », main.js écoute les clics dessus).
export const ROUTE_COLORS = {
  day: { main: "#1a8cf0", casing: "#0b4f96", glow: "#1a8cf0", alt: "#8ea3bf" },
  night: { main: "#3dbbff", casing: "#e6f6ff", glow: "#3dbbff", alt: "#6a809f" },
};
const MAIN = [[6, 3.5], [10, 5], [13, 7], [15, 9], [17, 13], [19, 20]];
/** Largeur du trait principal (à réutiliser pour les bouchons « route-jam ») */
export const routeWidth = () => exp15(MAIN);

export function routeLayers(theme = "day") {
  const C = ROUTE_COLORS[theme] || ROUTE_COLORS.day;
  const T = theme === "night" ? "n" : "d";
  const sel = (v) => ["==", ["get", "sel"], v];
  const ROUND = { "line-cap": "round", "line-join": "round" };
  const plus = (stops, k) => exp15(stops.map(([z, w]) => [z, +(w + k * (z >= 15 ? 1.4 : 1)).toFixed(2)]));
  return [
    { id: "route-alt", type: "line", source: "routes", filter: sel(0), layout: ROUND,
      paint: { "line-color": C.alt, "line-width": exp15([[6, 3], [12, 5.5], [16, 9], [19, 14]]), "line-opacity": 0.9 } },
    { id: "route-glow", type: "line", source: "routes", filter: sel(1), layout: ROUND,
      paint: { "line-color": C.glow, "line-width": plus(MAIN, 10), "line-blur": 6, "line-opacity": theme === "night" ? 0.35 : 0.22 } },
    { id: "route-casing", type: "line", source: "routes", filter: sel(1), layout: ROUND,
      paint: { "line-color": C.casing, "line-width": plus(MAIN, 3.5) } },
    { id: "route-main", type: "line", source: "routes", filter: sel(1), layout: ROUND,
      paint: { "line-color": C.main, "line-width": exp15(MAIN) } },
    { id: "route-arrows", type: "symbol", source: "routes", filter: sel(1), minzoom: 14,
      layout: { "symbol-placement": "line", "symbol-spacing": ["interpolate", ["linear"], ["zoom"], 14, 80, 17, 120], "icon-image": `route-arrow-${T}`,
        "icon-size": lin([[14, 0.6], [15, 0.7], [17, 0.9], [19, 1.15]]), "icon-rotation-alignment": "map", "icon-pitch-alignment": "map",
        "icon-allow-overlap": true, "icon-ignore-placement": true, "icon-padding": 0 },
      paint: { "icon-opacity": 0.95 } },
  ];
}
