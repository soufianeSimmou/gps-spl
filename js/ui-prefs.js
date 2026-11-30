// Préférences d'affichage et de voix (stockées sur le téléphone).
const KEY = "gpsspl-prefs";
const DEF = { view: "3d", volume: 1 };

let data = (() => { try { return { ...DEF, ...JSON.parse(localStorage.getItem(KEY)) }; } catch { return { ...DEF }; } })();

export const prefs = {
  get(k) { return data[k]; },
  set(k, v) {
    data = { ...data, [k]: v };
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {}
  },
  /** Thème : "auto" (selon l'heure), "day" ou "night". Clé historique conservée. */
  get themeMode() { return localStorage.getItem("gpsspl-theme") || "auto"; },
  set themeMode(m) {
    if (m === "day" || m === "night") localStorage.setItem("gpsspl-theme", m);
    else localStorage.removeItem("gpsspl-theme");
  },
};

/* Volume de la voix : appliqué à chaque phrase prononcée, sans toucher au module de guidage. */
if ("speechSynthesis" in window) {
  try {
    const speak = speechSynthesis.speak.bind(speechSynthesis);
    speechSynthesis.speak = (u) => {
      try { u.volume = Math.max(0, Math.min(1, prefs.get("volume") ?? 1)); } catch {}
      return speak(u);
    };
  } catch {}
}
