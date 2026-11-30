import { nearestOnSeg, pointAlong, bearing, clamp, spokenDist, dist } from "./util.js";

const isArrival = (m) => m.type === 4 || m.type === 5 || m.type === 6;
const lcFirst = (s) => (s && /^[A-ZÀ-Ý][a-zà-ÿ]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s || "");

/* ---------------- voix ---------------- */
export const voice = {
  muted: localStorage.getItem("gpsspl-muted") === "1",
  _v: null,
  pick() {
    if (!("speechSynthesis" in window)) return;
    const vs = speechSynthesis.getVoices().filter((v) => v.lang && v.lang.toLowerCase().startsWith("fr"));
    this._v = vs.find((v) => /amélie|thomas|audrey|google/i.test(v.name)) || vs[0] || null;
  },
  say(text) {
    if (this.muted || !text || !("speechSynthesis" in window)) return;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "fr-FR"; u.rate = 1.02;
      if (this._v) u.voice = this._v;
      speechSynthesis.speak(u);
    } catch {}
  },
  toggle() { this.muted = !this.muted; localStorage.setItem("gpsspl-muted", this.muted ? "1" : "0"); if (this.muted) speechSynthesis?.cancel(); return this.muted; },
};
if ("speechSynthesis" in window) { voice.pick(); speechSynthesis.onvoiceschanged = () => voice.pick(); }

/* ---------------- suivi de l'itinéraire ---------------- */
export class Navigator {
  constructor(route) {
    this.r = route;
    this.seg = 0;
    this.off = 0;
    this.spoken = new Map(); // index manœuvre -> Set("far","near","now")
    this.lastNext = -1;
    this.arrived = false;
  }

  /** p : {lon, lat, speed, acc}. Renvoie l'état de guidage. */
  update(p) {
    const c = this.r.coords, cum = this.r.cum, pt = [p.lon, p.lat];
    // Recalage : le segment le plus proche ne suffit pas (l'itinéraire repasse parfois à 20-40 m de lui-même
    // en sens inverse : demi-tour par un échangeur, chaussée opposée). On pénalise donc les segments à contre-sens
    // du cap GPS et les sauts en avant improbables par rapport à la progression déjà faite.
    const prev = this.along ?? 0;
    const hdOk = p.heading != null && !Number.isNaN(p.heading) && (p.speed || 0) > 3;
    const maxJump = Math.max(100, (p.speed || 0) * 4);
    let best;
    const scan = (a, b) => {
      for (let i = a; i <= b; i++) {
        const q = nearestOnSeg(pt, c[i], c[i + 1]);
        let cost = q.d;
        if (hdOk && Math.abs(((bearing(c[i], c[i + 1]) - p.heading + 540) % 360) - 180) > 100) cost += 80;
        const jump = cum[i] + q.t * (cum[i + 1] - cum[i]) - prev - maxJump;
        if (jump > 0) cost += 0.1 * jump;
        if (!best || cost < best.cost) best = { d: q.d, i, t: q.t, cost };
      }
    };
    scan(Math.max(0, this.seg - 3), Math.min(c.length - 2, this.seg + 250));
    if (best.d > 60) { best = null; scan(0, c.length - 2); } // perdu : recherche sur toute la ligne

    const tol = 45 + clamp(p.acc || 0, 0, 50);
    if (best.d > tol) this.off++; else { this.off = 0; this.seg = best.i; }
    const offRoute = this.off >= 3;

    const i = this.off ? this.seg : best.i;
    const along = this.off ? prev : cum[i] + best.t * (cum[i + 1] - cum[i]);
    this.along = along;
    const ms = this.r.maneuvers;
    let k = ms.findIndex((m) => cum[m.idx] > along + 3);
    if (k < 0) k = ms.length - 1;
    const man = ms[k];
    const dMan = Math.max(0, cum[man.idx] - along);
    const remDist = Math.max(0, this.r.length - along);

    // temps restant : manœuvres suivantes + part restante du tronçon en cours
    const cur = ms[Math.max(0, k - 1)];
    const curLen = Math.max(1, (cur.length || 0) * 1000);
    let remTime = clamp(dMan / curLen, 0, 1) * (cur.time || 0);
    for (let j = k; j < ms.length; j++) remTime += ms[j].time || 0;

    const snapped = pointAlong(c, cum, along);
    const heading = bearing(c[snapped.i], c[Math.min(c.length - 1, snapped.i + 1)]);

    if (!offRoute) this.announce(k, dMan, p.speed);
    // arrivée : seulement si la position GPS réelle est vraiment proche de la fin (évite les fausses arrivées)
    const nearEnd = dist(pt, c[c.length - 1]) < 50;
    if (!this.arrived && nearEnd && (remDist < 25 || (isArrival(man) && dMan < 20))) {
      this.arrived = true;
      voice.say(man.verbal_pre_transition_instruction || "Vous êtes arrivé à destination.");
    }
    return { k, man, next: ms[k + 1], dMan, remDist, remTime, offRoute, offDist: best.d, snapped: snapped.p, heading, along, arrived: this.arrived };
  }

  announce(k, d, speed) {
    const m = this.r.maneuvers[k];
    const v = speed && speed > 1 ? speed : 13;
    const far = clamp(v * 60, 500, 2000), near = clamp(v * 15, 150, 500), now = clamp(v * 4, 25, 80);
    const s = this.spoken.get(k) || new Set();
    this.spoken.set(k, s);
    const prevIdx = k > 0 ? this.r.maneuvers[k - 1].idx : 0;
    const legLen = this.r.cum[m.idx] - this.r.cum[prevIdx];
    const alert = m.verbal_transition_alert_instruction || m.instruction;
    const pre = m.verbal_pre_transition_instruction || m.instruction;

    if (k !== this.lastNext) {
      // on vient de passer une manœuvre : annonce la suite si elle est loin
      if (this.lastNext >= 0 && d > far * 1.2) {
        const prev = this.r.maneuvers[k - 1];
        if (prev && prev.verbal_post_transition_instruction) voice.say(prev.verbal_post_transition_instruction);
      }
      this.lastNext = k;
    }
    if (isArrival(m)) {
      if (d <= near && !s.has("near") && d > 30) { s.add("near"); s.add("far"); voice.say(`Dans ${spokenDist(d)}, ${lcFirst(alert)}`); }
      return;
    }
    if (d <= now && !s.has("now")) { s.add("now"); s.add("near"); s.add("far"); voice.say(m.verbal_succinct_transition_instruction || alert); }
    else if (d <= near && !s.has("near") && !s.has("now")) { s.add("near"); s.add("far"); voice.say(`Dans ${spokenDist(d)}, ${lcFirst(pre)}`); }
    else if (d <= far && d > near * 1.6 && legLen > far * 0.8 && !s.has("far")) { s.add("far"); voice.say(`Dans ${spokenDist(d)}, ${lcFirst(alert)}`); }
  }
}
