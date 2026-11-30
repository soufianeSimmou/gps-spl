import { $, esc, fetchJson, dist, fmtDist } from "./util.js";
import { I } from "./ui-icons.js";
import { favs, SPECIAL, openSaveDialog } from "./ui-favs.js";

const RECENT_KEY = "gpsspl-recent";
export const recent = {
  list() { try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; } },
  add(p) {
    const l = this.list().filter((x) => dist([x.lon, x.lat], [p.lon, p.lat]) > 30);
    l.unshift({ name: p.name, sub: p.sub || "", lon: p.lon, lat: p.lat });
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(l.slice(0, 12))); } catch {}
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

/**
 * Recherche plein écran.
 * getNear() : position de référence (tri et distances) ; onPick(place, purpose) au choix d'un lieu.
 * purpose = null (aller à) | "home" | "depot" | "fav" (choisir l'adresse d'un favori).
 */
export function initSearch(getNear, onPick, getMyPos) {
  const scr = $("search"), q = $("q"), box = $("results"), clear = $("qClear");
  let seq = 0, timer, items = [], purpose = null, lastResults = null;

  const PICK_TITLE = { home: "Choisis l'adresse de Maison", depot: "Choisis l'adresse du Dépôt", fav: "Choisis le lieu à enregistrer" };

  /* une ligne de liste : icône, nom, détail, distance, étoile */
  function row(p, i, ico, { star = true, cls = "", label } = {}) {
    const near = getNear();
    const d = near && Number.isFinite(p.lon) ? fmtDist(dist([near.lon, near.lat], [p.lon, p.lat])) : "";
    const m = favs.match(p);
    return `<div class="srow ${cls}" data-i="${i}" role="button" tabindex="0">
      <span class="sico">${I[ico] || I.pin}</span>
      <span class="stxt"><b>${esc(label || p.name)}</b>${p.sub ? `<small>${esc(p.sub)}</small>` : ""}</span>
      ${d ? `<span class="sdist">${esc(d)}</span>` : ""}
      ${star && !purpose ? `<button class="sstar ${m ? "on" : ""}" data-star="${i}" aria-label="${m ? "Lieu enregistré" : "Enregistrer ce lieu"}">${m ? I.starOn : I.star}</button>` : ""}
    </div>`;
  }
  const head = (t) => `<div class="shd">${esc(t)}</div>`;

  /* champ vide : raccourcis, favoris, récents */
  function renderEmpty() {
    lastResults = null;
    items = [];
    let html = "";
    const add = (p, ico, opts) => { items.push(p); return row(p, items.length - 1, ico, opts); };
    if (purpose) {
      const me = getMyPos && getMyPos();
      if (me) html += add({ name: "Ma position actuelle", sub: "Utilise l'endroit où tu te trouves", lon: me.lon, lat: me.lat, _here: true }, "gps", { star: false, cls: "accent" });
    } else {
      html += head("Raccourcis");
      for (const k of ["home", "depot"]) {
        const f = favs.special(k);
        if (f) html += add({ ...favs.asPlace(k, f), _fav: true }, SPECIAL[k].ico, { star: false });
        else html += add({ name: SPECIAL[k].label, sub: "Ajouter l'adresse", _set: k }, SPECIAL[k].ico, { star: false, cls: "unset" });
      }
      const fl = favs.list();
      if (fl.length) {
        html += head("Favoris");
        for (const f of fl.slice(0, 12)) html += add({ ...favs.asPlace("fav", f), _fav: true }, "star", { star: false });
      }
    }
    const rec = recent.list();
    if (rec.length) {
      html += head("Récents");
      for (const p of rec.slice(0, 8)) html += add(p, "clock");
    }
    if (!items.length) html += `<div class="sempty">Tape une adresse, une ville ou le nom d'une entreprise.</div>`;
    box.innerHTML = html;
  }

  function renderResults(list) {
    lastResults = list;
    items = list.slice();
    box.innerHTML = list.length
      ? head("Résultats") + list.map((p, i) => row(p, i, "pin")).join("")
      : `<div class="sempty">Aucun résultat. Vérifie l'orthographe ou ajoute la ville.</div>`;
  }

  function loadingRow() {
    if (!lastResults) box.innerHTML = `<div class="sempty"><div class="spin sm"></div>Recherche…</div>`;
  }

  q.addEventListener("input", () => {
    clear.hidden = !q.value;
    clearTimeout(timer);
    const text = q.value.trim();
    if (text.length < 2) { seq++; renderEmpty(); return; }
    loadingRow();
    timer = setTimeout(async () => {
      const my = ++seq, near = getNear();
      const [a, b] = await Promise.all([ban(text, near).catch(() => []), photon(text, near).catch(() => [])]);
      if (my !== seq || scr.hidden) return;
      const out = [];
      // adresses françaises officielles d'abord, puis lieux / entreprises / étranger
      for (const r of [...a.filter((x) => x.score > 0.5), ...b, ...a.filter((x) => x.score <= 0.5)])
        if (!out.some((o) => dist([o.lon, o.lat], [r.lon, r.lat]) < 60)) out.push(r);
      renderResults(out.slice(0, 9));
    }, 300);
  });
  q.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { const first = items.find((x) => !x._set); if (first && q.value.trim().length >= 2) pick(first); }
    if (e.key === "Escape") close();
  });
  box.addEventListener("click", (e) => {
    const s = e.target.closest("[data-star]");
    if (s) { e.stopPropagation(); openSaveDialog(items[+s.dataset.star]); return; }
    const r = e.target.closest("[data-i]"); if (!r) return;
    const p = items[+r.dataset.i];
    if (p._set) { setPurpose(p._set); return; }
    pick(p);
  });
  // le clavier se ferme quand on fait défiler la liste (comme une app native)
  box.addEventListener("touchstart", () => { if (document.activeElement === q) q.blur(); }, { passive: true });
  clear.onclick = () => { q.value = ""; clear.hidden = true; q.focus(); seq++; renderEmpty(); };
  $("sBack").onclick = () => close();
  favs.onChange(() => { if (scr.hidden) return; if (lastResults) renderResults(lastResults); else renderEmpty(); });

  // hauteur du clavier iPhone : garde la fin de la liste accessible
  if (window.visualViewport) {
    const kb = () => document.documentElement.style.setProperty("--kb", Math.max(0, innerHeight - visualViewport.height) + "px");
    visualViewport.addEventListener("resize", kb);
  }

  function setPurpose(p) {
    purpose = p || null;
    $("sTitle").hidden = !purpose;
    $("sTitle").textContent = purpose ? PICK_TITLE[purpose] : "";
    scr.classList.toggle("picking", !!purpose);
    q.placeholder = purpose ? "Adresse à enregistrer…" : "Adresse, ville, entreprise…";
    if (q.value.trim().length >= 2 && lastResults) renderResults(lastResults); else renderEmpty();
    q.focus();
  }
  function open(opts = {}) {
    seq++; clearTimeout(timer);
    q.value = ""; clear.hidden = true; lastResults = null;
    scr.hidden = false;
    setPurpose(opts.pick || null);
    q.focus(); // dans le geste de l'utilisateur : ouvre le clavier sur iPhone
  }
  function close() {
    seq++; clearTimeout(timer);
    q.blur(); scr.hidden = true;
  }
  function pick(p) {
    const why = purpose;
    const place = { name: p.name, sub: p.sub || "", lon: p.lon, lat: p.lat };
    if (!why && !p._fav) recent.add(place);
    close();
    onPick(place, why, p);
  }
  return { open, close, get isOpen() { return !scr.hidden; } };
}
