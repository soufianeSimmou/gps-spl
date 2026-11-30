// Aperçu d'itinéraire : comparaison des alternatives (cartes + bulles de durée sur la carte).
import { esc, dist, pointAlong, fmtDist, fmtDur, fmtClock } from "./util.js";

const MIN = 60;

/** Raisons et faits marquants de chaque itinéraire, comparés à la recommandation (routes[0]) */
export function compareRoutes(routes) {
  const best = routes[0];
  const minTime = Math.min(...routes.map((r) => r.time));
  const minLen = Math.min(...routes.map((r) => r.length));
  const minJam = Math.min(...routes.map((r) => r.trafficDelay || 0));
  return routes.map((r, i) => {
    const why = [];
    if (i === 0) why.push({ t: "Recommandé", c: "reco" });
    if (routes.length > 1) {
      if (r.time === minTime && i !== 0) why.push({ t: "Le plus rapide", c: "good" });
      if (r.length === minLen && r.length < best.length * 0.97) why.push({ t: "Le plus court", c: "good" });
      if (i && best.hasToll && !r.hasToll) why.push({ t: "Sans péage", c: "good" });
      if (i && best.hasHighway && !r.hasHighway) why.push({ t: "Sans autoroute", c: "good" });
      if (i && (r.trafficDelay || 0) === minJam && (best.trafficDelay || 0) - minJam > 3 * MIN) why.push({ t: "Moins de bouchons", c: "good" });
    }
    const facts = [];
    if ((r.trafficDelay || 0) > 90) facts.push({ t: `+${Math.round(r.trafficDelay / MIN)} min de bouchons`, c: "jam" });
    if (r.hasToll) facts.push({ t: "Péage", c: "toll" });
    if (r.hasHighway) facts.push({ t: "Autoroute", c: "mw" });
    if (r.hasFerry) facts.push({ t: "Ferry", c: "" });
    const dt = Math.round((r.time - best.time) / MIN);
    const dl = r.length - best.length;
    return { why, facts, delta: i === 0 ? "" : dt >= 1 ? `+${dt} min` : dt <= -1 ? `${dt} min` : "même durée", deltaLen: i === 0 || Math.abs(dl) < 1000 ? "" : `${dl > 0 ? "+" : "−"}${fmtDist(Math.abs(dl))}` };
  });
}

export function routeCardsHtml(routes, sel) {
  const cmp = compareRoutes(routes);
  const now = Date.now();
  return routes.map((r, i) => {
    const c = cmp[i];
    const chips = [...c.why, ...c.facts].map((x) => `<span class="tag ${x.c}">${esc(x.t)}</span>`).join("");
    return `
    <button class="rcard ${i === sel ? "sel" : ""}" data-i="${i}" aria-pressed="${i === sel}">
      <span class="rradio" aria-hidden="true"></span>
      <span class="rmain">
        <span class="rtop"><span class="rtime">${fmtDur(r.time)}</span>${c.delta ? `<span class="rdelta ${c.delta.startsWith("+") ? "" : "neg"}">${esc(c.delta)}</span>` : ""}<span class="rarr">arrivée <b>${fmtClock(now + r.time * 1000)}</b></span></span>
        <span class="rsub"><span class="rlen">${fmtDist(r.length)}${c.deltaLen ? ` <span class="muted">(${c.deltaLen})</span>` : ""}</span>${chips}</span>
      </span>
    </button>`;
  }).join("");
}

/** Résumé d'un itinéraire sur une ligne (aperçu replié) */
export function routeMiniText(r) {
  return `${fmtDur(r.time)} · ${fmtDist(r.length)} · arrivée ${fmtClock(Date.now() + r.time * 1000)}`;
}

export function loadingHtml(text) {
  return `<div class="skel"><span></span><span></span></div><div class="skel short"><span></span><span></span></div>
    <div class="loadtxt"><div class="spin sm"></div>${esc(text)}</div>`;
}

/* ---------- bulles de durée posées sur chaque tracé ---------- */
function sample(coords, step) {
  const out = [];
  for (let i = 0; i < coords.length; i += step) out.push(coords[i]);
  return out;
}
/** Point du tracé le plus éloigné des autres itinéraires (là où il se distingue) */
function anchorOf(r, others) {
  const fr = [];
  for (let f = 0.2; f <= 0.8001; f += 0.05) fr.push(f);
  if (!others.length) return pointAlong(r.coords, r.cum, r.length * 0.5).p;
  const pts = others.map((o) => sample(o.coords, Math.max(1, Math.floor(o.coords.length / 400))));
  let best = null, bestD = -1;
  for (const f of fr) {
    const p = pointAlong(r.coords, r.cum, r.length * f).p;
    let m = Infinity;
    for (const set of pts) for (const q of set) { const d = dist(p, q); if (d < m) m = d; }
    const score = m - Math.abs(f - 0.5) * 50; // à écart égal, préfère le milieu
    if (score > bestD) { bestD = score; best = p; }
  }
  return best;
}

export class RouteBubbles {
  constructor(map, onSelect) { this.map = map; this.onSelect = onSelect; this.markers = []; this.key = null; }
  show(routes, sel) {
    const key = routes.map((r) => r.length + ":" + r.time).join("|");
    if (key !== this.key) {
      this.clear();
      this.key = key;
      const base = routes[0]?.time || 0;
      this.markers = routes.map((r, i) => {
        const el = document.createElement("div");
        el.className = "rbubble";
        el.setAttribute("role", "button");
        el.innerHTML = `<b>${fmtDur(r.time)}</b>${i && Math.round((r.time - base) / MIN) >= 1 ? `<small>+${Math.round((r.time - base) / MIN)} min</small>` : ""}`;
        el.addEventListener("click", (e) => { e.stopPropagation(); this.onSelect(i); });
        const others = routes.filter((_, j) => j !== i);
        return new maplibregl.Marker({ element: el, anchor: "bottom", offset: [0, -6] }).setLngLat(anchorOf(r, others)).addTo(this.map);
      });
    }
    this.markers.forEach((m, i) => m.getElement().classList.toggle("sel", i === sel));
  }
  clear() { this.markers.forEach((m) => m.remove()); this.markers = []; this.key = null; }
}
