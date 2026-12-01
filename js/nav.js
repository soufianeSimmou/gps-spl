import { nearestOnSeg, pointAlong, bearing, clamp, spokenDist, dist, speakable } from "./util.js";

// étape intermédiaire (arrêt pour la pause) : annoncée comme une manœuvre, ce n'est pas l'arrivée
const isArrival = (m) => (m.type === 4 || m.type === 5 || m.type === 6) && !m.waypoint;
const lcFirst = (s) => (s && /^[A-ZÀ-Ý][a-zà-ÿ]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s || "");
// manœuvres sans action du conducteur (départ, « continuez sur », « rejoignez ») : une seule annonce, au passage
const VALHALLA_PASSIVE = new Set([1, 2, 3, 7, 8, 25]);
const isPassive = (m) => (m.passive != null ? m.passive : VALHALLA_PASSIVE.has(m.type));

/* ---------------- voix ---------------- */
// Pas de coupure : une annonce normale attend la fin de celle en cours (file d'attente du navigateur) ;
// seule une annonce « maintenant » (urgent) interrompt. Une même phrase n'est jamais répétée dans les 15 s.
const hasTTS = () => typeof speechSynthesis !== "undefined" && typeof SpeechSynthesisUtterance !== "undefined";
export const voice = {
  muted: localStorage.getItem("gpsspl-muted") === "1",
  _v: null, _last: "", _lastAt: 0, _queue: 0, _busyUntil: 0, _navAt: 0,
  pick() {
    if (!hasTTS()) return;
    const vs = speechSynthesis.getVoices().filter((v) => v.lang && v.lang.toLowerCase().startsWith("fr"));
    this._v = vs.find((v) => /amélie|thomas|audrey|google/i.test(v.name)) || vs[0] || null;
  },
  /** urgent = interrompt ce qui est en train d'être dit (annonce au moment de la manœuvre) */
  say(text, urgent = false) {
    if (this.muted || !text || !hasTTS()) return;
    const t = speakable(text);
    const now = Date.now();
    // anti-répétition seulement en navigation (le bouton « Tester la voix » doit toujours parler)
    if (t === this._last && now - this._lastAt < 15000 && now - this._navAt < 10000) return;
    this._last = t; this._lastAt = now;
    try {
      // file d'attente : au plus une annonce en attente (sinon elle serait périmée à l'arrivée)
      const busy = now < this._busyUntil && (speechSynthesis.speaking || speechSynthesis.pending);
      if (urgent || !busy || this._queue >= 1) { speechSynthesis.cancel(); this._queue = 0; this._busyUntil = now; }
      else this._queue++;
      const u = new SpeechSynthesisUtterance(t);
      u.lang = "fr-FR"; u.rate = 1.02;
      if (this._v) u.voice = this._v;
      u.onend = u.onerror = () => { this._queue = Math.max(0, this._queue - 1); };
      // durée estimée (sécurité si onend n'arrive pas, fréquent sur iOS)
      this._busyUntil = Math.max(this._busyUntil, now) + 800 + t.length * 75;
      speechSynthesis.speak(u);
    } catch {}
  },
  toggle() {
    this.muted = !this.muted; localStorage.setItem("gpsspl-muted", this.muted ? "1" : "0");
    if (this.muted && hasTTS()) speechSynthesis.cancel();
    return this.muted;
  },
};
if (hasTTS()) { voice.pick(); speechSynthesis.onvoiceschanged = () => voice.pick(); }

/** Seuils d'annonce (m) selon la vitesse (m/s) : plus tôt sur autoroute */
export function thresholds(speed) {
  const v = speed && speed > 1 ? speed : 13;
  return { far: clamp(v * 75, 600, 2200), near: clamp(v * 18, 150, 600), now: clamp(v * 5, 30, 120) };
}

/* ---------------- suivi de l'itinéraire ---------------- */
export class Navigator {
  constructor(route) {
    this.r = route;
    this.seg = 0;
    this.off = 0;
    this.spoken = new Map(); // index manœuvre -> Set("far","near","now")
    this.lastNext = -1;
    this.arrived = false;
    this.intro = false;      // première annonce faite (départ ou après un recalcul)
  }

