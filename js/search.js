import { $, esc, fetchJson, dist, fmtDist } from "./util.js";

const RECENT_KEY = "gpsspl-recent";
export const recent = {
  list() { try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; } },
  add(p) {
    const l = this.list().filter((x) => dist([x.lon, x.lat], [p.lon, p.lat]) > 30);
    l.unshift({ name: p.name, sub: p.sub || "", lon: p.lon, lat: p.lat });
    localStorage.setItem(RECENT_KEY, JSON.stringify(l.slice(0, 12)));
  },
};

async function ban(q, near) {
  if (q.length < 3) return [];
  const u = new URL("https://api-adresse.data.gouv.fr/search/");
  u.searchParams.set("q", q); u.searchParams.set("limit", "5");
  if (near) { u.searchParams.set("lat", near.lat.toFixed(4)); u.searchParams.set("lon", near.lon.toFixed(4)); }
  const d = await fetchJson(u, {}, 8000);
  return (d.features || []).map((f) => ({
    name: f.properties.name, sub: [f.properties.postcode, f.properties.city].filter(Boolean).join(" ") || f.properties.context,
    lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], score: f.properties.score,
  }));
}

async function photon(q, near) {
  const u = new URL("https://photon.komoot.io/api/");
  u.searchParams.set("q", q); u.searchParams.set("lang", "fr"); u.searchParams.set("limit", "7");
  if (near) { u.searchParams.set("lat", near.lat.toFixed(4)); u.searchParams.set("lon", near.lon.toFixed(4)); }
  const d = await fetchJson(u, {}, 8000);
  return (d.features || []).map((f) => {
    const p = f.properties;
    const street = [p.housenumber, p.street].filter(Boolean).join(" ");
    const name = p.name || street || p.city || "Lieu";
    const sub = [p.name && street ? street : "", p.postcode, p.city && p.city !== name ? p.city : "", p.countrycode && p.countrycode !== "FR" ? p.country : ""]
      .filter(Boolean).join(" ");
    return { name, sub, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] };
  });
}

export async function reverse(lon, lat) {
  try {
    const d = await fetchJson(`https://api-adresse.data.gouv.fr/reverse/?lon=${lon}&lat=${lat}&limit=1`, {}, 6000);
    const f = d.features && d.features[0];
    if (f) return { name: f.properties.name, sub: [f.properties.postcode, f.properties.city].join(" ") };
  } catch {}
  try {
    const d = await fetchJson(`https://photon.komoot.io/reverse?lon=${lon}&lat=${lat}&lang=fr`, {}, 6000);
    const p = d.features && d.features[0] && d.features[0].properties;
    if (p) return { name: p.name || [p.housenumber, p.street].filter(Boolean).join(" ") || p.city, sub: [p.postcode, p.city].filter(Boolean).join(" ") };
  } catch {}
  return { name: `${lat.toFixed(5)}, ${lon.toFixed(5)}`, sub: "" };
}

/** Branche la barre de recherche. onPick(place) est appelé au choix d'un résultat. */
export function initSearch(getNear, onPick) {
  const q = $("q"), box = $("results"), clear = $("qClear");
  let seq = 0, timer, items = [];

  const render = (list, title) => {
    items = list;
    if (!list.length) { box.hidden = true; return; }
    const near = getNear();
    box.innerHTML = (title ? `<div class="h">${title}</div>` : "") + list.map((r, i) => `
      <div class="r" data-i="${i}">
        <div><div class="t">${esc(r.name)}</div><div class="s">${esc(r.sub || "")}</div></div>
        ${near ? `<div class="k">${fmtDist(dist([near.lon, near.lat], [r.lon, r.lat]))}</div>` : ""}
      </div>`).join("");
    box.hidden = false;
  };
  const showRecent = () => render(recent.list(), "Récents");

  q.addEventListener("focus", () => { if (!q.value.trim()) showRecent(); });
  q.addEventListener("input", () => {
    clear.hidden = !q.value;
    clearTimeout(timer);
    const text = q.value.trim();
    if (text.length < 2) { showRecent(); return; }
    timer = setTimeout(async () => {
      const my = ++seq, near = getNear();
      const [a, b] = await Promise.all([ban(text, near).catch(() => []), photon(text, near).catch(() => [])]);
      if (my !== seq) return;
      const out = [];
      // adresses françaises officielles d'abord, puis lieux / entreprises / étranger
      for (const r of [...a.filter((x) => x.score > 0.5), ...b, ...a.filter((x) => x.score <= 0.5)])
        if (!out.some((o) => dist([o.lon, o.lat], [r.lon, r.lat]) < 60)) out.push(r);
      render(out.slice(0, 9));
      if (!out.length) box.innerHTML = `<div class="h">Aucun résultat</div>`, (box.hidden = false);
    }, 300);
  });
  q.addEventListener("keydown", (e) => { if (e.key === "Enter" && items[0]) pick(items[0]); });
  q.addEventListener("blur", () => setTimeout(() => (box.hidden = true), 200));
  box.addEventListener("pointerdown", (e) => {
    const r = e.target.closest("[data-i]"); if (!r) return;
    e.preventDefault(); pick(items[+r.dataset.i]);
  });
  clear.onclick = () => { q.value = ""; clear.hidden = true; q.focus(); showRecent(); };

  function cancel() { seq++; clearTimeout(timer); box.hidden = true; }
  function pick(r) {
    cancel(); q.blur(); q.value = r.name; clear.hidden = false;
    recent.add(r); onPick(r);
  }
  return { setText(t) { cancel(); q.value = t || ""; clear.hidden = !t; } };
}
