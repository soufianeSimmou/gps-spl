import { $, esc, toast, dist, bearing, pointAlong, fmtDist, fmtDur, fmtClock, clamp, smoothLine } from "./util.js";
import { vehicle, chipText, initVehiclePanel, vehicleSummary, routeSummary } from "./vehicle.js";
import { getRoutes, maneuverSvg, labelWaypoints } from "./route.js";
import { ttTraffic } from "./tomtom.js";
import { Navigator, voice } from "./nav.js";
import { initSearch, reverse } from "./search.js";
import { RestrictionLayer } from "./restrictions.js";
import { buildStyle, routeLayers, routeWidth } from "./mapstyle.js";
import { installMapIcons } from "./mapicons.js";
import { openStreetView, STREET_ICON } from "./mapstreet.js";
import { verifyAndFix } from "./verify.js";
import { TrafficLayer } from "./traffic.js";
import { I, paintIcons } from "./ui-icons.js";
import { favs, SPECIAL, openSaveDialog, initSaveDialog } from "./ui-favs.js";
import { prefs } from "./ui-prefs.js";
import { renderBanner, currentRoadHtml } from "./ui-nav.js";
import { routeCardsHtml, routeMiniText, loadingHtml, RouteBubbles } from "./ui-routes.js";
import { dismissable, collapsible } from "./ui-sheet.js";
import { initBreaks } from "./ui-breaks.js";

const APP_VERSION = 12;
paintIcons();

/* ================= état ================= */
let mode = "browse";          // browse | preview | nav | arrived
let myPos = null;             // {lon, lat, acc, speed}
let lastMovePos = null, heading = null;
let dest = null;              // {name, sub, lon, lat}
let routes = [], sel = 0;
let nav = null, navRoute = null, follow = true;
let sim = null, rerouting = false, lastReroute = 0;
let startIsGuess = false;
let vias = [];                // étapes intermédiaires (arrêt choisi pour la pause) : {name, sub, lon, lat, done}
const activeVias = () => vias.filter((v) => !v.done);

/* ================= carte ================= */
const autoTheme = () => { const h = new Date().getHours(); return h >= 20 || h < 7 ? "night" : "day"; };
const wantedTheme = () => (prefs.themeMode === "auto" ? autoTheme() : prefs.themeMode);
let theme = wantedTheme();
document.documentElement.dataset.theme = theme;

const map = new maplibregl.Map({
  container: "map", style: buildStyle(theme), center: [2.4, 46.6], zoom: 5.2,
  attributionControl: false, dragRotate: true, pitchWithRotate: true, maxPitch: 65,
});
installMapIcons(map); // cartouches, pictos, flèches dessinés à la demande (styleimagemissing)
map.touchZoomRotate.enableRotation();
// crédits de la carte : bouton « i » en bas à gauche (replié pour ne pas couvrir les boutons)
map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-left");
map.once("load", () => document.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show"));

const restr = new RestrictionLayer(map, $("fabRestr"));
const traffic = new TrafficLayer(map, $("fabTraffic"), () => theme);
// pauses obligatoires et fin de journée : zone d'arrêt, choix d'aires, compteur de conduite
const brk = initBreaks({
  map, voice,
  getSpeed: () => myPos?.speed || 0,
  getVias: activeVias,
  onFocus: focusPlace,
  onAddStop: addVia,
  onRemoveVia: removeVia,
});
let routeData = { type: "FeatureCollection", features: [] };
let jamData = { type: "FeatureCollection", features: [] };

map.on("style.load", () => {
  const firstSymbol = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
  map.addSource("routes", { type: "geojson", data: routeData });
  for (const l of routeLayers(theme)) map.addLayer(l, firstSymbol);
  // bouchons sur l'itinéraire (données TomTom)
  map.addSource("route-jams", { type: "geojson", data: jamData });
  map.addLayer({ id: "route-jam", type: "line", source: "route-jams",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["match", ["get", "level"], 1, "#ffcc00", 2, "#ff9500", 3, "#ff3b30", 4, "#b0001e", "#ff9500"],
      "line-width": routeWidth() } }, "route-arrows");
  traffic.addLayers("route-alt");
  restr.addLayers();
  brk.addLayers(); // zone d'arrêt sous le trait de l'itinéraire (à refaire après chaque changement jour / nuit)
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

/** Thème : auto (selon l'heure), jour ou nuit. Revérifié chaque minute en mode auto. */
function applyTheme() {
  const t = wantedTheme();
  if (t === theme) return;
  theme = t;
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "night" ? "#1d2630" : "#1fb2f5");
  map.setStyle(buildStyle(theme), { diff: false });
}
setInterval(applyTheme, 60000);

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
const destEl = document.createElement("div");
destEl.className = "destpin";
destEl.innerHTML = `<svg viewBox="0 0 40 52"><path d="M20 50s16-14.5 16-29A16 16 0 0 0 4 21c0 14.5 16 29 16 29z"/><circle cx="20" cy="20" r="6"/></svg>`;
const destMarker = new maplibregl.Marker({ element: destEl, anchor: "bottom" });
const bubbles = new RouteBubbles(map, (i) => selectRoute(i));

/* ================= interface : feuille du bas ================= */
const sheet = $("sheet");
const MODES = ["browse", "preview", "nav", "arrived"];
const sideLayout = matchMedia("(orientation: landscape) and (max-height: 560px)");
const isSide = () => sideLayout.matches;
function updateSheetH() {
  document.documentElement.style.setProperty("--sheet-h", (isSide() ? 0 : sheet.offsetHeight) + "px");
  // feuille haute (aperçu détaillé) : les boutons ronds n'ont plus la place
  document.body.classList.toggle("tall-sheet", !isSide() && sheet.offsetHeight > innerHeight - 330);
}
new ResizeObserver(updateSheetH).observe(sheet);
sideLayout.addEventListener?.("change", () => { updateSheetH(); if (mode === "nav" && lastState) navCamera(lastState.snapped, lastState.heading, myPos?.speed); });
new ResizeObserver(() => document.documentElement.style.setProperty("--banner-h", $("banner").offsetHeight + "px")).observe($("banner"));

// feuille repliable : aperçu (glisser vers le bas = plus de carte) et navigation (options masquées)
let keepView = false; // repli de la feuille demandé pour montrer un lieu : ne pas recadrer sur l'itinéraire
const navSheet = collapsible(sheet, [$("sheetGrab"), $("navSum"), $("pvHead")], {
  enabled: () => mode === "nav" || (mode === "preview" && routes.length > 0),
  onChange: (c) => {
    $("navMore").setAttribute("aria-label", c ? "Plus d'options" : "Masquer les options");
    if (mode === "preview") { updateSheetH(); if (!keepView) setTimeout(() => fitRoute(routes[sel], routes), 60); }
    keepView = false;
  },
});
$("navMore").onclick = () => navSheet.setCollapsed(!navSheet.collapsed);

function setMode(m) {
  mode = m;
  document.body.classList.remove(...MODES.map((x) => "mode-" + x));
  document.body.classList.add("mode-" + m);
  $("home").hidden = m !== "browse";
  $("preview").hidden = m !== "preview";
  $("navbar").hidden = m !== "nav";
  $("arrival").hidden = m !== "arrived";
  $("speed").hidden = m !== "nav";
  $("roadName").hidden = true;
  $("recenter").hidden = true;
  navSheet.setCollapsed(m === "nav");
  if (m !== "preview") bubbles.clear();
  updateSheetH();
}

/* ---- fenêtres (étapes, favori, avertissement…) ---- */
function closeModal(m) { m.hidden = true; }
document.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => closeModal(b.closest(".modal"))));
document.querySelectorAll(".modal").forEach((m) => {
  m.addEventListener("click", (e) => { if (e.target === m && !m.classList.contains("center")) closeModal(m); });
  const card = m.querySelector(".mcard");
  if (!m.classList.contains("center")) dismissable(card, [card.querySelector(".grab"), card.querySelector(".mhead")], () => closeModal(m));
});
initSaveDialog();

