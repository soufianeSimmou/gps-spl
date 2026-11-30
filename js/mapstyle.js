// Style de carte maison : doux, arrondi, sans icônes inutiles.
// Données : tuiles vectorielles OpenFreeMap (schéma OpenMapTiles).

const PALETTES = {
  day: {
    bg: "#f1f4f7", residential: "#eaeef3", industrial: "#ece9f2", wood: "#cfe8c8", grass: "#daf0d2", park: "#d3eecb",
    water: "#a5d8fa", building: "#e2e7ed", building3d: "#dde3ea", airport: "#e7eaf0", runway: "#d3d9e2", rail: "#c5ccd5",
    minor: "#ffffff", minorCase: "#d5dde7", sec: "#ffffff", secCase: "#c6d0dc", prim: "#fff3c9", primCase: "#ecd081",
    mw: "#ffc76b", mwCase: "#eba443", path: "#cfd6df", boundary: "#b6a6d6",
    label: "#4b5a6b", labelHalo: "#ffffff", city: "#1d2834", water_label: "#4a8fbf", refText: "#7a4a00", refHalo: "#ffe0a3",
  },
  night: {
    // fond sombre mais routes bien lisibles (contraste fort)
    bg: "#111821", residential: "#161f2a", industrial: "#18202c", wood: "#13241e", grass: "#14251f", park: "#162a22",
    water: "#0b2a44", building: "#1f2935", building3d: "#2a3644", airport: "#18212c", runway: "#2c3846", rail: "#3a4757",
    minor: "#4a5a6d", minorCase: "#0d131a", sec: "#64788f", secCase: "#0d131a", prim: "#b39550", primCase: "#3d3015",
    mw: "#e0a33c", mwCase: "#5e4413", path: "#3a4757", boundary: "#7a6aa8",
    label: "#d5dee8", labelHalo: "#0d131a", city: "#ffffff", water_label: "#7db8e4", refText: "#2a1c00", refHalo: "#e0a33c",
  },
};

const NAME = ["coalesce", ["get", "name:fr"], ["get", "name:latin"], ["get", "name"]];
const cls = (...c) => ["match", ["get", "class"], c, true, false];
const isTunnel = ["==", ["get", "brunnel"], "tunnel"];
const notTunnel = ["!=", ["get", "brunnel"], "tunnel"];
const ramp = ["==", ["get", "ramp"], 1];
const notRamp = ["!=", ["get", "ramp"], 1];

/** Largeur de ligne par zoom ; add = surplus pour la bordure */
const W = (stops, add = 0) => ["interpolate", ["exponential", 1.45], ["zoom"], ...stops.flatMap(([z, w]) => [z, w > 0 ? w + add : 0])];

const ROADS = [
  // id, filtre, largeurs, couleur, bordure, zoom mini
  ["service", ["all", cls("service", "track")], [[13.5, 0], [14, 0.8], [18, 8]], "minor", "minorCase", 13.5],
  ["minor", ["all", cls("minor")], [[11.5, 0], [12, 0.4], [14, 2.6], [18, 14]], "minor", "minorCase", 11.5],
  ["secondary", ["all", cls("secondary", "tertiary"), notRamp], [[8, 0], [9, 0.5], [12, 1.8], [14, 4.6], [18, 17]], "sec", "secCase", 8],
  ["primary", ["all", cls("primary", "trunk"), notRamp], [[5, 0], [6, 0.5], [10, 1.8], [14, 6], [18, 21]], "prim", "primCase", 5],
  ["link", ["all", cls("motorway", "trunk", "primary", "secondary", "tertiary"), ramp], [[10.5, 0], [11, 0.6], [14, 3], [18, 11]], "prim", "primCase", 10.5],
  ["motorway", ["all", cls("motorway"), notRamp], [[4, 0], [5, 0.7], [10, 2.6], [14, 7], [18, 23]], "mw", "mwCase", 4],
];

