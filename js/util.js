export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const num = (v) => { const x = parseFloat(String(v ?? "").replace(/\s/g, "").replace(",", ".")); return Number.isFinite(x) ? x : null; };
export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

const R = 6371008.8, rad = Math.PI / 180;

/** Décode une polyline précision 6 (format Valhalla) en [[lon,lat],...] */
export function decode6(str) {
  let i = 0, lat = 0, lon = 0;
  const out = [];
  while (i < str.length) {
    let b, s = 0, r = 0;
    do { b = str.charCodeAt(i++) - 63; r |= (b & 0x1f) << s; s += 5; } while (b >= 0x20);
    lat += r & 1 ? ~(r >> 1) : r >> 1;
    s = 0; r = 0;
    do { b = str.charCodeAt(i++) - 63; r |= (b & 0x1f) << s; s += 5; } while (b >= 0x20);
    lon += r & 1 ? ~(r >> 1) : r >> 1;
    out.push([lon / 1e6, lat / 1e6]);
  }
  return out;
}

export function dist(a, b) {
  const dLat = (b[1] - a[1]) * rad, dLon = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function bearing(a, b) {
  const y = Math.sin((b[0] - a[0]) * rad) * Math.cos(b[1] * rad);
  const x = Math.cos(a[1] * rad) * Math.sin(b[1] * rad) - Math.sin(a[1] * rad) * Math.cos(b[1] * rad) * Math.cos((b[0] - a[0]) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
}

/** Point le plus proche de p sur le segment a-b (approximation locale, ok à l'échelle d'un segment) */
export function nearestOnSeg(p, a, b) {
  const k = Math.cos(p[1] * rad);
  const ax = (a[0] - p[0]) * k, ay = a[1] - p[1], bx = (b[0] - p[0]) * k, by = b[1] - p[1];
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  let t = L ? -(ax * dx + ay * dy) / L : 0;
  t = clamp(t, 0, 1);
  return { t, d: Math.hypot(ax + t * dx, ay + t * dy) * 111195 };
}

export function cumulative(coords) {
  const c = new Float64Array(coords.length);
  for (let i = 1; i < coords.length; i++) c[i] = c[i - 1] + dist(coords[i - 1], coords[i]);
  return c;
}

/** Position à la distance d le long de la ligne */
export function pointAlong(coords, cum, d) {
  if (d <= 0) return { p: coords[0], i: 0 };
  const n = coords.length;
  if (d >= cum[n - 1]) return { p: coords[n - 1], i: n - 2 };
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= d) lo = m; else hi = m; }
  const seg = cum[hi] - cum[lo], t = seg ? (d - cum[lo]) / seg : 0;
  const a = coords[lo], b = coords[hi];
  return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], i: lo };
}

export function fmtDist(m) {
  if (m < 995) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  const km = m / 1000;
  return km < 9.95 ? `${km.toFixed(1).replace(".", ",")} km` : `${Math.round(km)} km`;
}
export function fmtDur(s) {
  const min = Math.round(s / 60);
  if (min < 60) return `${Math.max(1, min)} min`;
  const h = Math.floor(min / 60), mm = min % 60;
  return `${h} h ${String(mm).padStart(2, "0")}`;
}
export function fmtClock(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
/** Distance à prononcer, arrondie de façon naturelle */
export function spokenDist(m) {
  if (m < 950) {
    const r = m < 300 ? Math.round(m / 50) * 50 : Math.round(m / 100) * 100;
    return `${Math.max(50, r)} mètres`;
  }
  const km = Math.max(1, Math.round(m / 500) / 2);
  if (km === 1) return "1 kilomètre";
  return `${String(km).replace(".", ",")} kilomètres`;
}

let toastT;
export function toast(msg, ms = 2600) {
  const t = $("toast");
  t.textContent = msg; t.classList.add("on");
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), ms);
}

export async function fetchJson(url, opts = {}, timeoutMs = 20000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...opts, signal: ctl.signal });
    const text = await r.text();
    let data;
    try { data = JSON.parse(text); } catch { data = null; }
    if (!r.ok) { const e = new Error((data && (data.error || data.message)) || `HTTP ${r.status}`); e.status = r.status; e.data = data; throw e; }
    return data;
  } finally { clearTimeout(timer); }
}
