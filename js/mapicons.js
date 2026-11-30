// Images de la carte dessinées à la volée (aucun fichier sprite à héberger) :
// cartouches de routes à la française, numéros de sortie, pictogrammes PL, flèches.
// Le style (mapstyle.js) se contente de nommer les images ; dès que MapLibre en réclame une
// (événement « styleimagemissing », y compris après un changement jour/nuit), on la dessine ici.
//
// Usage (une seule fois, juste après la création de la carte) : installMapIcons(map)

const PR = () => Math.min(3, Math.max(2, Math.round(window.devicePixelRatio || 2)));

function canvas(w, h, pr) {
  const c = document.createElement("canvas");
  c.width = Math.round(w * pr); c.height = Math.round(h * pr);
  const g = c.getContext("2d");
  g.scale(pr, pr);
  return g;
}
const pixels = (g) => g.getImageData(0, 0, g.canvas.width, g.canvas.height);

function rrect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.arcTo(x + w, y, x + w, y + r, r);
  g.lineTo(x + w, y + h - r); g.arcTo(x + w, y + h, x + w - r, y + h, r);
  g.lineTo(x + r, y + h); g.arcTo(x, y + h, x, y + h - r, r);
  g.lineTo(x, y + r); g.arcTo(x, y, x + r, y, r);
  g.closePath();
}

/* ---------- cartouches (étirables autour du texte : icon-text-fit) ---------- */
// A = autoroute (rouge, filet blanc), N = nationale (rouge), D/M = départementale (jaune),
// E = européenne (vert), X = autre (blanc), exit = numéro de sortie d'autoroute.
const SHIELDS = {
  a: { fill: "#d0202d", edge: "#ffffff", ring: "#ffffff", line: "#8e0f17" },
  n: { fill: "#d0202d", edge: "#ffffff", line: "#8e0f17" },
  d: { fill: "#ffd33d", edge: "#ffffff", line: "#a17b00" },
  e: { fill: "#1d8a4b", edge: "#ffffff", ring: "#ffffff", line: "#0d5a2f" },
  x: { fill: "#ffffff", edge: "#ffffff", line: "#8d99a8" },
  exit: { fill: "#24508f", edge: "#ffffff", line: "#173763" },
};

function shield(spec, pr) {
  const W = 28, H = 24;
  const g = canvas(W, H, pr);
  // ombre douce pour détacher le cartouche de la route
  g.fillStyle = "rgba(10,20,35,0.28)";
  rrect(g, 1.5, 2.6, W - 3, H - 3.6, 5); g.fill();
  // liseré extérieur (blanc) puis contour fin foncé
  g.fillStyle = spec.line; rrect(g, 1, 1, W - 2, H - 3, 5.2); g.fill();
  g.fillStyle = spec.edge; rrect(g, 1.8, 1.8, W - 3.6, H - 4.6, 4.4); g.fill();
  g.fillStyle = spec.fill; rrect(g, 3.2, 3.2, W - 6.4, H - 7.4, 3.2); g.fill();
  if (spec.ring) { g.strokeStyle = spec.ring; g.lineWidth = 0.9; rrect(g, 4.6, 4.6, W - 9.2, H - 10.2, 2); g.stroke(); }
  if (spec.line === SHIELDS.x.line) { g.strokeStyle = spec.line; g.lineWidth = 0.8; rrect(g, 3.2, 3.2, W - 6.4, H - 7.4, 3.2); g.stroke(); }
  const s = (v) => Math.round(v * pr);
  return [pixels(g), { pixelRatio: pr, stretchX: [[s(8), s(W - 8)]], stretchY: [[s(8), s(H - 10)]], content: [s(6), s(5), s(W - 6), s(H - 7)] }];
}

/* ---------- pictogrammes (pastille arrondie + dessin blanc) ---------- */
const BADGE = { fuel: "#2f6fd6", aire: "#1f9257", toll: "#56657a", parking: "#2f6fd6", logistics: "#7357c4" };

