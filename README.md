# GPS SPL

Web app GPS pour super poids lourds (iPhone, à installer depuis Safari → Partager → Sur l'écran d'accueil).

- Itinéraires calculés selon le gabarit du véhicule (hauteur, largeur, longueur, poids, charge à l'essieu, ADR) — moteur Valhalla (profil `truck`) sur données OpenStreetMap.
- Guidage vocal en français, recalcul automatique en cas d'écart, mode simulation pour tester sans rouler.
- Calque des restrictions PL (ponts bas, limitations de tonnage, interdictions PL / ADR) via Overpass.
- Recherche : Base Adresse Nationale + Photon. Carte : OpenFreeMap / MapLibre.

Les données OSM peuvent être incomplètes : la signalisation routière prime toujours.

Après une modification, augmenter `VERSION` dans `sw.js`.
