// Bandeau de guidage : lecture d'une consigne (action, route, numéro, direction) et affichage lisible à bout de bras.
import { $, esc, fmtDist } from "./util.js";
import { maneuverSvg } from "./route.js";
import { I } from "./ui-icons.js";

const ORD = { premier: 1, premiere: 1, "première": 1, "1re": 1, "1ère": 1, "deuxième": 2, second: 2, seconde: 2, "troisième": 3, "quatrième": 4, "cinquième": 5, "sixième": 6, "septième": 7, "huitième": 8 };
const REF = /^(?:A|N|D|E|M|RN|RD|C|R|B)\s?\d{1,4}[a-z]?$/i;
const isArrival = (m) => m && (m.type === 4 || m.type === 5 || m.type === 6) && !m.waypoint;
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/**
 * Décompose une manœuvre en éléments d'affichage.
 * Utilise les champs structurés s'ils existent (street, roadNumbers, exitNumber, signpostText, roundaboutExitNumber),
 * sinon les déduit de la phrase (TomTom ou Valhalla, en français).
 */
export function parseManeuver(m) {
  const out = { action: "", street: "", refs: [], toward: "", exit: "", rbExit: 0, side: "" };
  if (!m) return out;
  if (m.waypoint) { // étape intermédiaire (arrêt pour la pause)
    out.side = m.type === 5 ? "droite" : m.type === 6 ? "gauche" : "";
    out.action = "Étape" + (out.side ? ` sur ta ${out.side}` : "");
    out.street = m.viaName || "";
    return out;
  }
  let text = String(m.instruction || "").trim();
  if (isArrival(m)) {
    const side = m.type === 5 ? "droite" : m.type === 6 ? "gauche" : (text.match(/sur (?:votre|ta) (gauche|droite)/i) || [])[1] || "";
    out.action = "Arrivée" + (side ? ` sur ta ${side}` : "");
    out.side = side;
    text = text.split(/\.\s/)[0].replace(/^Vous (?:êtes arrivé|arrivez|arriverez)(?: à destination)?\s*(?:à|au|sur)?\s*/i, "");
    splitRoad(text, out);
    return applyStructured(m, out);
  }
  text = text.replace(/\.$/, "").replace(/’/g, "'");
  // « puis ... » éventuel (phrases combinées)
  text = text.split(/\s+puis\s+/i)[0];
  const tw = text.match(/\s+(?:vers|en direction de|direction)\s+(?!(?:la gauche|la droite|le nord|le sud|l'est|l'ouest)\b)(.+)$/i);
  if (tw) { out.toward = tw[1].trim(); text = text.slice(0, tw.index); }
  const ex = text.match(/sortie\s+(?:n°\s*)?(\d+[a-z]?)\b/i);
  if (ex) out.exit = ex[1];
  const rb = text.match(/prenez la (\S+) sortie/i);
  if (rb) out.rbExit = ORD[rb[1].toLowerCase()] || parseInt(rb[1], 10) || 0;

  let action = text, road = "";
  let mm;
  if ((mm = text.match(/^(Prenez l'autoroute|Prenez la voie rapide|Rejoignez l'autoroute)\s+(.+)$/i))) { action = mm[1]; road = mm[2]; }
  else if ((mm = text.match(/^(Suivez|Continuez sur|Restez sur|Empruntez|Partir de|Partez de|Quittez|Prenez)\s+(.+)$/i)) && !/^Prenez (la|le) /i.test(text)) { action = mm[1]; road = mm[2]; }
  else if ((mm = text.match(/^(.*?)\s+(?:sur|dans)\s+(.+)$/i))) { action = mm[1]; road = mm[2]; }
  else if ((mm = text.match(/^(.*?(?:gauche|droite|tout droit))\s+(?:à|vers)\s+(.+)$/i))) { action = mm[1]; road = mm[2]; }
  if (/^Part(ir|ez) de$/i.test(action)) action = "Départ";
  if (out.rbExit) action = `Au rond-point, ${out.rbExit === 1 ? "1re" : out.rbExit + "e"} sortie`;
  else if (out.exit) action = action.replace(/\s*sortie\s+(?:n°\s*)?\d+[a-z]?/i, " sortie").trim();
  out.action = cap(action.trim());
  splitRoad(road, out);
  return applyStructured(m, out);
}
function splitRoad(road, out) {
  if (!road) return;
  const parts = road.split("/").map((x) => x.trim().replace(/^(?:la|le|l')\s*(?=[A-Z]{1,2}\s?\d)/i, "")).filter(Boolean);
  out.refs = parts.filter((x) => REF.test(x)).map((x) => x.replace(/\s/g, "").toUpperCase().replace(/([A-Z]+\d+)([A-Z])$/, (a, b, c) => b + c.toLowerCase()));
  out.street = parts.filter((x) => !REF.test(x)).join(" / ");
}
function applyStructured(m, out) {
  if (m.street) out.street = m.street;
  if (Array.isArray(m.roadNumbers) && m.roadNumbers.length) out.refs = m.roadNumbers.slice();
  if (m.exitNumber) out.exit = String(m.exitNumber);
  if (m.signpostText) out.toward = m.signpostText;
  if (m.roundaboutExitNumber) out.rbExit = m.roundaboutExitNumber;
  return out;
}

/** Cartouches de route à la française : A/N rouge, D jaune, E vert, M cyan */
export function shieldsHtml(refs, max = 2) {
  return refs.slice(0, max).map((r) => {
    const k = r[0].toUpperCase();
    const c = k === "A" || k === "N" || /^RN/i.test(r) ? "rn" : k === "D" || /^RD/i.test(r) ? "rd" : k === "E" ? "re" : k === "M" ? "rm" : "ro";
    return `<span class="shield ${c}">${esc(r)}</span>`;
  }).join("");
}
const distHtml = (d) => { const [n, u] = fmtDist(d).split(" "); return `${esc(n)}<small>${esc(u || "")}</small>`; };

function iconHtml(m, p) {
  return maneuverSvg(m.type) + (p.rbExit ? `<span class="rbn">${p.rbExit}</span>` : "");
}

/** Met à jour le bandeau. st = état renvoyé par Navigator.update ; ctx = { rerouting } */
export function renderBanner(st, ctx = {}) {
  const ban = $("banner");
  if (st.offRoute) {
    ban.dataset.state = "off";
    $("bIcon").innerHTML = I.reroute;
    $("bDist").innerHTML = ctx.sim ? "Hors trajet" : "Recalcul";
    $("bAction").textContent = ctx.rerouting ? "Calcul d'un nouvel itinéraire…" : "Tu as quitté l'itinéraire";
    $("bRoad").innerHTML = ""; $("bToward").hidden = true; $("bThen").hidden = true;
    return;
  }
  const m = st.man, p = parseManeuver(m);
  const arrival = isArrival(m);
  ban.dataset.state = arrival || m.waypoint ? "arrive" : st.dMan < 150 ? "now" : "";
  $("bIcon").innerHTML = iconHtml(m, p);
  $("bDist").innerHTML = distHtml(st.dMan);
  $("bAction").textContent = p.action || m.instruction || "";
  const road = (p.exit ? `<span class="exitno">Sortie ${esc(p.exit)}</span>` : "") + shieldsHtml(p.refs) + (p.street ? `<span class="sname">${esc(p.street)}</span>` : "");
  $("bRoad").innerHTML = road;
  $("bToward").hidden = !p.toward;
  if (p.toward) $("bToward").innerHTML = `${I.chevron}<span>${esc(p.toward.replace(/\s+[-–]\s+|\s*\/\s*/g, " · "))}</span>`;

  // manœuvre suivante si elle s'enchaîne (moins de 2 km après)
  const n = st.next, gap = (m.length || 0) * 1000;
  const showThen = !!n && !arrival && gap > 0 && gap < 2000;
  $("bThen").hidden = !showThen;
  if (showThen) {
    const q = parseManeuver(n);
    const label = isArrival(n) ? "Arrivée" : q.refs[0] || q.street || q.action;
    $("bThen").classList.toggle("soon", gap < 300);
    $("bThen").innerHTML = `<span class="tlbl">Puis</span><span class="tico">${iconHtml(n, q)}</span><span class="ttxt">${esc(label)}</span>${gap >= 300 ? `<span class="tdist">${fmtDist(gap)}</span>` : ""}`;
  }
}

/** Nom de la route sur laquelle on roule (affiché en bas de l'écran) */
export function currentRoadHtml(route, k) {
  const prev = route.maneuvers[Math.max(0, k - 1)];
  const p = parseManeuver(prev);
  if (!p.street && !p.refs.length) return "";
  return shieldsHtml(p.refs, 1) + (p.street ? `<span>${esc(p.street)}</span>` : "");
}