  /** p : {lon, lat, speed, acc}. Renvoie l'état de guidage. */
  update(p) {
    const c = this.r.coords, cum = this.r.cum, pt = [p.lon, p.lat];
    // Recalage : le segment le plus proche ne suffit pas (l'itinéraire repasse parfois à 20-40 m de lui-même
    // en sens inverse : demi-tour par un échangeur, chaussée opposée). On pénalise donc les segments à contre-sens
    // du cap GPS et les sauts en avant improbables par rapport à la progression déjà faite.
    const prev = this.along ?? 0;
    const hdOk = p.heading != null && !Number.isNaN(p.heading) && (p.speed || 0) > 3;
    // saut plausible : dépend du temps écoulé (sortie de tunnel : plus de GPS pendant 1 min = jusqu'à ~2 km d'avance)
    const nowT = Date.now(), dt = this.lastT ? Math.max(1, (nowT - this.lastT) / 1000) : 1;
    this.lastT = nowT; voice._navAt = nowT;
    const maxJump = Math.max(100, (p.speed || 0) * 4, dt * 36);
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

    if (!offRoute && !this.arrived) this.announce(k, dMan, p.speed);
    // arrivée : seulement si la position GPS réelle est vraiment proche de la fin (évite les fausses arrivées)
    const nearEnd = dist(pt, c[c.length - 1]) < 50;
    if (!this.arrived && nearEnd && (remDist < 25 || (isArrival(man) && dMan < 20))) {
      this.arrived = true;
      voice.say(man.verbal_pre_transition_instruction || "Vous êtes arrivé à destination.", true);
    }
    return { k, man, next: ms[k + 1], dMan, remDist, remTime, offRoute, offDist: best.d, snapped: snapped.p, heading, along, arrived: this.arrived };
  }

  announce(k, d, speed) {
    const ms = this.r.maneuvers, cum = this.r.cum, m = ms[k];
    const { far, near, now } = thresholds(speed);
    const S = (j) => { if (!this.spoken.has(j)) this.spoken.set(j, new Set()); return this.spoken.get(j); };
    const s = S(k);
    const prevIdx = k > 0 ? ms[k - 1].idx : 0;
    const legLen = cum[m.idx] - cum[prevIdx];
    const alert = m.verbal_transition_alert_instruction || m.instruction;
    const pre = m.verbal_pre_transition_instruction || m.instruction;
    const firstCall = !this.intro;
    this.intro = true;

    if (k !== this.lastNext) {
      // on vient de passer une manœuvre : annonce la suite si elle est loin (« Continuez sur 12 kilomètres »)
      if (this.lastNext >= 0 && d > far * 1.2) {
        const prev = ms[k - 1];
        if (prev && prev.verbal_post_transition_instruction) voice.say(prev.verbal_post_transition_instruction);
      }
      this.lastNext = k;
    }
    if (isArrival(m)) {
      if (d <= near && !s.has("near") && d > 30) { s.add("near"); s.add("far"); voice.say(`Dans ${spokenDist(d)}, ${lcFirst(alert)}`); }
      else if (firstCall && d > near) this.introSay(d, alert, s, far);
      return;
    }
    if (isPassive(m)) {
      // « Suivez A13 vers Rouen » : une seule fois, au passage (ou plus tôt si c'est la toute première annonce)
      if (d <= now * 1.5 && !s.has("now")) { s.add("now"); s.add("near"); s.add("far"); voice.say(pre); }
      else if (firstCall) this.introSay(d, alert, s, far);
      return;
    }
    if (d <= now && !s.has("now")) {
      s.add("now"); s.add("near"); s.add("far");
      let txt = m.verbal_succinct_transition_instruction || alert;
      // manœuvre suivante très proche : « Tournez à droite, puis tournez à gauche »
      const nx = ms[k + 1];
      if (nx && !isPassive(nx) && cum[nx.idx] - cum[m.idx] < Math.max(now * 1.5, 80)) {
        const nt = isArrival(nx) ? "vous serez arrivé" : lcFirst((nx.verbal_succinct_transition_instruction || nx.instruction || "").replace(/\.$/, ""));
        if (nt) { txt = `${txt.replace(/\.$/, "")}, puis ${nt}.`; const s2 = S(k + 1); s2.add("near"); s2.add("far"); }
      }
      voice.say(txt, true);
    }
    else if (d <= near && !s.has("near") && !s.has("now")) { s.add("near"); s.add("far"); voice.say(`Dans ${spokenDist(d)}, ${lcFirst(pre)}`); }
    else if (d <= far && d > near * 1.6 && legLen > far * 0.8 && !s.has("far")) { s.add("far"); voice.say(`Dans ${spokenDist(d)}, ${lcFirst(alert)}`); }
    else if (firstCall && d > near) this.introSay(d, alert, s, far);
  }

  /** Première annonce (départ, recalcul) quand la prochaine manœuvre est encore loin : le conducteur sait quoi faire */
  introSay(d, alert, s, far) {
    if (d > 3000) voice.say(`Continuez sur ${spokenDist(d)}.`);
    else { voice.say(`Dans ${spokenDist(d)}, ${lcFirst(alert)}`); if (d < far * 1.5) s.add("far"); }
  }
}
