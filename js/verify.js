// Double vérification d'un itinéraire SPL.
// Le moteur Valhalla ignore certains tags très courants en France (maxweightrating = panneau « 3,5 t »,
// maxweight:hgv…), et TomTom n'a pas toutes les limitations OSM. On récupère donc les panneaux le long du trajet
// (Overpass), on détecte les rues réellement empruntées qui sont interdites au véhicule, puis on recalcule en les excluant.
import { classify, overpass } from "./restrictions.js";
import { cumulative, pointAlong, bearing, nearestOnSeg } from "./util.js";

// tags de restriction (valeurs numériques seulement : maxheight=default / none ne servent à rien)
const NUM_KEYS = ["maxweight", "maxweightrating", "maxweight:hgv", "maxweightrating:hgv", "maxheight", "maxheight:physical", "maxwidth", "maxlength", "maxaxleload"];
const COND_KEYS = ["hgv:conditional", "access:conditional", "vehicle:conditional", "motor_vehicle:conditional",
  "maxweight:conditional", "maxweightrating:conditional", "maxweight:hgv:conditional", "maxweightrating:hgv:conditional",
  "maxheight:conditional", "maxwidth:conditional", "maxlength:conditional", "maxaxleload:conditional"];
const FILTERS = [
  ...NUM_KEYS.map((k) => `way.r["${k}"~"^[0-9]"];`),
  ...COND_KEYS.map((k) => `way.r["${k}"];`),
  `way.r["hgv"~"^(no|destination|delivery)$"];`, `way.r["hazmat"="no"];`, `way.r["hazmat:water"="no"];`,
].join("\n");
// voies jamais empruntées par un camion : ignorées (évite qu'un trottoir ou une piste cyclable « gagne » le tracé)
const NOT_ROAD = /^(footway|cycleway|path|steps|pedestrian|bridleway|corridor|elevator|platform|proposed|construction|abandoned|razed|bus_stop|via_ferrata)$/;

const TOL = 8;          // m : distance max tracé / rue pour dire qu'on la longe
const ANGLE = 35;       // ° : écart de direction max entre le tracé et la rue
const MARGIN = 0.75;    // m : une autre rue plus proche d'au moins ça « prend » le tronçon (rue parallèle, pont, tunnel)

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

/* ---------- index spatial (grille) de segments ---------- */
const CELL = 0.0005; // ~ 55 m
const key = (x, y) => x * 100003 + y;
class SegIndex {
  constructor() { this.m = new Map(); }
  add(line, ref) {
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i], b = line[i + 1];
      const x0 = Math.floor(Math.min(a[0], b[0]) / CELL), x1 = Math.floor(Math.max(a[0], b[0]) / CELL);
      const y0 = Math.floor(Math.min(a[1], b[1]) / CELL), y1 = Math.floor(Math.max(a[1], b[1]) / CELL);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 400) continue; // segment aberrant
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const k = key(x, y);
        let l = this.m.get(k); if (!l) this.m.set(k, (l = []));
        l.push(ref, i);
      }
    }
  }
  /** appelle fn(ref, i) pour les segments des cellules autour de p (rayon ~ 1 cellule) */
  near(p, fn) {
    const cx = Math.floor(p[0] / CELL), cy = Math.floor(p[1] / CELL);
    for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) {
      const l = this.m.get(key(x, y));
      if (l) for (let j = 0; j < l.length; j += 2) fn(l[j], l[j + 1]);
    }
  }
}

const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180); // 0..180

/** Sens unique d'une rue OSM : 1 = sens du tracé OSM, -1 = sens inverse, 0 = double sens */
function onewayDir(t) {
  const o = t.oneway;
  if (o === "yes" || o === "true" || o === "1") return 1;
  if (o === "-1" || o === "reverse") return -1;
  if (o === "no") return 0;
  if (t.junction === "roundabout" || t.junction === "circular" || t.highway === "motorway") return 1;
  return 0;
}

/** Distance (m) de p à la polyligne g + cap du segment le plus proche */
function nearestOnLine(p, g) {
  let best = Infinity, bi = 0;
  for (let i = 0; i < g.length - 1; i++) {
    const d = nearestOnSeg(p, g[i], g[i + 1]).d;
    if (d < best) { best = d; bi = i; }
  }
  return { d: best, i: bi };
}