/* ---- pastille véhicule ---- */
function refreshChip() { $("vehChip").innerHTML = chipText(); }
refreshChip();
$("vehChip").onclick = () => openMenu("vehicle");
$("btnMenu").onclick = () => openMenu("main");
$("menuDrive").onclick = () => { closeMenu(); brk.ask("edit"); };

/* ---- accueil : « Où va-t-on ? » + favoris en un appui ---- */
const quick = [];
function renderQuickFavs() {
  quick.length = 0;
  let html = "";
  const unset = ["home", "depot"].filter((k) => !favs.special(k));
  for (const k of ["home", "depot"]) {
    const f = favs.special(k);
    if (!f) continue;
    quick.push({ place: favs.asPlace(k, f) });
    html += `<button class="qfav" data-q="${quick.length - 1}">${I[SPECIAL[k].ico]}<span>${SPECIAL[k].label}</span></button>`;
  }
  for (const f of favs.list().slice(0, 10)) {
    quick.push({ place: favs.asPlace("fav", f) });
    html += `<button class="qfav" data-q="${quick.length - 1}">${I.star}<span>${esc(f.label || f.name)}</span></button>`;
  }
  // raccourcis pas encore définis : en dernier, avec « Ajouter » tant qu'il n'y a rien d'autre
  for (const k of unset) {
    quick.push({ set: k });
    html += `<button class="qfav unset" data-q="${quick.length - 1}" aria-label="Ajouter l'adresse ${SPECIAL[k].label}">${I.plus}<span>${SPECIAL[k].label}</span></button>`;
  }
  $("quickFavs").innerHTML = html;
}
renderQuickFavs();
favs.onChange(() => { renderQuickFavs(); renderMenuMain(); if (!$("menu").hidden && curPage === "favs") renderFavPage(); paintStars(); });
$("quickFavs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-q]"); if (!b) return;
  const it = quick[+b.dataset.q];
  if (it.set) search.open({ pick: it.set });
  else setDestination(it.place);
});
$("whereTo").onclick = () => search.open();

/* ================= recherche ================= */
const search = initSearch(
  () => myPos || { lon: map.getCenter().lng, lat: map.getCenter().lat },
  async (place, purpose, raw) => {
    if (raw && raw._here) { // « Ma position actuelle » : on cherche l'adresse
      const r = await reverse(place.lon, place.lat);
      place = { ...r, lon: place.lon, lat: place.lat };
    }
    if (purpose === "home" || purpose === "depot") { favs.setSpecial(purpose, place); toast(`${SPECIAL[purpose].label} : ${place.name}`); }
    else if (purpose === "fav") openSaveDialog(place, { kind: "fav" });
    else { if (!$("menu").hidden) closeMenu(); setDestination(place); }
  },
  () => myPos);

/* ================= menu et réglages ================= */
const menu = $("menu");
let curPage = "main", menuDirty = false;
const PAGES = ["main", "vehicle", "route", "favs", "voice", "display", "about"];

