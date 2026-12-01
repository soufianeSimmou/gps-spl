// Cache de l'application (pas des cartes ni des itinéraires, qui viennent toujours d'internet).
// Augmente VERSION à chaque mise à jour du code.
const VERSION = "gpsspl-v13";
const FILES = ["./", "./index.html", "./style.css", "./manifest.webmanifest",
  "./js/main.js", "./js/util.js", "./js/vehicle.js", "./js/route.js", "./js/nav.js", "./js/search.js", "./js/restrictions.js", "./js/mapstyle.js", "./js/verify.js", "./js/tomtom.js", "./js/traffic.js", "./js/config.js", "./js/mapicons.js", "./js/mapstreet.js", "./js/ui-favs.js", "./js/ui-icons.js", "./js/ui-nav.js", "./js/ui-prefs.js", "./js/ui-routes.js", "./js/ui-sheet.js", "./js/breaks.js", "./js/ui-breaks.js", "./data/aires-pl.json",
  "./fonts/Nunito-600.woff2", "./fonts/Nunito-700.woff2", "./fonts/Nunito-800.woff2", "./fonts/Nunito-900.woff2",
  "./icons/icon-180.png", "./icons/icon-192.png", "./icons/icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  const mine = url.origin === location.origin || url.hostname === "cdn.jsdelivr.net";
  if (e.request.method !== "GET" || !mine) return; // API, tuiles : réseau direct
  e.respondWith(
    fetch(e.request)
      .then((r) => { if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); } return r; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
