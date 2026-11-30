// Clé TomTom (trafic, incidents, itinéraire camion).
// Elle n'est PAS dans le code (le site est public) : l'utilisateur la colle dans « Mon véhicule »
// et elle reste enregistrée sur son téléphone uniquement.
const STORE = "gpsspl-tomtom-key";

export function tomtomKey() {
  return (localStorage.getItem(STORE) || "").trim();
}
export function setTomtomKey(k) {
  k = (k || "").trim();
  if (k) localStorage.setItem(STORE, k); else localStorage.removeItem(STORE);
}