function renderMenuMain() {
  $("sumVehicle").textContent = vehicleSummary();
  $("sumRoute").textContent = routeSummary();
  const n = favs.count();
  $("sumFavs").textContent = n ? `${n} lieu${n > 1 ? "x" : ""} enregistré${n > 1 ? "s" : ""}` : "Maison, dépôt, clients…";
  $("sumVoice").textContent = voice.muted ? "Coupée" : `Activée · volume ${Math.round((prefs.get("volume") ?? 1) * 100)} %`;
  $("voiceIco").innerHTML = voice.muted ? I.voiceOff : I.voice;
  const tm = prefs.themeMode;
  $("sumDisplay").textContent = [tm === "auto" ? "Thème auto" : tm === "night" ? "Nuit" : "Jour", prefs.get("view") === "2d" ? "2D" : "3D",
    traffic.on ? "trafic" : "", restr.on ? "restrictions" : ""].filter(Boolean).join(" · ");
  $("sumAbout").textContent = `Version ${APP_VERSION} · diagnostic`;
  $("sumDrive").textContent = brk.summary(brk.clock);
}
function openMenu(page = "main") {
  renderMenuMain();
  showPage(page);
  menu.hidden = false;
}
function closeMenu() {
  document.activeElement?.blur?.();
  menu.hidden = true;
  if (menuDirty) { menuDirty = false; if (mode === "preview" && dest) computeRoutes(); }
}
function showPage(name) {
  curPage = name;
  menu.querySelectorAll(".mpage").forEach((p) => (p.hidden = p.dataset.page !== name));
  menu.querySelector(`.mpage[data-page="${name}"] .pbody`)?.scrollTo(0, 0);
  if (name === "main") renderMenuMain();
  if (name === "vehicle") vp.fillVehicle();
  if (name === "route") vp.fillRoute();
  if (name === "favs") renderFavPage();
  if (name === "voice") fillVoice();
  if (name === "display") fillDisplay();
  if (name === "about") renderDiag();
}
menu.addEventListener("click", (e) => {
  if (e.target === menu) return closeMenu();
  const go = e.target.closest("[data-go]");
  if (go) return showPage(go.dataset.go);
  if (e.target.closest("[data-back]")) return curPage === "main" ? closeMenu() : showPage("main");
});
// glisser de droite à gauche sur le menu : le refermer (comme un tiroir)
(() => {
  let sx = null, sy = 0;
  menu.addEventListener("touchstart", (e) => { if (e.touches.length === 1 && !e.target.closest("input,select,.range")) { sx = e.touches[0].clientX; sy = e.touches[0].clientY; } }, { passive: true });
  menu.addEventListener("touchend", (e) => {
    if (sx == null) return;
    const t = e.changedTouches[0], dx = t.clientX - sx, dy = Math.abs(t.clientY - sy);
    sx = null;
    if (dx < -90 && dy < 60) closeMenu();
    else if (dx > 90 && dy < 60 && curPage !== "main") showPage("main");
  }, { passive: true });
})();
for (const p of PAGES) if (!menu.querySelector(`.mpage[data-page="${p}"]`)) console.warn("page de menu manquante", p);

/* Mon véhicule + Itinéraire */
const vp = initVehiclePanel(({ what, keyChanged }) => {
  refreshChip(); renderMenuMain();
  if (what === "vehicle") { restr.render(); toast("Véhicule enregistré"); showPage("main"); }
  if (keyChanged) traffic.keyChanged();
  if (dest && mode === "preview") menuDirty = true;
});

/* Favoris */
const favRows = [];
function renderFavPage() {
  favRows.length = 0;
  const line = (ico, title, sub, acts, cls = "") => {
    favRows.push(acts);
    const i = favRows.length - 1;
    return `<div class="frow ${cls}" data-f="${i}">
      <button class="fmain" data-fa="go"><span class="mico">${I[ico]}</span><span class="mtxt"><b>${esc(title)}</b><small>${esc(sub)}</small></span></button>
      ${acts.edit ? `<button class="iconbtn" data-fa="edit" aria-label="Modifier">${I.edit}</button>` : ""}
      ${acts.del ? `<button class="iconbtn" data-fa="del" aria-label="Supprimer">${I.trash}</button>` : ""}
    </div>`;
  };
  let html = `<div class="glabel">Raccourcis</div>`;
  for (const k of ["home", "depot"]) {
    const f = favs.special(k);
    html += f
      ? line(SPECIAL[k].ico, SPECIAL[k].label, [f.name, f.sub].filter(Boolean).join(", "), { go: () => goFav(favs.asPlace(k, f)), edit: () => search.open({ pick: k }), del: () => { favs.clearSpecial(k); toast(`${SPECIAL[k].label} supprimé${k === "home" ? "e" : ""}`); } })
      : line(SPECIAL[k].ico, SPECIAL[k].label, "Touche pour ajouter l'adresse", { go: () => search.open({ pick: k }) }, "unset");
  }
  const list = favs.list();
  html += `<div class="glabel">Mes lieux</div>`;
  if (!list.length) html += `<div class="hint pad">Aucun lieu pour l'instant. Touche l'étoile à côté d'un résultat de recherche, ou ajoute un lieu ci-dessous.</div>`;
  for (const f of list)
    html += line("star", f.label || f.name, [f.name !== f.label ? f.name : "", f.sub].filter(Boolean).join(", "), {
      go: () => goFav(favs.asPlace("fav", f)), edit: () => openSaveDialog(f, { renameId: f.id }), del: () => { favs.remove(f.id); toast("Favori supprimé"); } });
  $("favList").innerHTML = html;
}
function goFav(place) { closeMenu(); setDestination(place); }
$("favList").addEventListener("click", (e) => {
  const b = e.target.closest("[data-fa]"); if (!b) return;
  const acts = favRows[+b.closest("[data-f]").dataset.f];
  if (b.dataset.fa === "del" && !b.classList.contains("confirm")) {
    // premier appui : le bouton passe au rouge, il faut appuyer une 2e fois
    b.classList.add("confirm"); b.setAttribute("aria-label", "Confirmer la suppression");
    setTimeout(() => b.classList.remove("confirm"), 3000);
    return;
  }
  acts[b.dataset.fa]?.();
});
$("favAdd").onclick = () => search.open({ pick: "fav" });

/* Voix */
function fillVoice() {
  $("vVoice").checked = !voice.muted;
  $("vVolume").value = Math.round((prefs.get("volume") ?? 1) * 100);
  $("vVolume").disabled = voice.muted;
}
$("vVoice").onchange = () => { if ($("vVoice").checked === voice.muted) voice.toggle(); muteLabel(); fillVoice(); };
$("vVolume").oninput = () => prefs.set("volume", +$("vVolume").value / 100);
$("vTest").onclick = () => {
  if (voice.muted) return toast("Le guidage vocal est coupé");
  voice.say("Dans 300 mètres, au rond-point, prenez la deuxième sortie.");
};

