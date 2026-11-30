// Vue de la rue : photos libres Panoramax (photothèque de rue IGN / OpenStreetMap France, API publique
// sans clé, CC-BY-SA), avec repli vers Google Street View par simple lien (pas de clé, pas d'intégration).
//
//   findStreetPhotos(lon, lat, opts)  -> photos proches triées (la plus pertinente d'abord)
//   openStreetView(lon, lat, opts)    -> fenêtre plein écran (photo, précédente / suivante, attribution, lien Google)
//   addStreetCoverage(map, visible)   -> tracés des séquences Panoramax sur la carte (forts zooms)
//   streetViewUrl(lon, lat, heading)  -> lien Google Street View

const API = "https://api.panoramax.xyz/api";

/** Pictogramme « vue de la rue » (même dessin à traits que ui-icons.js) pour les boutons de l'interface */
export const STREET_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5.2" r="2.3"/><path d="M9.3 15.2v-3.6a2.7 2.7 0 0 1 5.4 0v3.6M10.6 15.2v3.3M13.4 15.2v3.3"/><path d="M6.2 16.6c-2 .6-3.2 1.4-3.2 2.3 0 1.7 4 3 9 3s9-1.3 9-3c0-.9-1.2-1.7-3.2-2.3"/></svg>`;

/* ---------------- outils ---------------- */
const R = 6371008.8, rad = Math.PI / 180;
function distM(lon1, lat1, lon2, lat2) {
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
function bearingDeg(lon1, lat1, lon2, lat2) {
  const y = Math.sin((lon2 - lon1) * rad) * Math.cos(lat2 * rad);
  const x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) - Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos((lon2 - lon1) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
}
const norm180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

async function getJson(url, signal, ms = 9000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  const stop = () => ctl.abort();
  signal?.addEventListener("abort", stop);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.json();
  } finally { clearTimeout(t); signal?.removeEventListener("abort", stop); }
}

/** Lien Google Street View (ouvre l'appli Google Maps ou le site, sans clé) */
export function streetViewUrl(lon, lat, heading) {
  let u = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat.toFixed(6)},${lon.toFixed(6)}`;
  if (Number.isFinite(heading)) u += `&heading=${Math.round(((heading % 360) + 360) % 360)}`;
  return u;
}

/** Entité STAC Panoramax -> objet photo simple */
function toPhoto(f, lon, lat) {
  const p = f.properties || {};
  const [plon, plat] = f.geometry.coordinates;
  const link = (rel) => (f.links || []).find((l) => l.rel === rel);
  const fov = p["pers:interior_orientation"]?.field_of_view;
  const nb = (rel) => { const l = link(rel); return l && l.id ? { id: l.id, lon: l.geometry?.coordinates?.[0], lat: l.geometry?.coordinates?.[1] } : null; };
  return {
    id: f.id, collection: f.collection, lon: plon, lat: plat,
    dist: Number.isFinite(lon) ? distM(lon, lat, plon, plat) : null,
    heading: Number.isFinite(p["view:azimuth"]) ? p["view:azimuth"] : null,
    fov: fov ?? null, is360: fov >= 360,
    tilt: Number.isFinite(p["pers:pitch"]) ? p["pers:pitch"] : 0, // inclinaison de la caméra (horizon décalé)
    date: p.datetime || p.datetimetz || null,
    author: f.providers?.find((x) => (x.roles || []).includes("producer"))?.name || p["geovisio:producer"] || "",
    license: p.license || "", licenseUrl: link("license")?.href || null,
    sd: f.assets?.sd?.href || p["geovisio:image"], hd: f.assets?.hd?.href || null, thumb: f.assets?.thumb?.href || p["geovisio:thumbnail"],
    prev: nb("prev"), next: nb("next"),
  };
}

/**
 * Photos Panoramax autour d'un point, triées par pertinence (distance, puis fraîcheur : 1 an d'âge ~ 3 m).
 * opts : { radius = 50 (m), limit = 12, signal }. Lève une erreur si l'API est injoignable.
 */
export async function findStreetPhotos(lon, lat, { radius = 50, limit = 12, signal } = {}) {
  const dLat = radius / 111320, dLon = radius / (111320 * Math.cos(lat * rad));
  const bbox = [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map((v) => v.toFixed(6)).join(",");
  // 1) photos qui regardent le point (ou 360°) ; 2) toutes les photos du carré autour du point
  const urls = [
    `${API}/search?place_position=${lon.toFixed(6)},${lat.toFixed(6)}&place_distance=0-${Math.round(radius)}&limit=${limit}`,
    `${API}/search?bbox=${bbox}&limit=${Math.max(limit, 30)}`,
  ];
  const res = await Promise.allSettled(urls.map((u) => getJson(u, signal)));
  if (res.every((r) => r.status === "rejected")) throw res[0].reason;
  const byId = new Map();
  for (const r of res) if (r.status === "fulfilled")
    for (const f of r.value.features || []) if (f.geometry?.type === "Point" && !byId.has(f.id)) byId.set(f.id, toPhoto(f, lon, lat));
  const now = Date.now();
  const score = (ph) => ph.dist + (ph.date ? Math.max(0, (now - Date.parse(ph.date)) / 31557600000) * 3 : 10);
  return [...byId.values()].filter((ph) => ph.dist <= radius * 1.05 && ph.sd).sort((a, b) => score(a) - score(b));
}

async function fetchPhoto(collection, id, lon, lat, signal) {
  const f = await getJson(`${API}/collections/${collection}/items/${id}`, signal);
  return toPhoto(f, lon, lat);
}

/* ---------------- fenêtre plein écran ---------------- */
const CSS = `
.sv-root{position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;background:#0e141b;color:#eef3f8;
  font-family:Nunito,system-ui,-apple-system,sans-serif;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom);
  -webkit-user-select:none;user-select:none;animation:sv-in .18s ease-out}
