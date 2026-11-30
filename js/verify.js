// Double vérification d'un itinéraire SPL.
// Le moteur Valhalla ignore certains tags très courants en France (maxweightrating = panneau « 3,5 t »,
// maxweight:hgv…). On récupère donc les panneaux le long du trajet (Overpass), on détecte les rues
// réellement empruntées qui sont interdites au véhicule, puis on recalcule en les excluant.
import { classify, overpass } from "./restrictions.js";
import { dist, cumulative, pointAlong, bearing } from "./util.js";

const KEYS = "maxweight|maxweightrating|maxweight:hgv|maxweightrating:hgv|maxheight|maxheight:physical|maxwidth|maxlength|maxaxleload|hgv|hazmat";

/** Simplification Douglas-Peucker (tolérance en mètres) pour garder une requête de taille raisonnable */
function simplify(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const k = Math.cos(pts[0][1] * Math.PI / 180) * 111195;
  const xy = pts.map((p) => [p[0] * k, p[1] * 111195]);
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let md = 0, mi = -1;
    const [ax, ay] = xy[a], [bx, by] = xy[b], dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy || 1;
    for (let i = a + 1; i < b; i++) {
      const t = Math.max(0, Math.min(1, ((xy[i][0] - ax) * dx + (xy[i][1] - ay) * dy) / L));
      const d = Math.hypot(xy[i][0] - ax - t * dx, xy[i][1] - ay - t * dy);
      if (d > md) { md = d; mi = i; }
    }
    if (md > tol && mi > 0) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Distance (m) d'un point à une polyligne, en repère local */
function distToLine(p, line) {
  const k = Math.cos(p[1] * Math.PI / 180);
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    const ax = (line[i][0] - p[0]) * k, ay = line[i][1] - p[1], bx = (line[i + 1][0] - p[0]) * k, by = line[i + 1][1] - p[1];
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy) * 111195;
    if (d < best) best = d;
  }
  return best;
}

async function fetchRestrictionsAlong(coords) {
  const pts = simplify(coords, 6);
  const parts = [];
  for (let i = 0; i < pts.length; i += 350) parts.push(pts.slice(Math.max(0, i - 1), i + 350));
  // 1) routes le long du trajet, 2) filtre sur les clés de restriction (bien plus rapide qu'un filtre regex sur les clés)
  const around = parts.map((p) => `way(around:15,${p.map((x) => `${x[1].toFixed(5)},${x[0].toFixed(5)}`).join(",")})["highway"];`).join("\n");
  const keys = KEYS.split("|").map((k) => `way.r["${k}"];`).join("\n");
  const q = `[out:json][timeout:90];(\n${around}\n)->.r;(\n${keys}\n);out tags geom;`;
  const d = await overpass(q, 90000);
  return (d.elements || []).filter((e) => e.type === "way" && e.geometry && e.geometry.length > 1);
}

/**
 * Renvoie les rues interdites au véhicule que l'itinéraire emprunte réellement.
 * atEnd = la rue touche le départ ou l'arrivée (accès riverain / livraison : impossible à éviter).
 */
