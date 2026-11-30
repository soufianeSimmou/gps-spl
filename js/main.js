import { $, esc, toast, dist, bearing, pointAlong, fmtDist, fmtDur, fmtClock, clamp, smoothLine } from "./util.js";
import { vehicle, chipText, initVehiclePanel } from "./vehicle.js";
import { getRoutes, maneuverSvg } from "./route.js";
import { Navigator, voice } from "./nav.js";
import { initSearch, reverse } from "./search.js";
import { RestrictionLayer } from "./restrictions.js";
import { buildStyle } from "./mapstyle.js";
import { verifyAndFix } from "./verify.js";
import { TrafficLayer } from "./traffic.js";

/* ================= état ================= */
let mode = "browse";          // browse | preview | nav
let myPos = null;             // {lon, lat, acc, speed}
let lastMovePos = null, heading = null;
let dest = null;              // {name, sub, lon, lat}
let routes = [], sel = 0;
let nav = null, navRoute = null, follow = true;
let sim = null, rerouting = false, lastReroute = 0, arrivedAt = 0;
let startIsGuess = false;

/* ================= carte ================= */
const autoTheme = () => { const h = new Date().getHours(); return h >= 20 || h < 7 ? "night" : "day"; };
let theme = localStorage.getItem("gpsspl-theme") || autoTheme();
document.documentElement.dataset.theme = theme;

const map = new maplibregl.Map({
  container: "map", style: buildStyle(theme), center: [2.4, 46.6], zoom: 5.2,
  attributionControl: { compact: true }, dragRotate: true, pitchWithRotate: true, maxPitch: 65,
});
map.touchZoomRotate.enableRotation();

const restr = new RestrictionLayer(map, $("fabRestr"));
const traffic = new TrafficLayer(map, $("fabTraffic"), () => theme);
let routeData = { type: "FeatureCollection", features: [] };
let jamData = { type: "FeatureCollection", features: [] };

