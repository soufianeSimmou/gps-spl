import { $, esc, toast, dist, bearing, pointAlong, fmtDist, fmtDur, fmtClock, clamp } from "./util.js";
import { vehicle, chipText, initVehiclePanel } from "./vehicle.js";
import { getRoutes, maneuverSvg } from "./route.js";
import { Navigator, voice } from "./nav.js";
import { initSearch, reverse } from "./search.js";
import { RestrictionLayer } from "./restrictions.js";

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
const STYLES = { day: "https://tiles.openfreemap.org/styles/liberty", night: "https://tiles.openfreemap.org/styles/dark" };
const autoTheme = () => { const h = new Date().getHours(); return h >= 20 || h < 7 ? "night" : "day"; };
let theme = localStorage.getItem("gpsspl-theme") || autoTheme();
document.documentElement.dataset.theme = theme;

const map = new maplibregl.Map({
  container: "map", style: STYLES[theme], center: [2.4, 46.6], zoom: 5.2,
  attributionControl: { compact: true }, dragRotate: true, pitchWithRotate: true, maxPitch: 65,
});
map.touchZoomRotate.enableRotation();

const restr = new RestrictionLayer(map, $("fabRestr"));
let routeData = { type: "FeatureCollection", features: [] };

map.on("style.load", () => {
  const firstSymbol = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
  map.addSource("routes", { type: "geojson", data: routeData });
  map.addLayer({ id: "route-alt", type: "line", source: "routes", filter: ["==", ["get", "sel"], 0],
    layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#8b95a7", "line-width": 7, "line-opacity": 0.8 } }, firstSymbol);
  map.addLayer({ id: "route-casing", type: "line", source: "routes", filter: ["==", ["get", "sel"], 1],
    layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#1442a6", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 7, 16, 16] } }, firstSymbol);
  map.addLayer({ id: "route-main", type: "line", source: "routes", filter: ["==", ["get", "sel"], 1],
    layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#3b82f6", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 4, 16, 11] } }, firstSymbol);
  restr.addLayers();
});
map.on("click", "route-alt", (e) => { if (mode === "preview") selectRoute(+e.features[0].properties.i); });

function drawRoutes(list, selected) {
  routeData = {
    type: "FeatureCollection",
    features: list.map((r, i) => ({ type: "Feature", properties: { i, sel: i === selected ? 1 : 0 }, geometry: { type: "LineString", coordinates: r.coords } }))
      .sort((a, b) => a.properties.sel - b.properties.sel),
  };
  map.getSource("routes")?.setData(routeData);
}

$("fabTheme").onclick = () => {
  theme = theme === "day" ? "night" : "day";
  localStorage.setItem("gpsspl-theme", theme);
  document.documentElement.dataset.theme = theme;
  map.setStyle(STYLES[theme], { diff: false });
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
initVehiclePanel(() => {
  refreshChip(); restr.render();
  toast("Véhicule enregistré");
  if (mode === "preview" && dest) computeRoutes();
});

const search = initSearch(() => myPos || { lon: map.getCenter().lng, lat: map.getCenter().lat }, (place) => setDestination(place));

/* ================= GPS ================= */
let gpsErrShown = false;
function startGps() {
  if (!navigator.geolocation) { toast("GPS non disponible sur cet appareil"); return; }
  navigator.geolocation.watchPosition(
    (p) => { if (!sim) handlePos({ lon: p.coords.longitude, lat: p.coords.latitude, acc: p.coords.accuracy, speed: p.coords.speed, heading: p.coords.heading }); },
    (err) => {
      if (gpsErrShown) return; gpsErrShown = true;
      toast(err.code === 1 ? "Autorise la localisation (Réglages > Safari > Position)" : "Signal GPS introuvable", 4500);
    },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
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
  if (firstFix) { firstFix = false; if (mode === "browse") map.jumpTo({ center: [p.lon, p.lat], zoom: 14 }); }
}

$("fabLocate").onclick = () => {
  if (mode === "nav") { follow = true; $("recenter").hidden = true; return; }
  if (!myPos) { toast("Position GPS pas encore trouvée"); startGps(); return; }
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

async function computeRoutes() {
  let from = myPos;
  startIsGuess = !from;
  if (!from) { const c = map.getCenter(); from = { lon: c.lng, lat: c.lat }; }
  setMode("preview");
  loading(true, "Calcul de l'itinéraire poids lourd…");
  try {
    routes = await getRoutes(from, dest, { heading: (myPos?.speed || 0) > 2 ? heading : null });
    sel = 0;
    drawRoutes(routes, sel);
    loading(false);
    renderPreview();
    fitRoute(routes[0]);
  } catch (e) {
    loading(false);
    renderPreview(e.message);
  }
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
        <div class="tags">${r.hasToll ? '<span class="tag toll">Péage</span>' : ""}${r.hasHighway ? '<span class="tag mw">Autoroute</span>' : ""}${r.hasFerry ? '<span class="tag">Ferry</span>' : ""}</div>
      </div>`).join("");
    const r = routes[sel];
    const end = r.coords[r.coords.length - 1];
    const gap = dist(end, [dest.lon, dest.lat]);
    if (gap > 150) warn.push(`Destination non accessible en PL : l'itinéraire s'arrête à ${fmtDist(gap)} (accès interdit ou restreint).`);
    if (startIsGuess) warn.push("GPS pas encore disponible : départ = centre de la carte.");
  }
  $("pvWarn").hidden = !warn.length;
  $("pvWarn").innerHTML = warn.map(esc).join("<br>");
  $("pvWarn").classList.toggle("err", !!error);
  $("btnGo").disabled = $("btnSim").disabled = $("btnSteps").disabled = !!error;
  updateSheet();
}
$("pvRoutes").addEventListener("click", (e) => { const c = e.target.closest("[data-i]"); if (c) selectRoute(+c.dataset.i); });
$("pvClose").onclick = clearRoute;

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
  const pos = onRoute ? st.snapped : [p.lon, p.lat];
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
  voice.say("Recalcul de l'itinéraire.");
  try {
    const rs = await getRoutes(myPos, dest, { heading, alternates: 0 });
    if (mode !== "nav") return;
    navRoute = rs[0]; nav = new Navigator(navRoute);
    routes = [navRoute]; drawRoutes(routes, 0);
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
if (localStorage.getItem("gpsspl-disclaimer") === "1") startGps();
else {
  $("disclaimer").hidden = false;
  $("discOk").onclick = () => {
    localStorage.setItem("gpsspl-disclaimer", "1");
    $("disclaimer").hidden = true;
    startGps();
  };
}
if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});

// accès console pour les tests
window.__gps = { map, restr, get state() { return { mode, myPos, routes, nav }; }, setDestination, handlePos };