export async function findViolations(route) {
  const ways = await fetchRestrictionsAlong(route.coords);
  const c = route.coords, start = c[0], end = c[c.length - 1];
  const out = [];
  for (const w of ways) {
    const cl = classify(w.tags || {});
    if (!cl || !cl.block) continue;
    const g = w.geometry.map((p) => [p.lon, p.lat]);
    let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
    for (const p of g) { minLon = Math.min(minLon, p[0]); maxLon = Math.max(maxLon, p[0]); minLat = Math.min(minLat, p[1]); maxLat = Math.max(maxLat, p[1]); }
    const m = 0.0003; // ~25 m
    const wayLen = cumulative(g).at(-1);
    // portions de l'itinéraire qui longent la rue à moins de 8 m
    let along = 0, run = null;
    const runs = [];
    for (let i = 0; i < c.length - 1; i++) {
      const a = c[i], b = c[i + 1];
      const inBox = !(a[0] < minLon - m || a[0] > maxLon + m || a[1] < minLat - m || a[1] > maxLat + m);
      if (inBox && distToLine(a, g) < 8 && distToLine(b, g) < 8) {
        along += dist(a, b);
        if (run) run[1] = route.cum[i + 1]; else run = [route.cum[i], route.cum[i + 1]];
      } else if (run) { runs.push(run); run = null; }
    }
    if (run) runs.push(run);
    if (along < Math.min(30, wayLen * 0.6)) continue; // simple croisement, pas emprunté
    const atEnd = distToLine(start, g) < 30 || distToLine(end, g) < 30;
    out.push({ id: w.id, name: (w.tags.name || w.tags.ref || "rue sans nom"), reason: cl.reason, geom: g, atEnd, runs: runs.filter((r) => r[1] - r[0] > 5) });
  }
  return out;
}

/** Petit rectangle (5 sommets) centré sur p, orienté selon le cap : bloque le tronçon sans toucher les rues voisines */
function rect(p, hd, halfLen = 4, halfWid = 3) {
  const kx = Math.cos(p[1] * Math.PI / 180) * 111195, ky = 111195;
  const r = hd * Math.PI / 180, ux = Math.sin(r), uy = Math.cos(r); // direction de la route (est, nord)
  const pt = (l, w) => [p[0] + (ux * l + uy * w) / kx, p[1] + (uy * l - ux * w) / ky];
  const ring = [pt(-halfLen, -halfWid), pt(halfLen, -halfWid), pt(halfLen, halfWid), pt(-halfLen, halfWid)];
  ring.push(ring[0]);
  return ring;
}

/** Rectangles d'exclusion pour une violation : milieu de chaque portion empruntée, puis tous les ~120 m */
function rectsFor(route, v) {
  const main = [], extra = [];
  for (const [a, b] of v.runs) {
    const mid = (a + b) / 2;
    const at = (d) => { const p = pointAlong(route.coords, route.cum, d).p, q = pointAlong(route.coords, route.cum, d + 3).p; return rect(p, bearing(p, q)); };
    main.push(at(mid));
    for (let d = mid + 120; d < b - 15; d += 120) extra.push(at(d));
    for (let d = mid - 120; d > a + 15; d -= 120) extra.push(at(d));
  }
  return { main, extra };
}

const MAX_VERTICES = 100; // limite du serveur Valhalla pour exclude_polygons

/**
 * Vérifie l'itinéraire et le corrige si besoin (jusqu'à 3 passes).
 * reroute(excludePolygons) doit renvoyer un nouvel itinéraire.
 * Résultat : { route, avoided:[...], remaining:[...] }
 */
export async function verifyAndFix(route, reroute) {
  const avoided = [], rings = [], done = new Set();
  let cur = route;
  const pack = (v) => ({ route: cur, avoided: avoided.filter((a) => !v.some((x) => x.id === a.id)), remaining: v, exclusions: rings.slice() });
  for (let pass = 0; pass < 4; pass++) {
    const v = await findViolations(cur);
    const fixable = v.filter((x) => !x.atEnd && x.runs.length);
    if (!fixable.length) return pack(v);
    const before = rings.length;
    const sets = fixable.map((x) => rectsFor(cur, x));
    const room = () => (MAX_VERTICES - (rings.length + 1) * 5) >= 0;
    for (const st of sets) for (const r of st.main) if (room()) rings.push(r);
    for (const st of sets) for (const r of st.extra) if (room()) rings.push(r);
    for (const x of fixable) if (!done.has(x.id)) { done.add(x.id); avoided.push(x); }
    if (rings.length === before) return pack(v); // plus de place pour exclure
    cur = await reroute(rings.slice());
  }
  return pack(await findViolations(cur));
}