map.on("style.load", () => {
  const firstSymbol = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
  map.addSource("routes", { type: "geojson", data: routeData });
  map.addLayer({ id: "route-alt", type: "line", source: "routes", filter: ["==", ["get", "sel"], 0],
    layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#8b95a7", "line-width": 7, "line-opacity": 0.8 } }, firstSymbol);
  map.addLayer({ id: "route-casing", type: "line", source: "routes", filter: ["==", ["get", "sel"], 1],
    layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": theme === "night" ? "#e0f2fe" : "#0b5fae", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 7, 16, 16] } }, firstSymbol);
  map.addLayer({ id: "route-main", type: "line", source: "routes", filter: ["==", ["get", "sel"], 1],
    layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": theme === "night" ? "#38bdf8" : "#1f8ef1", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 4, 16, 11] } }, firstSymbol);
  // bouchons sur l'itinéraire (données TomTom)
  map.addSource("route-jams", { type: "geojson", data: jamData });
  map.addLayer({ id: "route-jam", type: "line", source: "route-jams",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["match", ["get", "level"], 1, "#ffcc00", 2, "#ff9500", 3, "#ff3b30", 4, "#b0001e", "#ff9500"],
      "line-width": ["interpolate", ["linear"], ["zoom"], 8, 4, 16, 11] } }, firstSymbol);
  traffic.addLayers("route-alt");
  restr.addLayers();
});
map.on("click", "route-alt", (e) => { if (mode === "preview") selectRoute(+e.features[0].properties.i); });

const smoothCache = new WeakMap();
const smoothOf = (r) => { if (!smoothCache.has(r)) smoothCache.set(r, smoothLine(r.coords)); return smoothCache.get(r); };

/** Point le plus proche sur le tracé arrondi (pour que la flèche reste sur la ligne dessinée en virage) */
function onSmooth(pt) {
  const line = navRoute ? smoothOf(navRoute) : null;
  if (!line) return pt;
  const k = Math.cos(pt[1] * Math.PI / 180);
  let best = pt, bd = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i], b = line[i + 1];
    if (Math.abs(a[1] - pt[1]) > 0.002 || Math.abs(a[0] - pt[0]) > 0.003) continue;
    const ax = (a[0] - pt[0]) * k, ay = a[1] - pt[1], dx = (b[0] - a[0]) * k, dy = b[1] - a[1], L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
    const d = (ax + t * dx) ** 2 + (ay + t * dy) ** 2;
    if (d < bd) { bd = d; best = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]; }
  }
  return best;
}

function drawRoutes(list, selected) {
  routeData = {
    type: "FeatureCollection",
    features: list.map((r, i) => ({ type: "Feature", properties: { i, sel: i === selected ? 1 : 0 }, geometry: { type: "LineString", coordinates: smoothOf(r) } }))
      .sort((a, b) => a.properties.sel - b.properties.sel),
  };
  map.getSource("routes")?.setData(routeData);
  const r = list[selected];
  jamData = { type: "FeatureCollection", features: (r && r.jams ? r.jams : []).filter((j) => j.to > j.from)
    .map((j) => ({ type: "Feature", properties: { level: j.level }, geometry: { type: "LineString", coordinates: smoothLine(r.coords.slice(j.from, j.to + 1)) } })) };
  map.getSource("route-jams")?.setData(jamData);
}

$("fabTheme").onclick = () => {
  theme = theme === "day" ? "night" : "day";
  localStorage.setItem("gpsspl-theme", theme);
  document.documentElement.dataset.theme = theme;
  map.setStyle(buildStyle(theme), { diff: false });
};

/* ---- marqueurs ---- */
const meEl = document.createElement("div");
meEl.className = "me";
meEl.innerHTML = `<svg viewBox="0 0 44 44"><path class="a" d="M22 5l13 32-13-7-13 7z"/></svg>`;
const meMarker = new maplibregl.Marker({ element: meEl, rotationAlignment: "map", pitchAlignment: "map" });
let meShown = false;
function placeMe(lonlat, rot) {
  meMarker.setLngLat(lonlat).setRotation(rot ?? 0);
  if (!meShown) { meMarker.addTo(map); meShown = true; }
}
const destMarker = new maplibregl.Marker({ color: "#ef4444" });

/* ================= interface ================= */
const sheet = $("sheet");
new ResizeObserver(() => document.documentElement.style.setProperty("--sheet-h", (sheet.classList.contains("empty") ? 0 : sheet.offsetHeight) + "px")).observe(sheet);

function setMode(m) {
  mode = m;
  document.body.className = "mode-" + m;
  $("preview").hidden = m !== "preview";
  $("navbar").hidden = m !== "nav";
  $("speed").hidden = m !== "nav";
  $("recenter").hidden = true;
  updateSheet();
}
function updateSheet() {
  const empty = $("preview").hidden && $("navbar").hidden && $("loading").hidden;
  sheet.classList.toggle("empty", empty);
  document.documentElement.style.setProperty("--sheet-h", (empty ? 0 : sheet.offsetHeight) + "px");
}
function loading(on, txt) {
  $("loading").hidden = !on;
  if (txt) $("loadingTxt").textContent = txt;
  if (on) $("preview").hidden = true;
  updateSheet();
}
document.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => (b.closest(".modal").hidden = true)));
document.querySelectorAll(".modal").forEach((m) => m.addEventListener("click", (e) => { if (e.target === m && m.id !== "disclaimer") m.hidden = true; }));

function refreshChip() {
  $("vehChip").innerHTML = chipText();
}
refreshChip();
const APP_VERSION = 10;
$("appVersion").textContent = "GPS SPL – version " + APP_VERSION;

/* ---- diagnostic (visible dans « Mon véhicule ») : aide à comprendre un souci sur le téléphone ---- */
const diag = { errors: [], trafficTiles: 0, trafficErrors: 0 };
window.addEventListener("error", (e) => diag.errors.push((e.message || "erreur") + (e.filename ? " @" + e.filename.split("/").pop() + ":" + e.lineno : "")));
window.addEventListener("unhandledrejection", (e) => diag.errors.push("promesse : " + (e.reason?.message || e.reason)));
map.on("sourcedata", (e) => { if (e.sourceId === "traffic-flow" && e.tile) diag.trafficTiles++; });
map.on("error", (e) => { if (e.sourceId === "traffic-flow" || /tomtom/.test(e.error?.url || e.error?.message || "")) diag.trafficErrors++; else diag.errors.push("carte : " + (e.error?.message || "?")); });
function renderDiag() {
  const standalone = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
  const rows = [
    ["Mode", standalone ? "app écran d'accueil" : "navigateur"],
    ["Trafic", (traffic.on ? "activé" : "désactivé") + ` · ${diag.trafficTiles} tuiles reçues · ${diag.trafficErrors} erreurs`],
    ["Couche trafic", map.getLayer("traffic-flow") ? "présente" : "absente"],
    ["Routes trafic visibles", map.getLayer("traffic-flow") ? map.queryRenderedFeatures({ layers: ["traffic-flow"] }).length : 0],
    ["Position", myPos ? `ok (±${Math.round(myPos.acc || 0)} m)` : "aucune"],
    ["Dernière erreur", diag.errors.at(-1) || "aucune"],
  ];
  $("diag").innerHTML = rows.map(([k, v]) => `<div><b>${esc(k)}</b><span>${esc(v)}</span></div>`).join("");
}
$("vehChip").addEventListener("click", () => setTimeout(renderDiag, 50));
initVehiclePanel((keyChanged) => {
  refreshChip(); restr.render();
  if (keyChanged) traffic.keyChanged();
  toast("Véhicule enregistré");
  if (mode === "preview" && dest) computeRoutes();
});