/* Affichage */
const paintSeg = (id, v) => $(id).querySelectorAll("[data-v]").forEach((b) => { const on = b.dataset.v === v; b.classList.toggle("on", on); b.setAttribute("aria-checked", on); });
function fillDisplay() {
  paintSeg("dTheme", prefs.themeMode);
  paintSeg("dView", prefs.get("view") || "3d");
  $("dTraffic").checked = traffic.on;
  $("dRestr").checked = restr.on;
}
$("dTheme").onclick = (e) => { const b = e.target.closest("[data-v]"); if (!b) return; prefs.themeMode = b.dataset.v; applyTheme(); fillDisplay(); };
$("dView").onclick = (e) => {
  const b = e.target.closest("[data-v]"); if (!b) return;
  prefs.set("view", b.dataset.v); fillDisplay();
  if (mode === "nav" && lastState) navCamera(lastState.snapped, lastState.heading, myPos?.speed);
};
$("dTraffic").onchange = () => { if ($("dTraffic").checked !== traffic.on) traffic.toggle(); fillDisplay(); };
$("dRestr").onchange = () => { if ($("dRestr").checked !== restr.on) restr.toggle(); fillDisplay(); };

/* À propos + diagnostic : aide à comprendre un souci sur le téléphone */
$("appVersion").textContent = "Version " + APP_VERSION;
const diag = { errors: [], trafficTiles: 0, trafficErrors: 0 };
window.addEventListener("error", (e) => diag.errors.push((e.message || "erreur") + (e.filename ? " @" + e.filename.split("/").pop() + ":" + e.lineno : "")));
window.addEventListener("unhandledrejection", (e) => diag.errors.push("promesse : " + (e.reason?.message || e.reason)));
map.on("sourcedata", (e) => { if (e.sourceId === "traffic-flow" && e.tile) diag.trafficTiles++; });
map.on("error", (e) => { if (e.sourceId === "traffic-flow" || /tomtom/.test(e.error?.url || e.error?.message || "")) diag.trafficErrors++; else diag.errors.push("carte : " + (e.error?.message || "?")); });
function diagRows() {
  const standalone = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
  return [
    ["Version", String(APP_VERSION)],
    ["Mode", standalone ? "app écran d'accueil" : "navigateur"],
    ["Calcul", vehicle.engine === "osm" ? "OpenStreetMap" : "TomTom"],
    ["Trafic", (traffic.on ? "activé" : "désactivé") + (traffic.suspended ? ` · suspendu (${ttTraffic.reason})` : "") + ` · ${diag.trafficTiles} tuiles reçues · ${diag.trafficErrors} erreurs · ${traffic.calls} requêtes incidents`],
    ["Couche trafic", map.getLayer("traffic-flow") ? "présente" : "absente"],
    ["Routes trafic visibles", String(map.getLayer("traffic-flow") ? map.queryRenderedFeatures({ layers: ["traffic-flow"] }).length : 0)],
    ["Position", myPos ? `ok (±${Math.round(myPos.acc || 0)} m)` : "aucune"],
    ["Pauses", brk.diag()],
    ["Dernière erreur", diag.errors.at(-1) || "aucune"],
  ];
}
function renderDiag() {
  $("diag").innerHTML = diagRows().map(([k, v]) => `<div><b>${esc(k)}</b><span>${esc(v)}</span></div>`).join("");
}
$("diagCopy").onclick = async () => {
  const txt = diagRows().map(([k, v]) => `${k} : ${v}`).join("\n") + (diag.errors.length > 1 ? "\nErreurs :\n" + diag.errors.slice(-5).join("\n") : "");
  try { await navigator.clipboard.writeText(txt); toast("Diagnostic copié"); } catch { toast("Copie impossible sur ce téléphone"); }
};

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
  if (!sim) brk.tick(p); // temps de conduite : décompté quand le camion roule (pas en simulation)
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
  if (mode === "nav") { recenter(); return; }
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
  const pop = new maplibregl.Popup({ closeButton: false, maxWidth: "300px" }).setLngLat(ll).setHTML(`<div class="muted">Recherche de l'adresse…</div>`).addTo(map);
  const r = await reverse(ll.lng, ll.lat);
  const place = { ...r, lon: ll.lng, lat: ll.lat };
  const div = document.createElement("div");
  div.className = "gohere";
  div.innerHTML = `<b>${esc(place.name)}</b><div class="muted">${esc(place.sub)}</div>
    <div class="popacts"><button class="popgo">Itinéraire PL vers ici</button><button class="popstreet" aria-label="Vue de la rue">${STREET_ICON}</button><button class="popstar" aria-label="Enregistrer ce lieu">${I.star}</button></div>`;
  div.querySelector(".popgo").onclick = () => { pop.remove(); setDestination(place); };
  div.querySelector(".popstreet").onclick = () => { pop.remove(); openStreetView(place.lon, place.lat, { title: place.name }); };
  div.querySelector(".popstar").onclick = () => { pop.remove(); openSaveDialog(place); };
  pop.setDOMContent(div);
}

/* ================= itinéraire ================= */
function setDestination(place) {
  if (mode === "nav" || mode === "arrived") stopNav(true);
  dest = place;
  vias = [];
  destMarker.setLngLat([place.lon, place.lat]).addTo(map);
  computeRoutes();
}