const GLYPHS = {
  // pompe à carburant
  fuel(g, bg) {
    g.fillStyle = "#fff"; rrect(g, 3, 2.2, 7.2, 11.6, 1.3); g.fill();
    g.fillRect(2, 12.8, 9.2, 1.8);
    g.fillStyle = bg; rrect(g, 4.4, 3.7, 4.4, 3.4, 0.6); g.fill();
    g.strokeStyle = "#fff"; g.lineWidth = 1.35; g.lineCap = "round"; g.lineJoin = "round";
    g.beginPath(); g.moveTo(10.2, 6.8); g.lineTo(11.6, 6.8); g.quadraticCurveTo(12.6, 6.8, 12.6, 7.8); g.lineTo(12.6, 11.6);
    g.quadraticCurveTo(12.6, 12.8, 13.5, 12.8); g.quadraticCurveTo(14.4, 12.8, 14.4, 11.6); g.lineTo(14.4, 5.6); g.lineTo(12.8, 3.8); g.stroke();
  },
  // P de parking
  parking(g) {
    g.fillStyle = "#fff";
    g.fill(new Path2D("M4.2 2.2h4.9a4.1 4.1 0 0 1 0 8.2H6.9v4H4.2zM6.9 4.6v3.4h2.1a1.7 1.7 0 0 0 0-3.4z"), "evenodd");
  },
  // aire de repos : arbre + table de pique-nique (comme le panneau français)
  aire(g) {
    g.fillStyle = "#fff";
    g.beginPath(); g.arc(5.6, 5.4, 3.7, 0, Math.PI * 2); g.fill();
    g.fillRect(4.9, 7.5, 1.4, 6.9);
    g.fillRect(8.3, 8.4, 6.8, 1.5);
    g.fillRect(8.6, 11.4, 6.2, 1.2);
    g.strokeStyle = "#fff"; g.lineWidth = 1.2; g.lineCap = "round";
    g.beginPath(); g.moveTo(9.6, 9.6); g.lineTo(8.9, 14.4); g.moveTo(13.8, 9.6); g.lineTo(14.5, 14.4); g.stroke();
  },
  // péage : cabine + barrière
  toll(g, bg) {
    g.fillStyle = "#fff";
    g.fillRect(1.6, 3, 6.4, 1.5);
    g.fillRect(2.3, 4.5, 5, 9.9);
    g.fillStyle = bg; g.fillRect(3.4, 5.8, 2.8, 2.6);
    g.fillStyle = "#fff"; rrect(g, 7.3, 8.2, 7.6, 2.3, 1); g.fill();
    g.fillStyle = bg; g.fillRect(9.7, 8.2, 1.4, 2.3); g.fillRect(12.5, 8.2, 1.4, 2.3);
  },
  // entrepôt / logistique
  logistics(g, bg) {
    g.fillStyle = "#fff";
    g.fill(new Path2D("M1.6 6.6L8 2.6l6.4 4v7.8H1.6z"));
    g.fillStyle = bg; g.fillRect(4.3, 8.4, 7.4, 6);
    g.fillStyle = "#fff"; g.fillRect(4.3, 9.7, 7.4, 0.9); g.fillRect(4.3, 11.6, 7.4, 0.9);
  },
};

function badge(kind, night, pr, size = 24) {
  const bg = BADGE[kind];
  const pad = 2, S = size + pad * 2;
  const g = canvas(S, S + 1, pr);
  g.fillStyle = night ? "rgba(0,0,0,0.55)" : "rgba(15,30,50,0.25)";
  rrect(g, pad, pad + 1.2, size, size, size * 0.3); g.fill();
  g.fillStyle = night ? "#0f151c" : "#ffffff";
  rrect(g, pad, pad, size, size, size * 0.3); g.fill();
  g.fillStyle = bg;
  rrect(g, pad + 1.8, pad + 1.8, size - 3.6, size - 3.6, size * 0.24); g.fill();
  const k = (size - 6) / 16;
  g.save(); g.translate(pad + 3, pad + 3); g.scale(k, k);
  GLYPHS[kind](g, bg);
  g.restore();
  return [pixels(g), { pixelRatio: pr }];
}