const search = initSearch(() => myPos || { lon: map.getCenter().lng, lat: map.getCenter().lat }, (place) => setDestination(place));

/* ================= GPS ================= */
/* La localisation est obligatoire : tant qu'elle n'est pas active, un écran bloque l'app. */
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
const toPos = (p) => ({ lon: p.coords.longitude, lat: p.coords.latitude, acc: p.coords.accuracy, speed: p.coords.speed, heading: p.coords.heading });
let gpsWatch = null;

function startGps() {
  if (gpsWatch != null || !navigator.geolocation) return;
  gpsWatch = navigator.geolocation.watchPosition(
    (p) => { $("locGate").hidden = true; if (!sim) handlePos(toPos(p)); },
    (err) => {
      if (err.code === 1) { navigator.geolocation.clearWatch(gpsWatch); gpsWatch = null; showLocGate(1); }
      else if (!myPos) toast("Recherche du signal GPS…", 3000);
    },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
}

function showLocGate(errCode) {
  const help = $("locHelp");
  if (!navigator.geolocation) { help.textContent = "Ce navigateur ne permet pas la localisation."; help.hidden = false; }
  else if (errCode === 1) {
    help.innerHTML = isIOS
      ? "La localisation est refusée. Sur iPhone : <b>Réglages → Confidentialité et sécurité → Service de localisation</b> → activé, puis <b>Safari</b> (ou GPS SPL) → « Lorsque l'app est active » et <b>Position exacte</b> activée. Reviens ensuite ici et appuie sur Réessayer."
      : "La localisation est refusée. Clique sur l'icône à gauche de l'adresse du site → <b>Position</b> → <b>Autoriser</b>, puis appuie sur Réessayer.";
    help.hidden = false;
  } else if (errCode) { help.textContent = "Position introuvable pour l'instant. Vérifie que la localisation du téléphone est activée, puis réessaie."; help.hidden = false; }
  else help.hidden = true;
  $("locBtn").textContent = errCode ? "Réessayer" : "Activer la localisation";
  $("locBtn").disabled = false;
  $("locGate").hidden = false;
}
$("locBtn").onclick = () => {
  if (!navigator.geolocation) return;
  $("locBtn").disabled = true; $("locBtn").textContent = "Recherche de ta position…";
  // appelé depuis un appui : c'est ce qui déclenche la demande d'autorisation sur iPhone
  navigator.geolocation.getCurrentPosition(
    (p) => { $("locGate").hidden = true; handlePos(toPos(p)); startGps(); },
    (err) => showLocGate(err.code || 2),
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
};

async function initLocation() {
  try {
    const st = await navigator.permissions?.query({ name: "geolocation" });
    if (st && st.state === "granted") { startGps(); return; }
    if (st) st.onchange = () => { if (st.state === "granted") { $("locGate").hidden = true; startGps(); } };
  } catch {}
  showLocGate(0);
}

let firstFix = true;
function handlePos(p) {
  // cap : GPS si on roule, sinon calculé depuis le dernier déplacement
  if (p.heading != null && !Number.isNaN(p.heading) && (p.speed || 0) > 1.5) heading = p.heading;
  else if (lastMovePos && dist([lastMovePos.lon, lastMovePos.lat], [p.lon, p.lat]) > 8) heading = bearing([lastMovePos.lon, lastMovePos.lat], [p.lon, p.lat]);
  if (!lastMovePos || dist([lastMovePos.lon, lastMovePos.lat], [p.lon, p.lat]) > 8) lastMovePos = p;
  myPos = p;

  if (mode === "nav" && nav) return navUpdate(p);
  placeMe([p.lon, p.lat], heading);
  if (firstFix) { firstFix = false; if (mode === "browse") map.jumpTo({ center: [p.lon, p.lat], zoom: 15 }); }
}

$("fabLocate").onclick = () => {
  if (mode === "nav") { follow = true; $("recenter").hidden = true; return; }
  if (!myPos) { showLocGate(0); return; }
  map.easeTo({ center: [myPos.lon, myPos.lat], zoom: Math.max(map.getZoom(), 15), bearing: 0, pitch: 0 });
};

/* ================= appui long : aller ici ================= */
let lp = null;
map.on("touchstart", (e) => {
  if (e.originalEvent.touches.length > 1) { clearTimeout(lp?.t); return; }
  clearTimeout(lp?.t);
  lp = { p: e.point, t: setTimeout(() => goHerePopup(e.lngLat), 600) };
});
map.on("touchmove", (e) => { if (lp && Math.hypot(e.point.x - lp.p.x, e.point.y - lp.p.y) > 12) clearTimeout(lp.t); });
["touchend", "touchcancel", "zoomstart", "rotatestart"].forEach((ev) => map.on(ev, () => clearTimeout(lp?.t)));
map.on("contextmenu", (e) => goHerePopup(e.lngLat));

async function goHerePopup(ll) {
  if (mode === "nav") return;
  const pop = new maplibregl.Popup({ closeButton: false, maxWidth: "240px" }).setLngLat(ll).setHTML(`<div class="muted">Recherche de l'adresse…</div>`).addTo(map);
  const r = await reverse(ll.lng, ll.lat);
  const place = { ...r, lon: ll.lng, lat: ll.lat };
  const div = document.createElement("div");
  div.innerHTML = `<b>${esc(place.name)}</b><div class="muted">${esc(place.sub)}</div><button class="popgo">Itinéraire PL vers ici</button>`;
  div.querySelector("button").onclick = () => { pop.remove(); search.setText(place.name); setDestination(place); };
  pop.setDOMContent(div);
}

/* ================= itinéraire ================= */
function setDestination(place) {
  dest = place;
  search.setText(place.name);
  destMarker.setLngLat([place.lon, place.lat]).addTo(map);
  computeRoutes();
}

let routeReq = 0, lastFrom = null;
async function computeRoutes() {
  const my = ++routeReq;
  let from = myPos;
  startIsGuess = !from;
  if (!from) { const c = map.getCenter(); from = { lon: c.lng, lat: c.lat }; }
  lastFrom = from; navExclusions = [];
  setMode("preview");
  loading(true, "Calcul de l'itinéraire poids lourd…");
  try {
    const rs = await getRoutes(from, dest, { heading: (myPos?.speed || 0) > 2 ? heading : null });
    if (my !== routeReq || mode !== "preview") return;
    routes = rs;
    sel = 0;
    drawRoutes(routes, sel);
    loading(false);
    renderPreview();
    fitRoute(routes[0]);
  } catch (e) {
    if (my !== routeReq || mode !== "preview") return;
    loading(false);
    renderPreview(e.message);
  }
}

/* ================= double vérification des panneaux ================= */
const checks = new WeakMap(); // itinéraire -> {status, avoided, remaining, exclusions}
let navExclusions = [];       // rues à éviter pour les recalculs en cours de navigation
function checkRoute(r) {
  if (!r || checks.has(r)) return;
  const from = lastFrom, to = dest;
  checks.set(r, { status: "pending" });
  const deadline = new Promise((_, rej) => setTimeout(() => rej(new Error("délai dépassé")), 60000));
  Promise.race([verifyAndFix(r, async (ex) => (await getRoutes(from, to, { alternates: 0, exclude: ex }))[0]), deadline])
    .then(async (res) => {
      if (dest !== to) return;
      const st = { status: res.avoided.length ? "fixed" : res.remaining.length ? "warn" : "ok", avoided: res.avoided, remaining: res.remaining, exclusions: res.exclusions };
      checks.set(r, st);
      if (res.exclusions.length) navExclusions = res.exclusions;
      if (mode === "nav" && navRoute === r && res.avoided.length && myPos) {
        // en route : on recalcule depuis la position actuelle en évitant les rues trouvées
        const nr = (await getRoutes(myPos, dest, { heading, alternates: 0, exclude: navExclusions }))[0];
        if (mode !== "nav" || navRoute !== r) return;
        checks.set(nr, { ...st, status: "fixed" });
        navRoute = nr; nav = new Navigator(nr); routes = [nr]; drawRoutes(routes, 0);
        voice.say("Itinéraire corrigé pour éviter une rue interdite à votre véhicule.");
        toast("Itinéraire corrigé : " + res.avoided.map((a) => `${a.name} (${a.reason})`).slice(0, 2).join(", "), 5000);
      } else if (res.route !== r) {
        checks.set(res.route, st);
        const i = routes.indexOf(r);
        if (i >= 0) { routes[i] = res.route; drawRoutes(routes, sel); }
      }
      if (mode === "preview") renderPreview();
    })
    .catch(() => { checks.set(r, { status: "error" }); if (mode === "preview") renderPreview(); });
}

function checkText(r) {
  const c = checks.get(r);
  const lst = (a) => a.slice(0, 3).map((x) => `${x.name} (${x.reason})`).join(", ") + (a.length > 3 ? `… (+${a.length - 3})` : "");
  if (!c || c.status === "pending") return { cls: "pending", html: `<div class="spin sm"></div>Vérification des panneaux PL sur le trajet…` };
  if (c.status === "error") return { cls: "warn", html: `<span>Vérification des panneaux indisponible (serveur saturé). Reste attentif à la signalisation.</span><button class="retry" data-retry>Réessayer</button>` };
  const parts = [];
  let cls = "ok";
  if (c.avoided.length) parts.push(`Trajet corrigé : évite ${esc(lst(c.avoided))}.`);
  const atEnd = c.remaining.filter((x) => x.atEnd), stuck = c.remaining.filter((x) => !x.atEnd);
  if (atEnd.length) { cls = "warn"; parts.push(`Départ ou arrivée dans une rue limitée : ${esc(lst(atEnd))}. Accès seulement si tu y livres.`); }
  if (stuck.length) { cls = "bad"; parts.push(`Passage impossible à éviter : ${esc(lst(stuck))}.`); }
  if (!parts.length) parts.push("Trajet vérifié : aucun panneau interdisant ton véhicule détecté.");
  return { cls, html: parts.join("<br>") };
}

function fitRoute(r) {
  const pad = { top: 140, bottom: sheet.offsetHeight + 30, left: 40, right: 70 };
  map.fitBounds([[r.bbox[0], r.bbox[1]], [r.bbox[2], r.bbox[3]]], { padding: pad, bearing: 0, pitch: 0, duration: 800, maxZoom: 16 });
}

function selectRoute(i) {
  sel = i; drawRoutes(routes, sel); renderPreview();
}

function renderPreview(error) {
  $("pvName").textContent = dest ? dest.name : "";
  $("preview").hidden = false;
  const warn = [];
  if (error) {
    $("pvRoutes").innerHTML = "";
    warn.push(error);
  } else {
    $("pvRoutes").innerHTML = routes.map((r, i) => `
      <div class="rcard ${i === sel ? "sel" : ""}" data-i="${i}">
        <div><div class="big">${fmtDur(r.time)}</div>
        <div class="sub">${fmtDist(r.length)} · arrivée ${fmtClock(Date.now() + r.time * 1000)}</div></div>
        <div class="tags">${r.trafficDelay > 90 ? `<span class="tag jam">+${Math.round(r.trafficDelay / 60)} min bouchons</span>` : ""}${r.hasToll ? '<span class="tag toll">Péage</span>' : ""}${r.hasHighway ? '<span class="tag mw">Autoroute</span>' : ""}${r.hasFerry ? '<span class="tag">Ferry</span>' : ""}</div>
      </div>`).join("");
    const r = routes[sel];
    const end = r.coords[r.coords.length - 1];
    const gap = dist(end, [dest.lon, dest.lat]);
    if (gap > 150) warn.push(`Destination non accessible en PL : l'itinéraire s'arrête à ${fmtDist(gap)} (accès interdit ou restreint).`);
    if (r.fallback) warn.push("TomTom indisponible : itinéraire OpenStreetMap, sans trafic.");
    if (r.destRestricted) warn.push("La destination est dans une rue interdite ou restreinte pour ton véhicule.");
    if (startIsGuess) warn.push("GPS pas encore disponible : départ = centre de la carte.");
  }
  const chk = $("pvCheck");
  if (error || !routes[sel]) chk.hidden = true;
  else {
    checkRoute(routes[sel]);
    const t = checkText(routes[sel]);
    chk.hidden = false; chk.className = "check " + t.cls; chk.innerHTML = t.html;
  }
  $("pvWarn").hidden = !warn.length;
  $("pvWarn").innerHTML = warn.map(esc).join("<br>");
  $("pvWarn").classList.toggle("err", !!error);
  $("btnGo").disabled = $("btnSim").disabled = $("btnSteps").disabled = !!error;
  updateSheet();
}
$("pvRoutes").addEventListener("click", (e) => { const c = e.target.closest("[data-i]"); if (c) selectRoute(+c.dataset.i); });
$("pvClose").onclick = clearRoute;
$("pvCheck").addEventListener("click", (e) => {
  if (!e.target.closest("[data-retry]") || !routes[sel]) return;
  checks.delete(routes[sel]); renderPreview();
});

function clearRoute() {
  routes = []; dest = null; drawRoutes([], 0); destMarker.remove(); search.setText("");
  setMode("browse");
}

/* ================= étapes ================= */
function showSteps() {
  const r = mode === "nav" ? navRoute : routes[sel];
  if (!r) return;
  const done = mode === "nav" && lastState ? lastState.k : 0;
  $("stepsList").innerHTML = r.maneuvers.map((m, i) => `
    <div class="step ${i < done ? "done" : ""}">
      <div class="si">${maneuverSvg(m.type)}</div>
      <div class="st">${esc(m.instruction)}</div>
      <div class="sd">${m.length ? fmtDist(m.length * 1000) : ""}</div>
    </div>`).join("");
  $("stepsPanel").hidden = false;
}
$("btnSteps").onclick = showSteps;
$("btnSteps2").onclick = showSteps;

/* ================= navigation ================= */
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && "wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen");
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch {}
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && mode === "nav") keepAwake(true); });