@keyframes sv-in{from{opacity:0;transform:scale(.985)}to{opacity:1;transform:none}}
.sv-root [hidden]{display:none!important}
.sv-top{display:flex;align-items:center;gap:12px;padding:12px 14px 10px}
.sv-title{flex:1;min-width:0}
.sv-title b{display:block;font-size:19px;font-weight:800;letter-spacing:.01em}
.sv-title span{display:block;font-size:14px;color:#9fb0c3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sv-btn{flex:none;width:46px;height:46px;border-radius:50%;border:0;display:grid;place-items:center;cursor:pointer;
  background:#233040;color:#fff;box-shadow:0 2px 8px rgba(0,0,0,.35)}
.sv-btn:active{transform:scale(.94)}
.sv-btn[disabled]{opacity:.3;pointer-events:none}
.sv-btn svg{width:24px;height:24px}
.sv-stage{position:relative;flex:1;min-height:0;margin:0 10px;border-radius:22px;overflow:hidden;background:#1a2430;touch-action:none}
.sv-stage canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
.sv-stage .sv-prev,.sv-stage .sv-next{position:absolute;top:50%;margin-top:-23px;background:rgba(20,28,38,.72);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}
.sv-prev{left:10px}.sv-next{right:10px}
.sv-hint{position:absolute;left:50%;bottom:12px;transform:translateX(-50%);padding:6px 12px;border-radius:999px;
  background:rgba(20,28,38,.72);font-size:13px;font-weight:700;color:#dbe6f1;pointer-events:none;white-space:nowrap}
.sv-msg{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;
  padding:24px;text-align:center;font-size:17px;font-weight:700;color:#c9d6e3}
.sv-msg small{font-size:14px;font-weight:600;color:#8ea1b6}
.sv-spin{width:34px;height:34px;border-radius:50%;border:4px solid #2c3a4b;border-top-color:#1fb2f5;animation:sv-rot .8s linear infinite}
@keyframes sv-rot{to{transform:rotate(360deg)}}
.sv-foot{padding:10px 14px 12px;display:flex;flex-direction:column;gap:10px}
.sv-attr{font-size:12.5px;color:#8ea1b6;line-height:1.35}
.sv-attr a{color:#b9c8d8}
.sv-actions{display:flex;gap:10px}
.sv-pill{flex:1;display:flex;align-items:center;justify-content:center;gap:8px;min-height:50px;border-radius:999px;border:0;
  font:800 16px Nunito,system-ui,sans-serif;text-decoration:none;cursor:pointer;background:#233040;color:#fff}
.sv-pill.primary{background:#1fb2f5;color:#fff;box-shadow:0 3px 0 #1590c9}
.sv-pill svg{width:20px;height:20px}
.sv-pill:active{transform:translateY(1px)}
`;
const ICON = {
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
  next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>',
  ext: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
};
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmtDate = (d) => { try { return new Date(d).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" }); } catch { return ""; } };
const fmtDist = (m) => (m < 1.5 ? "sur place" : `à ${Math.round(m)} m`);

let current = null;
export function closeStreetView() { current?.close(); }

/**
 * Ouvre la vue de la rue au point (lon, lat).
 * opts : { title = "Vue de la rue", heading (cap souhaité pour le lien Google), radius = 50 }
 */
export function openStreetView(lon, lat, opts = {}) {
  closeStreetView();
  if (!document.getElementById("mapstreet-css")) {
    const st = document.createElement("style"); st.id = "mapstreet-css"; st.textContent = CSS; document.head.append(st);
  }
  const radius = opts.radius || 50;
  const ctl = new AbortController();
  const root = document.createElement("div");
  root.className = "sv-root";
  root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "true"); root.setAttribute("aria-label", "Vue de la rue");
  root.innerHTML = `
    <div class="sv-top"><div class="sv-title"><b>${esc(opts.title || "Vue de la rue")}</b><span class="sv-sub">Recherche des photos…</span></div>
      <button class="sv-btn sv-close" aria-label="Fermer">${ICON.close}</button></div>
    <div class="sv-stage"><canvas></canvas>
      <div class="sv-msg"><div class="sv-spin"></div></div>
      <button class="sv-btn sv-prev" aria-label="Photo précédente" hidden>${ICON.prev}</button>
      <button class="sv-btn sv-next" aria-label="Photo suivante" hidden>${ICON.next}</button>
      <div class="sv-hint" hidden>Glissez pour regarder autour</div></div>
    <div class="sv-foot"><div class="sv-attr"></div>
      <div class="sv-actions"><a class="sv-pill sv-google" target="_blank" rel="noopener">${ICON.ext}<span>Ouvrir dans Google Street View</span></a></div></div>`;
  document.body.append(root);
  const $ = (s) => root.querySelector(s);
  const stage = $(".sv-stage"), cv = $("canvas"), g = cv.getContext("2d"), msg = $(".sv-msg"), sub = $(".sv-sub");
  const bPrev = $(".sv-prev"), bNext = $(".sv-next"), hint = $(".sv-hint"), attr = $(".sv-attr"), gLink = $(".sv-google");

  const st = { photo: null, img: null, yaw: 0, pitch: 0, hfov: 80, list: [] };
  const setGoogle = () => {
    const h = Number.isFinite(opts.heading) ? opts.heading : st.photo ? (st.photo.is360 ? st.yaw : st.photo.heading) : undefined;
    gLink.href = streetViewUrl(lon, lat, h);
  };
  setGoogle();

  /* --- rendu --- */
  function draw() {
    const W = stage.clientWidth, H = stage.clientHeight, dpr = Math.min(3, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = "#1a2430"; g.fillRect(0, 0, W, H);
    const img = st.img; if (!img || !W || !H) return;
    const iw = img.naturalWidth, ih = img.naturalHeight;
    if (!st.photo.is360) { // photo classique : affichée entière
      const s = Math.min(W / iw, H / ih), dw = iw * s, dh = ih * s;
      g.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
      return;
    }
    // 360° équirectangulaire : on montre une fenêtre centrée sur le cap st.yaw
    const s = W / (iw * st.hfov / 360);                // px écran par px image
    const sw = W / s, sh = Math.min(ih, H / s);
    const cx = iw * (0.5 + norm180(st.yaw - (st.photo.heading || 0)) / 360);
    // caméra inclinée : l'horizon monte devant elle et descend derrière -> on le recentre
    const horizon = -st.photo.tilt * Math.cos((st.yaw - (st.photo.heading || 0)) * rad);
    const cy = Math.max(sh / 2, Math.min(ih - sh / 2, ih * (0.5 - (st.pitch + horizon) / 180)));
    let x0 = (((cx - sw / 2) % iw) + iw) % iw;
    const y0 = cy - sh / 2, dh = sh * s, dy = (H - dh) / 2;
    let dx = 0, left = sw;
    while (left > 0.01) { // raccord du bord droit au bord gauche de l'image
      const w = Math.min(left, iw - x0);
      g.drawImage(img, x0, y0, w, sh, dx, dy, w * s, dh);
      dx += w * s; left -= w; x0 = 0;
    }
  }
  const ro = new ResizeObserver(draw); ro.observe(stage);

  /* --- gestes (glisser = regarder autour, pincer / molette = zoom) --- */
  const pts = new Map(); let pinch0 = null;
  stage.addEventListener("pointerdown", (e) => { if (e.target.closest("button")) return; stage.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); pinch0 = null; });
  stage.addEventListener("pointermove", (e) => {
    if (!pts.has(e.pointerId) || !st.photo?.is360) return;
    const [px, py] = pts.get(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size >= 2) {
      const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch0) st.hfov = Math.max(35, Math.min(120, st.hfov * pinch0 / d));
      pinch0 = d;
    } else {
      const k = st.hfov / stage.clientWidth;
      st.yaw = (st.yaw - (e.clientX - px) * k + 360) % 360;
      st.pitch = Math.max(-60, Math.min(60, st.pitch + (e.clientY - py) * k));
      hint.hidden = true;
    }
    draw(); setGoogle();
  });
  const up = (e) => { pts.delete(e.pointerId); pinch0 = null; };
  stage.addEventListener("pointerup", up); stage.addEventListener("pointercancel", up);
  stage.addEventListener("wheel", (e) => { if (!st.photo?.is360) return; e.preventDefault(); st.hfov = Math.max(35, Math.min(120, st.hfov * (1 + e.deltaY / 500))); draw(); }, { passive: false });

  /* --- affichage d'une photo --- */
  let seq = 0;
  function showMessage(html) { msg.innerHTML = html; msg.hidden = false; }
  async function show(photo, keepYaw) {
    const my = ++seq;
    st.photo = photo;
    showMessage('<div class="sv-spin"></div>');
    bPrev.hidden = bNext.hidden = false;
    bPrev.disabled = !photo.prev; bNext.disabled = !photo.next;
    const d = distM(lon, lat, photo.lon, photo.lat);
    sub.textContent = [photo.date && "Photo du " + fmtDate(photo.date), fmtDist(d)].filter(Boolean).join(" · ");
    const lic = photo.license ? (photo.licenseUrl ? `<a href="${esc(photo.licenseUrl)}" target="_blank" rel="noopener">${esc(photo.license)}</a>` : esc(photo.license)) : "";
    attr.innerHTML = `Photo ${photo.author ? "© " + esc(photo.author) : ""}${lic ? " · " + lic : ""} · Panoramax (photothèque de rue libre)`;
    if (photo.is360) {
      if (!keepYaw) st.yaw = d > 2 ? bearingDeg(photo.lon, photo.lat, lon, lat) : photo.heading || 0;
      st.pitch = 0;
      st.hfov = Math.max(50, Math.min(100, 90 * stage.clientWidth / Math.max(1, stage.clientHeight)));
    }
    setGoogle();
    const load = (src) => new Promise((ok, ko) => { const im = new Image(); im.decoding = "async"; im.onload = () => ok(im); im.onerror = ko; im.src = src; });
    try {
      const im = await load(photo.sd);
      if (my !== seq) return;
      st.img = im; msg.hidden = true; hint.hidden = !photo.is360; draw();
      // 360° : on ne regarde qu'une partie de l'image -> version HD chargée ensuite si disponible
      if (photo.is360 && photo.hd && opts.hd !== false) load(photo.hd).then((hd) => { if (my === seq) { st.img = hd; draw(); } }).catch(() => {});
    } catch {
      if (my === seq) showMessage("Photo indisponible pour le moment.<small>Essayez la photo suivante ou Google Street View.</small>");
    }
  }
  async function step(dir) {
    const nb = st.photo?.[dir]; if (!nb) return;
    bPrev.disabled = bNext.disabled = true;
    try { await show(await fetchPhoto(st.photo.collection, nb.id, lon, lat, ctl.signal), true); }
    catch { if (!ctl.signal.aborted) { showMessage("Photo indisponible (réseau)."); bPrev.disabled = !st.photo?.prev; bNext.disabled = !st.photo?.next; } }
  }
  bPrev.onclick = () => step("prev");
  bNext.onclick = () => step("next");

  /* --- fermeture --- */
  const onKey = (e) => { if (e.key === "Escape") close(); else if (e.key === "ArrowLeft") step("prev"); else if (e.key === "ArrowRight") step("next"); };
  function close() {
    if (current !== api) return;
    current = null; ctl.abort(); ro.disconnect(); document.removeEventListener("keydown", onKey); root.remove();
    opts.onClose?.();
  }
  $(".sv-close").onclick = close;
  document.addEventListener("keydown", onKey);
  $(".sv-close").focus({ preventScroll: true });

  const noPhoto = (why, wider) => {
    sub.textContent = why;
    showMessage(`Pas de photo de rue libre à moins de ${radius}&nbsp;m.<small>Google Street View couvre souvent ce secteur.</small>` +
      (wider ? `<button class="sv-pill sv-wider" style="flex:none;padding:0 22px">Chercher jusqu'à 200 m</button>` : ""));
    gLink.classList.add("primary");
    msg.querySelector(".sv-wider")?.addEventListener("click", () => { close(); openStreetView(lon, lat, { ...opts, radius: 200 }); });
  };

  const api = { close, root };
  current = api;
  findStreetPhotos(lon, lat, { radius, signal: ctl.signal }).then((list) => {
    if (current !== api) return;
    st.list = list;
    if (!list.length) noPhoto("Aucune photo Panoramax ici", radius < 200);
    else show(list[0]);
  }).catch(() => {
    if (current !== api || ctl.signal.aborted) return;
    sub.textContent = "Photothèque Panoramax injoignable";
    showMessage("Impossible de charger les photos de rue (réseau).<small>Google Street View reste disponible ci-dessous.</small>");
    gLink.classList.add("primary");
  });
  return api;
}

/* ---------------- couverture Panoramax sur la carte ---------------- */
const COV_SRC = "panoramax", COV_LAYER = "street-coverage";
function ensureCoverage(map) {
  if (!map.getSource(COV_SRC))
    map.addSource(COV_SRC, { type: "vector", tiles: [`${API}/map/2/{z}/{x}/{y}.mvt`], minzoom: 0, maxzoom: 17, attribution: 'Photos de rue <a href="https://panoramax.fr" target="_blank">Panoramax</a>' });
  if (!map.getLayer(COV_LAYER)) {
    const night = document.documentElement.dataset.theme === "night";
    const before = map.getLayer("route-alt") ? "route-alt" : map.getStyle().layers.find((l) => l.type === "symbol")?.id;
    map.addLayer({ id: COV_LAYER, type: "line", source: COV_SRC, "source-layer": "sequences", minzoom: 14,
      layout: { "line-cap": "round", "line-join": "round", visibility: map.__streetCoverage ? "visible" : "none" },
      // « uncrowded » = séquence isolée (trait plus marqué) ; en ville dense, traits fins pour ne pas masquer les rues
      paint: { "line-color": night ? "#b58cff" : "#7c4ddb",
        "line-width": ["interpolate", ["linear"], ["zoom"], 14, 1, 17, ["case", ["has", "uncrowded"], 3, 1.5], 20, ["case", ["has", "uncrowded"], 5, 2.5]],
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 14, 0.45, 15.5, 0.7] } }, before);
  }
}
/** Affiche / masque les rues photographiées par Panoramax (z14+). Idempotent ; survit aux changements jour / nuit. */
export function addStreetCoverage(map, visible = true) {
  map.__streetCoverage = !!visible;
  if (!map.__streetCoverageHook) {
    map.__streetCoverageHook = true;
    map.on("style.load", () => { if (map.__streetCoverage) { try { ensureCoverage(map); } catch { /* style pas prêt */ } } });
  }
  if (visible) { try { ensureCoverage(map); } catch { /* ajoutée au prochain style.load */ } }
  if (map.getLayer(COV_LAYER)) map.setLayoutProperty(COV_LAYER, "visibility", visible ? "visible" : "none");
}