/* ---- étape (arrêt pour la pause) ---- */
function addVia(place) {
  vias = [{ ...place, done: false }]; // une seule étape de pause à la fois
  toast(`Étape ajoutée : ${place.name}`);
  if (mode === "nav" && dest) reroute(true);
  else if (mode === "preview" && dest) computeRoutes();
}
function removeVia() {
  vias = [];
  toast("Étape retirée");
  if (mode === "nav" && dest) reroute(true);
  else if (mode === "preview" && dest) computeRoutes();
}
/** centre la carte sur un lieu (choix d'arrêt) ; en navigation, la carte ne suit plus le camion jusqu'à « Recentrer » */
function focusPlace(lon, lat) {
  if (mode === "nav") {
    follow = false; $("recenter").hidden = false;
    map.easeTo({ center: [lon, lat], zoom: 14.5, duration: 800 });
  } else {
    // aperçu : on replie la feuille pour laisser la place à la carte et à la fiche du lieu
    if (mode === "preview" && !navSheet.collapsed) { keepView = true; navSheet.setCollapsed(true); }
    map.easeTo({ center: [lon, lat], zoom: 14.5, bearing: 0, pitch: 0, padding: mapPad(), duration: 800 });
  }
}
/** calcule les itinéraires en passant par les étapes, et les nomme pour le guidage */
async function routesVia(from, to, opts, via = activeVias()) {
  const rs = await getRoutes(from, to, { ...opts, via });
  for (const r of rs) { labelWaypoints(r, via); r.vias = via; }
  return rs;
}

let routeReq = 0, lastFrom = null;
async function computeRoutes() {
  const my = ++routeReq;
  let from = myPos;
  startIsGuess = !from;
  if (!from) { const c = map.getCenter(); from = { lon: c.lng, lat: c.lat }; }
  lastFrom = from; navExclusions = [];
  routes = []; drawRoutes([], 0); bubbles.clear();
  setMode("preview");
  renderLoading();
  try {
    const rs = await routesVia(from, dest, { heading: (myPos?.speed || 0) > 2 ? heading : null });
    if (my !== routeReq || mode !== "preview") return;
    routes = rs;
    sel = 0;
    drawRoutes(routes, sel);
    renderPreview();
    fitRoute(routes[0], routes);
  } catch (e) {
    if (my !== routeReq || mode !== "preview") return;
    renderPreview(e.message);
  }
}