function startNav(simulate) {
  navRoute = routes[sel];
  nav = new Navigator(navRoute);
  routes = [navRoute]; sel = 0; drawRoutes(routes, 0);
  follow = true; arrivedAt = 0;
  setMode("nav");
  keepAwake(true);
  muteLabel();
  const first = navRoute.maneuvers[0];
  voice.say(first.verbal_pre_transition_instruction || first.instruction); // débloque aussi la voix sur iPhone
  if (simulate) startSim();
  else if (myPos) navUpdate(myPos);
  else toast("En attente du signal GPS…");
}
$("btnGo").onclick = () => startNav(false);
$("btnSim").onclick = () => startNav(true);

function stopNav() {
  routeReq++;
  stopSim();
  nav = null; navRoute = null; lastState = null;
  keepAwake(false);
  speechSynthesis?.cancel();
  document.body.classList.remove("offroute");
  clearRoute();
  map.easeTo({ pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, zoom: 15, duration: 600 });
  if (myPos) placeMe([myPos.lon, myPos.lat], heading);
}
$("btnStop").onclick = stopNav;
const SPK = `<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg>`;
const SPK_OFF = `<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9l5 6M22 9l-5 6"/></svg>`;
function muteLabel() { $("btnMute").innerHTML = voice.muted ? SPK_OFF : SPK; }
muteLabel();
$("btnMute").onclick = () => { voice.toggle(); muteLabel(); };