export function buildStyle(theme = "day") {
  const P = PALETTES[theme] || PALETTES.day;
  const L = [];
  const add = (l) => L.push(l);

  add({ id: "bg", type: "background", paint: { "background-color": P.bg } });
  add({ id: "landuse-res", type: "fill", source: "omt", "source-layer": "landuse", filter: cls("residential", "suburb", "neighbourhood"),
    paint: { "fill-color": P.residential } });
  add({ id: "landuse-ind", type: "fill", source: "omt", "source-layer": "landuse", minzoom: 11, filter: cls("industrial", "commercial", "retail", "railway"),
    paint: { "fill-color": P.industrial } });
  add({ id: "wood", type: "fill", source: "omt", "source-layer": "landcover", filter: cls("wood", "forest"), paint: { "fill-color": P.wood } });
  add({ id: "grass", type: "fill", source: "omt", "source-layer": "landcover", filter: cls("grass", "farmland", "wetland"),
    paint: { "fill-color": P.grass, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 6, 0.35, 12, 0.8] } });
  add({ id: "park", type: "fill", source: "omt", "source-layer": "park", paint: { "fill-color": P.park } });
  add({ id: "landuse-green", type: "fill", source: "omt", "source-layer": "landuse", filter: cls("cemetery", "stadium", "pitch", "playground"),
    paint: { "fill-color": P.park } });
  add({ id: "airport", type: "fill", source: "omt", "source-layer": "aeroway", minzoom: 10, filter: ["==", ["geometry-type"], "Polygon"],
    paint: { "fill-color": P.airport } });
  add({ id: "runway", type: "line", source: "omt", "source-layer": "aeroway", minzoom: 10, filter: cls("runway", "taxiway"),
    layout: { "line-cap": "round" }, paint: { "line-color": P.runway, "line-width": W([[10, 1], [14, 12], [18, 60]]) } });
  add({ id: "water", type: "fill", source: "omt", "source-layer": "water", filter: notTunnel, paint: { "fill-color": P.water } });
  add({ id: "waterway", type: "line", source: "omt", "source-layer": "waterway", filter: notTunnel,
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": P.water, "line-width": ["interpolate", ["linear"], ["zoom"], 8, ["match", ["get", "class"], "river", 1, 0.3], 16, ["match", ["get", "class"], "river", 6, 2]] } });
  add({ id: "building", type: "fill", source: "omt", "source-layer": "building", minzoom: 13, maxzoom: 15.5,
    paint: { "fill-color": P.building, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0, 14, 1] } });

  // tunnels (estompés)
  for (const [id, f, stops, col] of ROADS)
    add({ id: "tunnel-" + id, type: "line", source: "omt", "source-layer": "transportation", filter: ["all", f, isTunnel],
      layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": P[col], "line-width": W(stops), "line-opacity": 0.45 } });

  add({ id: "path", type: "line", source: "omt", "source-layer": "transportation", minzoom: 15, filter: ["all", cls("path", "pedestrian"), notTunnel],
    layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": P.path, "line-width": W([[15, 0.8], [18, 3]]), "line-dasharray": [0.1, 2] } });
  add({ id: "rail", type: "line", source: "omt", "source-layer": "transportation", minzoom: 9, filter: ["all", cls("rail", "transit"), notTunnel],
    paint: { "line-color": P.rail, "line-width": W([[9, 0.5], [14, 1.5], [18, 3]]) } });

  // routes : toutes les bordures puis tous les remplissages -> carrefours propres
  for (const [id, f, stops, , cas, mz] of ROADS)
    add({ id: "case-" + id, type: "line", source: "omt", "source-layer": "transportation", minzoom: mz, filter: ["all", f, notTunnel],
      layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": P[cas], "line-width": W(stops, 2.4), "line-opacity": ["interpolate", ["linear"], ["zoom"], mz, 0, mz + 1.5, 1] } });
  for (const [id, f, stops, col, , mz] of ROADS)
    add({ id: "road-" + id, type: "line", source: "omt", "source-layer": "transportation", minzoom: mz, filter: ["all", f, notTunnel],
      layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": P[col], "line-width": W(stops) } });

  add({ id: "building-3d", type: "fill-extrusion", source: "omt", "source-layer": "building", minzoom: 15,
    filter: ["!", ["has", "hide_3d"]],
    paint: { "fill-extrusion-color": P.building3d, "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
      "fill-extrusion-height": ["interpolate", ["linear"], ["zoom"], 15, 0, 16, ["coalesce", ["get", "render_height"], 6]], "fill-extrusion-opacity": 0.85 } });
  add({ id: "boundary", type: "line", source: "omt", "source-layer": "boundary", filter: ["all", ["<=", ["get", "admin_level"], 2], ["!=", ["get", "maritime"], 1]],
    paint: { "line-color": P.boundary, "line-width": W([[3, 0.6], [10, 2]]), "line-dasharray": [2, 2] } });

  // ---- textes ----
  const font = (b) => [b ? "Noto Sans Bold" : "Noto Sans Regular"];
  for (const [id, geom, place] of [["water-name-pt", "Point", "point"], ["water-name-line", "LineString", "line"]])
    add({ id, type: "symbol", source: "omt", "source-layer": "water_name", minzoom: 10, filter: ["==", ["geometry-type"], geom],
      layout: { "text-field": NAME, "text-font": ["Noto Sans Italic"], "text-size": 13, "symbol-placement": place },
      paint: { "text-color": P.water_label, "text-halo-color": P.labelHalo, "text-halo-width": 1.5 } });
  add({ id: "road-name", type: "symbol", source: "omt", "source-layer": "transportation_name", minzoom: 13,
    filter: cls("minor", "tertiary", "secondary", "primary", "trunk", "service"),
    layout: { "text-field": NAME, "text-font": font(false), "symbol-placement": "line", "text-max-angle": 30,
      "text-size": ["interpolate", ["linear"], ["zoom"], 13, 11, 18, 15] },
    paint: { "text-color": P.label, "text-halo-color": P.labelHalo, "text-halo-width": 2 } });
  add({ id: "road-ref", type: "symbol", source: "omt", "source-layer": "transportation_name", minzoom: 7,
    filter: ["all", cls("motorway", "trunk", "primary"), ["has", "ref"], ["<=", ["get", "ref_length"], 6]],
    layout: { "text-field": ["get", "ref"], "text-font": font(true), "text-size": 11, "symbol-placement": "line", "symbol-spacing": 450,
      "text-rotation-alignment": "viewport", "text-padding": 8 },
    paint: { "text-color": P.refText, "text-halo-color": P.refHalo, "text-halo-width": 5 } });
  add({ id: "housenum", type: "symbol", source: "omt", "source-layer": "housenumber", minzoom: 17.5,
    layout: { "text-field": ["get", "housenumber"], "text-font": font(false), "text-size": 11 },
    paint: { "text-color": P.label, "text-halo-color": P.labelHalo, "text-halo-width": 1.5, "text-opacity": 0.7 } });
  add({ id: "place-small", type: "symbol", source: "omt", "source-layer": "place", minzoom: 12,
    filter: cls("suburb", "quarter", "neighbourhood", "hamlet"),
    layout: { "text-field": NAME, "text-font": font(true), "text-size": ["interpolate", ["linear"], ["zoom"], 12, 11, 16, 14], "text-transform": "uppercase", "text-letter-spacing": 0.08, "text-max-width": 8 },
    paint: { "text-color": P.label, "text-halo-color": P.labelHalo, "text-halo-width": 2, "text-opacity": 0.75 } });
  add({ id: "place-village", type: "symbol", source: "omt", "source-layer": "place", minzoom: 10, filter: cls("village"),
    layout: { "text-field": NAME, "text-font": font(true), "text-size": ["interpolate", ["linear"], ["zoom"], 10, 11, 15, 15], "text-max-width": 8 },
    paint: { "text-color": P.city, "text-halo-color": P.labelHalo, "text-halo-width": 2 } });
  add({ id: "place-town", type: "symbol", source: "omt", "source-layer": "place", minzoom: 7, filter: cls("town"),
    layout: { "text-field": NAME, "text-font": font(true), "text-size": ["interpolate", ["linear"], ["zoom"], 7, 11, 14, 17], "text-max-width": 8 },
    paint: { "text-color": P.city, "text-halo-color": P.labelHalo, "text-halo-width": 2.2 } });
  add({ id: "place-city", type: "symbol", source: "omt", "source-layer": "place", minzoom: 4, maxzoom: 15, filter: cls("city"),
    layout: { "text-field": NAME, "text-font": font(true), "text-size": ["interpolate", ["linear"], ["zoom"], 4, ["case", ["<=", ["get", "rank"], 3], 13, 10], 12, 22], "text-max-width": 8 },
    paint: { "text-color": P.city, "text-halo-color": P.labelHalo, "text-halo-width": 2.5 } });
  add({ id: "place-country", type: "symbol", source: "omt", "source-layer": "place", maxzoom: 7, filter: cls("country"),
    layout: { "text-field": NAME, "text-font": font(true), "text-size": 14, "text-transform": "uppercase", "text-letter-spacing": 0.15 },
    paint: { "text-color": P.label, "text-halo-color": P.labelHalo, "text-halo-width": 2 } });

  return {
    version: 8,
    name: "GPS SPL " + theme,
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: { omt: { type: "vector", url: "https://tiles.openfreemap.org/planet" } },
    layers: L,
  };
}