/* ================= double vérification des panneaux ================= */
const checks = new WeakMap(); // itinéraire -> {status, avoided, remaining, exclusions}
let navExclusions = [];       // rues à éviter pour les recalculs en cours de navigation
function checkRoute(r) {
  if (!r || checks.has(r)) return;
  const from = lastFrom, to = dest, via = r.vias || activeVias();
  checks.set(r, { status: "pending" });
  const deadline = new Promise((_, rej) => setTimeout(() => rej(new Error("délai dépassé")), 60000));
  Promise.race([verifyAndFix(r, async (ex) => (await routesVia(from, to, { alternates: 0, exclude: ex }, via))[0]), deadline])
    .then(async (res) => {
      if (dest !== to) return;
      const st = { status: res.avoided.length ? "fixed" : res.remaining.length ? "warn" : "ok", avoided: res.avoided, remaining: res.remaining, exclusions: res.exclusions, allowed: res.allowed || [] };
      checks.set(r, st);
      if (res.exclusions.length) navExclusions = res.exclusions;
      if (mode === "nav" && navRoute === r && res.avoided.length && myPos) {
        // en route : on recalcule depuis la position actuelle en évitant les rues trouvées
        const nr = (await routesVia(myPos, dest, { heading, alternates: 0, exclude: navExclusions }))[0];
        if (mode !== "nav" || navRoute !== r) return;
        if (nr.exclusionsIgnored) { // aucun moteur ne sait l'éviter depuis ici : on garde le trajet et on prévient
          toast("Attention : " + res.avoided.map((a) => `${a.name} (${a.reason})`).slice(0, 2).join(", ") + " – impossible à éviter d'ici", 6000);
          return;
        }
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

/** Résultat de la vérification, du plus grave au plus rassurant */
function checkHtml(r) {
  const c = checks.get(r);
  const lst = (a) => `<ul>${a.slice(0, 4).map((x) => `<li><b>${esc(x.name || "Rue sans nom")}</b> <span>${esc(x.reason || "")}</span></li>`).join("")}${a.length > 4 ? `<li>et ${a.length - 4} autre${a.length > 5 ? "s" : ""}</li>` : ""}</ul>`;
  const head = (ico, title, sub) => `<div class="chead"><span class="cico">${ico}</span><span class="ctxt"><b>${title}</b>${sub ? `<small>${sub}</small>` : ""}</span></div>`;
  if (!c || c.status === "pending") return { cls: "pending", html: head(`<span class="spin sm"></span>`, "Vérification des panneaux PL…", "Contrôle des interdictions sur tout le trajet") };
  if (c.status === "error") return { cls: "warn", html: head(I.warn, "Vérification indisponible", "Serveur saturé. Reste attentif à la signalisation.") + `<button class="retry" data-retry>${I.refresh}Réessayer</button>` };
  const atEnd = c.remaining.filter((x) => x.atEnd), stuck = c.remaining.filter((x) => !x.atEnd);
  let html;
  if (stuck.length) html = head(I.noentry, "Passage interdit sur le trajet", "Impossible à éviter automatiquement. Vérifie avant de partir.") + lst(stuck);
  else if (atEnd.length) html = head(I.warn, "Accès limité au départ ou à l'arrivée", "Autorisé seulement si tu y livres.") + lst(atEnd);
  else if (c.avoided.length) html = head(I.check, "Trajet corrigé et vérifié", `${c.avoided.length} rue${c.avoided.length > 1 ? "s" : ""} interdite${c.avoided.length > 1 ? "s" : ""} évitée${c.avoided.length > 1 ? "s" : ""}`);
  else html = head(I.check, "Trajet vérifié", "Aucun panneau interdisant ton véhicule détecté");
  // informations secondaires repliées
  const more = [];
  if ((stuck.length || atEnd.length) && c.avoided.length) more.push(`<div class="csub">Déjà évité :</div>` + lst(c.avoided));
  if (stuck.length && atEnd.length) more.push(`<div class="csub">Accès limité (livraison) :</div>` + lst(atEnd));
  if (!stuck.length && !atEnd.length && c.avoided.length) more.push(lst(c.avoided));
  if (c.allowed?.length) more.push(`<div class="csub">« Sauf desserte » au départ / à l'arrivée (autorisé si tu y livres) :</div>` + lst(c.allowed));
  if (more.length) html += `<details><summary>${stuck.length || atEnd.length || !c.avoided.length ? "Autres informations" : "Voir les rues évitées"}</summary>${more.join("")}</details>`;
  return { cls: stuck.length ? "bad" : atEnd.length ? "warn" : "ok", html };
}

function mapPad() {
  const r = sheet.getBoundingClientRect();
  if (isSide()) return { top: 40, bottom: 40, left: Math.round(r.right) + 30, right: 80 };
  const top = Math.round($("top").getBoundingClientRect().bottom) + 30;
  return { top, bottom: Math.round(innerHeight - r.top) + 30, left: 40, right: 80 };
}
const NOPAD = { top: 0, bottom: 0, left: 0, right: 0 };
/** Cadre un itinéraire, ou tous ceux de l'aperçu (pour voir chaque alternative et sa bulle) */
function fitRoute(r, all) {
  if (!r) return;
  const list = all && all.length ? all : [r];
  const bb = list.reduce((a, x) => [Math.min(a[0], x.bbox[0]), Math.min(a[1], x.bbox[1]), Math.max(a[2], x.bbox[2]), Math.max(a[3], x.bbox[3])], [180, 90, -180, -90]);
  if (Object.values(map.getPadding()).some((v) => v)) map.jumpTo({ padding: NOPAD });
  map.fitBounds([[bb[0], bb[1]], [bb[2], bb[3]]], { padding: mapPad(), bearing: 0, pitch: 0, duration: 800, maxZoom: 16 });
}

function selectRoute(i) {
  if (!routes[i]) return;
  sel = i; drawRoutes(routes, sel); renderPreview();
}

function paintStars() {
  const m = dest && favs.match(dest);
  $("pvStar").innerHTML = m ? I.starOn : I.star;
  $("pvStar").classList.toggle("on", !!m);
  $("pvStar").setAttribute("aria-label", m ? "Lieu enregistré" : "Enregistrer ce lieu");
}
function renderHead() {
  $("pvName").textContent = dest ? dest.name : "";
  $("pvSub").textContent = dest ? dest.sub || "" : "";
  $("pvMini").textContent = routes[sel] ? routeMiniText(routes[sel]) : "";
  paintStars();
}
function renderLoading() {
  renderHead();
  $("pvRoutes").innerHTML = loadingHtml("Calcul de l'itinéraire poids lourd…");
  $("pvCheck").hidden = true;
  $("pvWarn").hidden = true;
  $("btnGo").disabled = $("btnSim").disabled = $("btnSteps").disabled = true;
  brk.setRoute(null);
  updateSheetH();
}
function renderPreview(error) {
  renderHead();
  const warn = [];
  if (error) {
    $("pvRoutes").innerHTML = "";
    warn.push(esc(error));
  } else {
    $("pvRoutes").innerHTML = routeCardsHtml(routes, sel);
    $("pvRoutes").classList.toggle("single", routes.length === 1);
    const r = routes[sel];
    const end = r.coords[r.coords.length - 1];
    const gap = dist(end, [dest.lon, dest.lat]);
    if (gap > 150) warn.push(`Destination non accessible en PL : l'itinéraire s'arrête à ${esc(fmtDist(gap))} (accès interdit ou restreint).`);
    if (r.fallback) warn.push(/rue interdite/.test(r.fallbackWhy || "") ? "Itinéraire OpenStreetMap (sans trafic) : le trajet TomTom passait par une rue interdite à ton véhicule." : "TomTom indisponible : itinéraire OpenStreetMap, sans trafic.");
    if (r.destRestricted) warn.push("La destination est dans une rue interdite ou restreinte pour ton véhicule.");
    if (startIsGuess) warn.push("GPS pas encore disponible : départ = centre de la carte.");
    bubbles.show(routes, sel);
  }
  const chk = $("pvCheck");
  if (error || !routes[sel]) chk.hidden = true;
  else {
    checkRoute(routes[sel]);
    const t = checkHtml(routes[sel]);
    const open = chk.querySelector("details")?.open;
    chk.hidden = false; chk.className = "check " + t.cls; chk.innerHTML = t.html;
    if (open && chk.querySelector("details")) chk.querySelector("details").open = true;
  }
  $("pvWarn").hidden = !warn.length;
  $("pvWarn").innerHTML = warn.join("<br>") + (error ? `<button class="retry" data-reroute>${I.refresh}Réessayer</button>` : "");
  $("pvWarn").classList.toggle("err", !!error);
  $("btnGo").disabled = $("btnSim").disabled = $("btnSteps").disabled = !!error;
  brk.setRoute(error ? null : routes[sel]); // zone de pause et choix d'arrêt de l'itinéraire choisi
  updateSheetH();
}
$("pvRoutes").addEventListener("click", (e) => { const c = e.target.closest("[data-i]"); if (c) selectRoute(+c.dataset.i); });
$("pvClose").onclick = () => clearRoute();
$("pvStar").onclick = () => dest && openSaveDialog(dest);

/* ---- vue de la rue (photos Panoramax, sinon lien Google Street View) ---- */
/** cap d'arrivée sur la destination (dernier tronçon de l'itinéraire) : oriente le lien Google */
function arrivalHeading() {
  const c = (navRoute || routes[sel])?.coords;
  return c && c.length > 1 ? bearing(c[c.length - 2], c[c.length - 1]) : undefined;
}
function streetViewDest() {
  if (!dest) return;
  if (mode === "nav" && myPos?.speed > 3) { toast("Vue de la rue disponible à l'arrêt"); return; }
  openStreetView(dest.lon, dest.lat, { title: dest.name, heading: arrivalHeading() });
}
for (const id of ["pvStreet", "btnStreet", "arrStreet"]) { $(id).innerHTML = STREET_ICON; $(id).onclick = streetViewDest; }
$("pvCheck").addEventListener("click", (e) => {
  if (!e.target.closest("[data-retry]") || !routes[sel]) return;
  checks.delete(routes[sel]); renderPreview();
});
$("pvWarn").addEventListener("click", (e) => { if (e.target.closest("[data-reroute]") && dest) computeRoutes(); });

function clearRoute() {
  routeReq++;
  routes = []; dest = null; vias = []; drawRoutes([], 0); destMarker.remove(); bubbles.clear();
  brk.clear();
  setMode("browse");
}

/* ================= étapes ================= */
function showSteps() {
  const r = mode === "nav" ? navRoute : routes[sel];
  if (!r) return;
  const done = mode === "nav" && lastState ? lastState.k : 0;
  $("stepsList").innerHTML = r.maneuvers.map((m, i) => `
    <div class="step ${i < done ? "done" : ""} ${i === done && mode === "nav" ? "cur" : ""}">
      <div class="si">${maneuverSvg(m.type)}</div>
      <div class="st">${esc(m.instruction)}</div>
      <div class="sd">${m.length ? fmtDist(m.length * 1000) : ""}</div>
    </div>`).join("");
  $("stepsPanel").hidden = false;
  const cur = $("stepsList").querySelector(".cur");
  if (cur) cur.scrollIntoView({ block: "center" });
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
  if (!navRoute) return;
  nav = new Navigator(navRoute);
  routes = [navRoute]; sel = 0; drawRoutes(routes, 0);
  follow = true; arrivedAt = 0;
  navStart = { t: Date.now(), len: navRoute.length };
  setMode("nav");
  keepAwake(true);
  muteLabel();
  brk.navStart(navRoute, simulate);
  const first = navRoute.maneuvers[0], m1 = navRoute.maneuvers[1] || first;
  renderBanner({ man: m1, next: navRoute.maneuvers[2], dMan: navRoute.cum[m1.idx] || 0, offRoute: false }, {});
  voice.say(first.verbal_pre_transition_instruction || first.instruction); // débloque aussi la voix sur iPhone
  if (simulate) startSim();
  else if (myPos) navUpdate(myPos);
  else toast("En attente du signal GPS…");
}
// avant chaque départ : temps de conduite restant (1 appui si rien n'a changé)
$("btnGo").onclick = () => brk.ask("go", () => startNav(false));
$("btnSim").onclick = () => brk.ask("sim", () => startNav(true));

/** Arrête le guidage. keepDest : une nouvelle destination va être calculée juste après. */
function stopNav(keepDest) {
  routeReq++;
  stopSim();
  clearTimeout(arrivalTimer);
  nav = null; navRoute = null; lastState = null;
  brk.navStop();
  keepAwake(false);
  if (!keepDest) speechSynthesis?.cancel();
  document.body.classList.remove("offroute");
  if (!keepDest) clearRoute();
  map.easeTo({ pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, zoom: 15, duration: 600 });
  if (myPos) placeMe([myPos.lon, myPos.lat], heading);
}
$("btnStop").onclick = () => stopNav();
function muteLabel() {
  $("fabMute").innerHTML = voice.muted ? I.voiceOff : I.voice;
  $("fabMute").classList.toggle("muted", voice.muted);
  $("fabMute").setAttribute("aria-label", voice.muted ? "Activer la voix" : "Couper la voix");
}
muteLabel();
$("fabMute").onclick = () => { const m = voice.toggle(); muteLabel(); toast(m ? "Voix coupée" : "Voix activée", 1500); };

map.on("movestart", (e) => {
  if (mode === "nav" && e.originalEvent) { follow = false; $("recenter").hidden = false; }
});
function recenter() {
  follow = true; $("recenter").hidden = true;
  if (lastState) navCamera(lastState.snapped, lastState.heading, myPos?.speed, true);
}
$("recenter").onclick = recenter;
$("fabOverview").onclick = () => {
  if (mode !== "nav" || !navRoute) return;
  follow = false; $("recenter").hidden = false;
  const c = navRoute.coords, from = lastState ? Math.max(0, pointAlong(c, navRoute.cum, lastState.along).i) : 0;
  const rest = c.slice(from);
  const b = rest.reduce((a, p) => [Math.min(a[0], p[0]), Math.min(a[1], p[1]), Math.max(a[2], p[0]), Math.max(a[3], p[1])], [180, 90, -180, -90]);
  const pad = isSide() ? { top: 40, bottom: 40, left: Math.round(sheet.getBoundingClientRect().right) + 30, right: 80 }
    : { top: $("banner").offsetHeight + 40, bottom: sheet.offsetHeight + 40, left: 40, right: 80 };
  map.jumpTo({ padding: NOPAD }); // le décalage de la vue guidage s'ajouterait sinon aux marges
  map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: pad, bearing: 0, pitch: 0, duration: 800, maxZoom: 16 });
};

let lastState = null, arrivedAt = 0, arrivalTimer = null, navStart = null;
function navUpdate(p) {
  const st = nav.update(p);
  lastState = st;
  // étape atteinte (dépassée sur le tracé ou à moins de 120 m) : elle n'est plus imposée aux recalculs
  let wi = 0;
  for (const m of navRoute.maneuvers) {
    if (!m.waypoint) continue;
    const v = navRoute.vias?.[wi++];
    if (v && !v.done && (navRoute.cum[m.idx] < st.along - 30 || dist([p.lon, p.lat], [v.lon, v.lat]) < 120)) { v.done = true; toast(`Étape atteinte : ${v.name}`, 3500); }
  }
  brk.navUpdate(navRoute, st);
  const onRoute = st.offDist < 30;
  const pos = onRoute ? onSmooth(st.snapped) : [p.lon, p.lat];
  const hd = onRoute ? st.heading : heading ?? st.heading;
  placeMe(pos, hd);
  navCamera(pos, hd, p.speed);

  // bandeau
  renderBanner(st, { rerouting, sim: !!sim });
  document.body.classList.toggle("offroute", st.offRoute);
  const road = st.offRoute ? "" : currentRoadHtml(navRoute, st.k);
  $("roadName").hidden = !road;
  if (road) $("roadName").innerHTML = road;

  // bas
  $("nEta").textContent = fmtClock(Date.now() + st.remTime * 1000);
  $("nTime").textContent = fmtDur(st.remTime);
  $("nDist").textContent = fmtDist(st.remDist);
  $("speedVal").textContent = Math.round(Math.max(0, p.speed || 0) * 3.6);

  if (st.offRoute && !sim) reroute();
  if (st.arrived && !arrivedAt) { arrivedAt = Date.now(); showArrival(); }
}

function navCamera(pos, hd, speed, force) {
  if (!follow && !force) return;
  const v = speed || 0;
  const flat = prefs.get("view") === "2d";
  const zoom = (v > 22 ? 15.2 : v > 12 ? 16 : 17) - (flat ? 0.6 : 0);
  let padding;
  if (isSide()) padding = { top: Math.round(innerHeight * 0.3), bottom: 10, left: Math.round(sheet.getBoundingClientRect().right), right: 0 };
  else padding = { top: Math.round(innerHeight * (flat ? 0.3 : 0.4)), bottom: sheet.offsetHeight + 10, left: 0, right: 0 };
  map.easeTo({ center: pos, bearing: hd ?? map.getBearing(), pitch: flat ? 0 : 55, zoom, duration: 950, easing: (t) => t, padding });
}

/** force : recalcul demandé (étape ajoutée ou retirée), sans attendre le délai entre deux recalculs */
async function reroute(force = false) {
  if (rerouting || (!force && Date.now() - lastReroute < 8000) || !dest || !myPos) return;
  rerouting = true; lastReroute = Date.now();
  const forNav = nav;
  voice.say("Recalcul de l'itinéraire.");
  if (lastState) renderBanner(lastState, { rerouting: true });
  try {
    const rs = await routesVia(myPos, dest, { heading, alternates: 0, exclude: navExclusions });
    if (mode !== "nav" || nav !== forNav) return;
    navRoute = rs[0]; nav = new Navigator(navRoute);
    routes = [navRoute]; drawRoutes(routes, 0);
    lastFrom = myPos; checkRoute(navRoute);
    document.body.classList.remove("offroute");
    if (myPos) navUpdate(myPos);
  } catch (e) {
    toast(e.message);
  } finally { rerouting = false; }
}

/* ---- arrivée ---- */
function showArrival() {
  const d = dest, wasSim = !!sim;
  stopSim();
  routeReq++;
  nav = null; navRoute = null; lastState = null;
  brk.navStop(); brk.clear(); vias = [];
  keepAwake(false);
  document.body.classList.remove("offroute");
  routes = []; drawRoutes([], 0);
  setMode("arrived");
  $("arrName").textContent = d ? [d.name, d.sub].filter(Boolean).join(", ") : "";
  const trip = navStart ? `<div><b>${fmtDur((Date.now() - navStart.t) / 1000)}</b><span>de trajet</span></div><div><b>${fmtDist(navStart.len)}</b><span>parcourus</span></div>` : "";
  $("arrInfo").innerHTML = `<div><b>${fmtClock(Date.now())}</b><span>arrivée</span></div>${wasSim ? "" : trip}`;
  const m = d && favs.match(d);
  $("arrStar").hidden = !!m;
  map.easeTo({ pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, zoom: 16.5, center: d ? [d.lon, d.lat] : undefined, duration: 900 });
  clearTimeout(arrivalTimer);
  arrivalTimer = setTimeout(() => { if (mode === "arrived") clearRoute(); }, 120000);
}
$("arrDone").onclick = () => { clearTimeout(arrivalTimer); clearRoute(); };
$("arrStar").onclick = () => { if (dest) openSaveDialog(dest); };
favs.onChange(() => { if (mode === "arrived" && dest) $("arrStar").hidden = !!favs.match(dest); });

/* ---- simulation (pour tester sans rouler) ---- */
function startSim() {
  sim = { d: 0, mult: 4 };
  $("btnSimSpeed").hidden = false; $("btnSimSpeed").textContent = "×4";
  document.body.classList.add("simulating");
  sim.t = setInterval(() => {
    const r = nav?.r; if (!r) return stopSim();
    if (sim.r !== r) { sim.r = r; sim.d = 0; } // nouvel itinéraire (étape ajoutée) : il part de la position actuelle
    const ms = r.maneuvers;
    let k = 0;
    while (k + 1 < ms.length && r.cum[ms[k + 1].idx] <= sim.d) k++;
    const m = ms[k];
    const speed = clamp(m.time ? (m.length * 1000) / m.time : 13, 3, 25);
    sim.d = Math.min(r.length, sim.d + speed * sim.mult);
    brk.simTick(sim.mult); // temps de conduite simulé : 1 s réelle = mult secondes de route
    const a = pointAlong(r.coords, r.cum, sim.d);
    const b = pointAlong(r.coords, r.cum, sim.d + 15);
    handlePos({ lon: a.p[0], lat: a.p[1], acc: 5, speed, heading: bearing(a.p, b.p) });
    if (sim && sim.d >= r.length) stopSim();
  }, 1000);
}
function stopSim() {
  if (sim) clearInterval(sim.t);
  sim = null;
  $("btnSimSpeed").hidden = true;
  document.body.classList.remove("simulating");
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
    // update() échoue (InvalidStateError) pendant la toute première installation : sans conséquence
    reg.update().catch(() => {});
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
  }).catch(() => {});
}

// bouton retour Android / geste : ferme d'abord la recherche ou le menu
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (search.isOpen) search.close();
  else if (!menu.hidden) { if (curPage === "main") closeMenu(); else showPage("main"); }
});

// accès console pour les tests
window.__gps = { map, restr, brk, get state() { return { mode, myPos, routes, nav, navRoute, vias }; }, setDestination, handlePos };