map.on("movestart", (e) => {
  if (mode === "nav" && e.originalEvent) { follow = false; $("recenter").hidden = false; }
});
$("recenter").onclick = () => { follow = true; $("recenter").hidden = true; if (lastState) navCamera(lastState.snapped, lastState.heading, myPos?.speed); };

let lastState = null;
function navUpdate(p) {
  const st = nav.update(p);
  lastState = st;
  const onRoute = st.offDist < 30;
  const pos = onRoute ? onSmooth(st.snapped) : [p.lon, p.lat];
  const hd = onRoute ? st.heading : heading ?? st.heading;
  placeMe(pos, hd);
  navCamera(pos, hd, p.speed);

  // bandeau
  const arrival = [4, 5, 6].includes(st.man.type);
  $("bIcon").innerHTML = maneuverSvg(st.man.type);
  $("bDist").textContent = fmtDist(st.dMan);
  $("bInstr").textContent = arrival ? (st.man.verbal_transition_alert_instruction || st.man.instruction) : st.man.instruction;
  const soon = st.next && !arrival && st.man.length * 1000 < 300;
  $("bThen").hidden = !soon;
  if (soon) $("bThen").innerHTML = `Puis ${maneuverSvg(st.next.type)}`;
  document.body.classList.toggle("offroute", st.offRoute);

  // bas
  $("nEta").textContent = fmtClock(Date.now() + st.remTime * 1000);
  $("nTime").textContent = fmtDur(st.remTime);
  $("nDist").textContent = fmtDist(st.remDist);
  $("speedVal").textContent = Math.round(Math.max(0, p.speed || 0) * 3.6);

  if (st.offRoute && !sim) reroute();
  if (st.arrived && !arrivedAt) {
    arrivedAt = Date.now();
    $("bDist").textContent = "Arrivé";
    toast("Vous êtes arrivé à destination", 4000);
    setTimeout(() => { if (mode === "nav" && arrivedAt) stopNav(); }, 8000);
  }
}