/* ---------- flèches ---------- */
// chevron blanc posé sur le trait d'itinéraire (pointe dans le sens de la ligne)
function routeArrow(pr, night) {
  const W = 16, H = 16;
  const g = canvas(W, H, pr);
  g.lineCap = "round"; g.lineJoin = "round";
  g.strokeStyle = night ? "rgba(4,30,56,0.45)" : "rgba(4,40,80,0.35)"; g.lineWidth = 4.6;
  g.beginPath(); g.moveTo(5.5, 3.5); g.lineTo(10.5, 8); g.lineTo(5.5, 12.5); g.stroke();
  g.strokeStyle = "#ffffff"; g.lineWidth = 2.6;
  g.beginPath(); g.moveTo(5.5, 3.5); g.lineTo(10.5, 8); g.lineTo(5.5, 12.5); g.stroke();
  return [pixels(g), { pixelRatio: pr }];
}

// motif de sens unique (line-pattern) : petite flèche au milieu d'un long vide
function onewayPattern(pr, night, reverse) {
  const W = 64, H = 8;
  const g = canvas(W, H, pr);
  if (reverse) { g.translate(W, 0); g.scale(-1, 1); }
  g.fillStyle = night ? "#a9b7c7" : "#8d9aab";
  g.fillRect(W / 2 - 5, H / 2 - 0.8, 6, 1.6);
  g.beginPath(); g.moveTo(W / 2 + 4.5, H / 2); g.lineTo(W / 2 - 0.5, H / 2 - 3.2); g.lineTo(W / 2 - 0.5, H / 2 + 3.2); g.closePath(); g.fill();
  return [pixels(g), { pixelRatio: pr }];
}

// point de localité (petites échelles) : rond clair cerclé, plus grand pour les villes
function placeDot(pr, night, big) {
  const S = big ? 12 : 9, c = S / 2;
  const g = canvas(S, S, pr);
  g.fillStyle = night ? "#e9eef4" : "#ffffff";
  g.strokeStyle = night ? "#0f151c" : "#3a4350";
  g.lineWidth = big ? 2.2 : 1.8;
  g.beginPath(); g.arc(c, c, c - g.lineWidth / 2 - 0.3, 0, Math.PI * 2); g.fill(); g.stroke();
  if (big) { g.fillStyle = night ? "#0f151c" : "#3a4350"; g.beginPath(); g.arc(c, c, 1.6, 0, Math.PI * 2); g.fill(); }
  return [pixels(g), { pixelRatio: pr }];
}

/** Fabrique l'image demandée par son nom (null si inconnue). Noms : voir mapstyle.js */
export function makeMapImage(id) {
  const pr = PR();
  let m;
  if ((m = /^dot(-big)?-(d|n)$/.exec(id))) return placeDot(pr, m[2] === "n", !!m[1]);
  if ((m = /^sh-(a|n|d|e|x|exit)$/.exec(id))) return shield(SHIELDS[m[1]], pr);
  if ((m = /^poi-(fuel|aire|toll|parking|logistics)-(d|n)$/.exec(id))) return badge(m[1], m[2] === "n", pr, m[1] === "parking" ? 20 : 24);
  if ((m = /^route-arrow-(d|n)$/.exec(id))) return routeArrow(pr, m[1] === "n");
  if ((m = /^oneway(-r)?-(d|n)$/.exec(id))) return onewayPattern(pr, m[2] === "n", !!m[1]);
  return null;
}

export function installMapIcons(map) {
  map.on("styleimagemissing", (e) => {
    if (map.hasImage(e.id)) return;
    try {
      const img = makeMapImage(e.id);
      if (img) map.addImage(e.id, img[0], img[1]);
    } catch (err) { console.warn("icône carte", e.id, err); }
  });
}