/**
 * Rues interdites que l'itinéraire emprunte réellement (fonction pure, testable hors ligne).
 * ways : éléments Overpass (type way, tags, geometry) = rues à restriction + rues voisines.
 * Un tronçon du tracé est attribué à une rue interdite seulement si :
 *  - il la longe à moins de 8 m sur ses deux extrémités,
 *  - dans la même direction (et dans le sens autorisé si elle est à sens unique),
 *  - et aucune autre rue alignée n'est nettement plus proche (rue parallèle, voie sous un pont, tunnel…).
 */
export function matchViolations(route, ways, now = new Date()) {
  const c = route.coords, cum = route.cum || cumulative(c);
  const start = c[0], end = c[c.length - 1];
  const all = [], idx = new SegIndex();
  for (const w of ways) {
    if (w.type !== "way" || !w.geometry || w.geometry.length < 2) continue;
    const t = w.tags || {};
    if (t.highway && NOT_ROAD.test(t.highway)) continue;
    const g = w.geometry.map((p) => [p.lon, p.lat]);
    const o = { id: w.id, tags: t, g, ow: onewayDir(t) };
    idx.add(g, all.length);
    all.push(o);
  }
  // cap local de la rue r au segment i, dans le sens autorisé (null si double sens)
  const segHd = (r, i) => bearing(r.g[i], r.g[i + 1]);
  /** distance d'un point du tracé (cap hd) à la rue r si elle est alignée, sinon Infinity */
  const alignedDist = (r, p, hd, i0) => {
    let best = Infinity;
    const scan = (i) => {
      const q = nearestOnSeg(p, r.g[i], r.g[i + 1]);
      if (q.d >= best) return;
      const h = segHd(r, i), diff = angDiff(h, hd);
      if (hd == null || r.g[i][0] === r.g[i + 1][0] && r.g[i][1] === r.g[i + 1][1]) { best = q.d; return; }
      if (Math.min(diff, 180 - diff) > ANGLE) return;   // croisement, pas alignement
      if (r.ow === 1 && diff > 90) return;               // à contre-sens d'un sens unique : ce n'est pas elle
      if (r.ow === -1 && diff < 90) return;
      best = q.d;
    };
    if (i0 != null) scan(i0); else for (let i = 0; i < r.g.length - 1; i++) scan(i);
    return best;
  };

  const out = [];
  for (const w of all) {
    const cl = classify(w.tags, now);
    if (!cl || !cl.block) continue;
    let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
    for (const p of w.g) { minLon = Math.min(minLon, p[0]); maxLon = Math.max(maxLon, p[0]); minLat = Math.min(minLat, p[1]); maxLat = Math.max(maxLat, p[1]); }
    const m = 0.0003; // ~25 m
    const wayLen = cumulative(w.g).at(-1);
    let along = 0, run = null, ambiguous = 0;
    const runs = [];
    for (let i = 0; i < c.length - 1; i++) {
      const a = c[i], b = c[i + 1];
      const inBox = !(a[0] < minLon - m || a[0] > maxLon + m || a[1] < minLat - m || a[1] > maxLat + m)
        || !(b[0] < minLon - m || b[0] > maxLon + m || b[1] < minLat - m || b[1] > maxLat + m);
      let ok = false;
      if (inBox) {
        const segLen = cum[i + 1] - cum[i];
        const hd = segLen > 2 ? bearing(a, b) : null;
        const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const da = nearestOnLine(a, w.g).d, db = nearestOnLine(b, w.g).d;
        if (da < TOL && db < TOL) {
          const dw = alignedDist(w, mid, hd);
          if (dw < TOL) {
            // une autre rue alignée nettement plus proche « prend » le tronçon
            let rival = Infinity;
            const seen = new Set();
            idx.near(mid, (ri, si) => {
              const r = all[ri];
              if (r === w || r.id === w.id || seen.has(ri * 1e5 + si)) return;
              seen.add(ri * 1e5 + si);
              const d = alignedDist(r, mid, hd, si);
              if (d < rival) rival = d;
            });
            if (rival < dw - MARGIN) ok = false;
            else { ok = true; if (rival < dw + MARGIN) ambiguous += segLen; }
          }
        }
      }
      if (ok) {
        along += cum[i + 1] - cum[i];
        if (run && cum[i] - run[1] < 12) run[1] = cum[i + 1]; else { if (run) runs.push(run); run = [cum[i], cum[i + 1]]; }
      }
    }
    if (run) runs.push(run);
    // longée sur au moins 30 m (ou 60 % d'une rue courte) ; sinon simple croisement / frôlement
    if (along < Math.min(30, wayLen * 0.6)) continue;
    // tronçon entièrement ambigu (deux rues superposées, ex. pont au-dessus d'une route) et court : on ne conclut pas
    if (ambiguous > along * 0.9 && along < 60) continue;
    const nearStart = nearestOnLine(start, w.g).d < 30, nearEnd = nearestOnLine(end, w.g).d < 30;
    const t = w.tags;
    out.push({
      id: w.id, name: (t.name || t.ref || "rue sans nom"), reason: cl.reason, local: !!cl.local, geom: w.g,
      atEnd: nearStart || nearEnd, nearStart, nearEnd, along: Math.round(along), wayLen: Math.round(wayLen),
      runs: runs.filter((r) => r[1] - r[0] > 5),
    });
  }
  return out;
}