function navCamera(pos, hd, speed) {
  if (!follow) return;
  const v = speed || 0;
  const zoom = v > 22 ? 15.2 : v > 12 ? 16 : 17;
  map.easeTo({
    center: pos, bearing: hd ?? map.getBearing(), pitch: 55, zoom, duration: 950, easing: (t) => t,
    padding: { top: Math.round(innerHeight * 0.4), bottom: sheet.offsetHeight + 10, left: 0, right: 0 },
  });
}

async function reroute() {
  if (rerouting || Date.now() - lastReroute < 8000 || !dest) return;
  rerouting = true; lastReroute = Date.now();
  const forNav = nav;
  voice.say("Recalcul de l'itinéraire.");
  try {
    const rs = await getRoutes(myPos, dest, { heading, alternates: 0, exclude: navExclusions });
    if (mode !== "nav" || nav !== forNav) return;
    navRoute = rs[0]; nav = new Navigator(navRoute);
    routes = [navRoute]; drawRoutes(routes, 0);
    lastFrom = myPos; checkRoute(navRoute);
  } catch (e) {
    toast(e.message);
  } finally { rerouting = false; }
}

/* ---- simulation (pour tester sans rouler) ---- */
function startSim() {
  sim = { d: 0, mult: 4 };
  $("btnSimSpeed").hidden = false; $("btnSimSpeed").textContent = "×4";
  sim.t = setInterval(() => {
    const r = nav?.r; if (!r) return stopSim();
    const ms = r.maneuvers;
    let k = 0;
    while (k + 1 < ms.length && r.cum[ms[k + 1].idx] <= sim.d) k++;
    const m = ms[k];
    const speed = clamp(m.time ? (m.length * 1000) / m.time : 13, 3, 25);
    sim.d = Math.min(r.length, sim.d + speed * sim.mult);
    const a = pointAlong(r.coords, r.cum, sim.d);
    const b = pointAlong(r.coords, r.cum, sim.d + 15);
    handlePos({ lon: a.p[0], lat: a.p[1], acc: 5, speed, heading: bearing(a.p, b.p) });
    if (sim.d >= r.length) stopSim();
  }, 1000);
}
function stopSim() {
  if (sim) clearInterval(sim.t);
  sim = null;
  $("btnSimSpeed").hidden = true;
}
$("btnSimSpeed").onclick = () => {
  if (!sim) return;
  sim.mult = sim.mult === 1 ? 4 : sim.mult === 4 ? 10 : 1;
  $("btnSimSpeed").textContent = "×" + sim.mult;
};

/* ================= démarrage ================= */
setMode("browse");
if (localStorage.getItem("gpsspl-disclaimer") === "1") initLocation();
else {
  $("disclaimer").hidden = false;
  $("discOk").onclick = () => {
    localStorage.setItem("gpsspl-disclaimer", "1");
    $("disclaimer").hidden = true;
    initLocation();
  };
}
if ("serviceWorker" in navigator) {
  // nouvelle version publiée -> rechargement automatique (jamais pendant une navigation)
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloading || mode === "nav") return;
    reloading = true; location.reload();
  });
  navigator.serviceWorker.register("./sw.js").then((reg) => {
    reg.update();
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update(); });
  }).catch(() => {});
}

// accès console pour les tests
window.__gps = { map, restr, get state() { return { mode, myPos, routes, nav }; }, setDestination, handlePos };
