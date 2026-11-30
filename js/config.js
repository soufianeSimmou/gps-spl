// Clé TomTom (trafic, incidents, itinéraire camion).
// Clé par défaut intégrée (choix du propriétaire de l'app : usage perso, offre gratuite sans carte bancaire).
// Une autre clé peut être collée dans « Mon véhicule » : elle est alors prioritaire (stockée sur le téléphone).
const STORE = "gpsspl-tomtom-key";
const DEFAULT_KEY = "LM7x1D8r855cv184vJ5ZRWJMePDrVWba";

export function tomtomKey() {
  return (localStorage.getItem(STORE) || "").trim() || DEFAULT_KEY;
}
export function setTomtomKey(k) {
  k = (k || "").trim();
  if (k && k !== DEFAULT_KEY) localStorage.setItem(STORE, k); else localStorage.removeItem(STORE);
}