/**
 * Restrictions « sauf desserte / livraison » (local) : autorisées si on part ou arrive dans la zone,
 * c.-à-d. la rue touche le départ / l'arrivée, ou s'enchaîne (moins de 150 m de rue normale) avec une telle rue.
 */
function splitLocal(v) {
  const locals = v.filter((x) => x.local && x.runs.length)
    .map((x) => ({ x, lo: Math.min(...x.runs.map((r) => r[0])), hi: Math.max(...x.runs.map((r) => r[1])) }));
  const ok = new Set(v.filter((x) => x.local && x.atEnd));
  // chaîne depuis l'arrivée (rue qui touche l'arrivée, puis celles qui s'y enchaînent)
  let edge = Math.min(...locals.filter((e) => e.x.nearEnd).map((e) => e.lo));
  for (const e of [...locals].sort((a, b) => b.hi - a.hi)) if (e.hi >= edge - 150) { ok.add(e.x); edge = Math.min(edge, e.lo); }
  // chaîne depuis le départ
  edge = Math.max(...locals.filter((e) => e.x.nearStart).map((e) => e.hi));
  for (const e of [...locals].sort((a, b) => a.lo - b.lo)) if (e.lo <= edge + 150) { ok.add(e.x); edge = Math.max(edge, e.hi); }
  return { allowed: v.filter((x) => ok.has(x)), rest: v.filter((x) => !ok.has(x)) };
}

/* ---------- récupération des rues (Overpass) avec cache : alternatives et recalculs réutilisent les données ---------- */
const cache = { ways: new Map(), idx: new SegIndex(), lines: [], at: 0, n: 0 };
const CACHE_MS = 15 * 60e3;
function resetCache() { cache.ways = new Map(); cache.idx = new SegIndex(); cache.lines = []; cache.at = Date.now(); cache.n = 0; }
/** Vide le cache des rues (tests ; ou pour forcer des données fraîches) */
export const clearVerifyCache = resetCache;

/** Parties du tracé (simplifié) qui ne longent pas (à 3 m près) un tracé déjà vérifié */
function uncoveredParts(pts) {
  const covered = pts.map((p) => {
    let ok = false;
    cache.idx.near(p, (li, si) => { if (!ok) { const l = cache.lines[li]; if (nearestOnSeg(p, l[si], l[si + 1]).d < 3) ok = true; } });
    return ok;
  });
  const parts = [];
  let cur = null;
  for (let i = 0; i < pts.length; i++) {
    if (!covered[i] || (i + 1 < pts.length && !covered[i + 1]) || (i > 0 && !covered[i - 1])) { (cur ||= []).push(pts[i]); }
    else if (cur) { parts.push(cur); cur = null; }
  }
  if (cur) parts.push(cur);
  return parts.map((p) => (p.length === 1 ? [p[0], p[0]] : p));
}

async function fetchRestrictionsAlong(coords) {
  if (Date.now() - cache.at > CACHE_MS || cache.n > 40000) resetCache();
  const pts = simplify(coords, 6);
  const todo = uncoveredParts(pts);
  if (todo.length) {
    const parts = [];
    for (const seg of todo) for (let i = 0; i < seg.length; i += 300) parts.push(seg.slice(Math.max(0, i - 1), i + 300));
    // 1) routes le long du trajet, 2) celles qui ont une restriction, 3) leurs voisines (pour départager rues parallèles, ponts…)
    const around = parts.map((p) => `way(around:15,${p.map((x) => `${x[1].toFixed(5)},${x[0].toFixed(5)}`).join(",")})["highway"];`).join("\n");
    const q = `[out:json][timeout:90];(\n${around}\n)->.r;(\n${FILTERS}\n)->.bad;way.r(around.bad:20)->.nb;(.bad;.nb;);out tags geom;`;
    const d = await overpass(q, 25000);
    for (const e of d.elements || []) if (e.type === "way" && e.geometry && !cache.ways.has(e.id)) { cache.ways.set(e.id, e); cache.n++; }
    for (const seg of todo) { cache.idx.add(seg, cache.lines.length); cache.lines.push(seg); }
  }
  return [...cache.ways.values()];
}

/**
 * Renvoie les rues interdites au véhicule que l'itinéraire emprunte réellement.
 * atEnd = la rue touche le départ ou l'arrivée (impossible à éviter) ;
 * local = interdite seulement en transit (« sauf desserte / livraisons »).
 * Les rues « sauf desserte » où l'on part / arrive sont autorisées : elles ne sont pas renvoyées
 * (voir findViolationsDetailed().allowed).
 */
export async function findViolations(route) {
  return (await findViolationsDetailed(route)).violations;
}
export async function findViolationsDetailed(route) {
  const ways = await fetchRestrictionsAlong(route.coords);
  const v = matchViolations(route, ways);
  const { allowed, rest } = splitLocal(v);
  return { violations: rest, allowed };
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

const MAX_VERTICES = 100; // limite du serveur Valhalla pour exclude_polygons (20 rectangles)
const MAX_RINGS = { tomtom: 10, osm: MAX_VERTICES / 5 }; // TomTom : 10 zones à éviter au plus

/**
 * Vérifie l'itinéraire et le corrige si besoin (jusqu'à 4 recalculs).
 * reroute(excludePolygons) doit renvoyer un nouvel itinéraire.
 * Résultat : { route, avoided:[...], remaining:[...], exclusions, allowed:[...] }
 * Les exclusions sont triées par importance (un rectangle par portion empruntée d'abord) : un moteur
 * limité (TomTom, 10 zones) garde les plus utiles.
 */
export async function verifyAndFix(route, reroute) {
  const avoided = [], mains = [], extras = [], done = new Set();
  let cur = route;
  const maxRings = () => MAX_RINGS[cur.engine] || MAX_RINGS.osm;
  const rings = () => [...mains, ...extras].slice(0, maxRings());
  let allowed = [];
  // une rue est souvent coupée en plusieurs tronçons OSM : une seule ligne par nom + motif pour l'affichage
  const same = (a, b) => a.id === b.id || (a.name === b.name && a.reason === b.reason && a.name !== "rue sans nom");
  const uniq = (l) => l.filter((x, i) => l.findIndex((y) => same(x, y) && !!x.atEnd === !!y.atEnd) === i);
  const pack = (v) => ({ route: cur, avoided: uniq(avoided.filter((a) => !v.some((x) => same(x, a)))), remaining: uniq(v), exclusions: rings(), allowed: uniq(allowed) });
  for (let pass = 0; pass < 4; pass++) {
    const res = await findViolationsDetailed(cur);
    const v = res.violations; allowed = res.allowed;
    const fixable = v.filter((x) => !x.atEnd && x.runs.length);
    if (!fixable.length) return pack(v);
    const before = rings().map((r) => r.join()).join("|");
    for (const x of fixable) {
      const st = rectsFor(cur, x);
      mains.push(...st.main); extras.push(...st.extra);
      if (!done.has(x.id)) { done.add(x.id); avoided.push(x); }
    }
    const now = rings();
    if (now.map((r) => r.join()).join("|") === before) return pack(v); // plus de place pour exclure
    // recalcul impossible (aucun trajet sans ces rues, réseau…) : on garde le trajet et on signale ce qui reste
    let next = null;
    try { next = await reroute(now); } catch (e) { console.warn("recalcul en évitant les rues interdites impossible :", e.message); }
    if (!next || !next.coords || next.coords.length < 2) return pack(v);
    cur = next;
    // aucun moteur ne sait éviter ces zones (route.js : TomTom les ignore et Valhalla ne trouve rien) :
    // inutile d'insister (chaque passe coûte des requêtes et du temps), on vérifie ce trajet et on s'arrête
    if (next.exclusionsIgnored) break;
  }
  return pack((await findViolationsDetailed(cur)).violations);
}
