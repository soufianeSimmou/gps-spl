// Icônes de l'interface (traits arrondis, même épaisseur partout). Aucune image externe.
const s = (body, cls = "") => `<svg viewBox="0 0 24 24"${cls ? ` class="${cls}"` : ""} aria-hidden="true">${body}</svg>`;

export const I = {
  menu: s(`<path d="M4 7h16M4 12h16M4 17h16"/>`),
  back: s(`<path d="M15 5l-7 7 7 7"/>`),
  close: s(`<path d="M6 6l12 12M18 6L6 18"/>`),
  search: s(`<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>`),
  star: s(`<path d="M12 3.6l2.6 5.2 5.8.9-4.2 4 1 5.8L12 16.8l-5.2 2.7 1-5.8-4.2-4 5.8-.9z"/>`),
  starOn: s(`<path d="M12 3.6l2.6 5.2 5.8.9-4.2 4 1 5.8L12 16.8l-5.2 2.7 1-5.8-4.2-4 5.8-.9z"/>`, "filled"),
  home: s(`<path d="M3.5 11.2L12 4l8.5 7.2"/><path d="M5.8 9.6V20h12.4V9.6"/><path d="M10 20v-5.2h4V20"/>`),
  depot: s(`<path d="M2.8 9.2L12 4.2l9.2 5V20H2.8z"/><path d="M6.6 20v-6.6h10.8V20M6.6 16.7h10.8"/>`),
  clock: s(`<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>`),
  pin: s(`<path d="M12 21s6.2-5.5 6.2-10.6a6.2 6.2 0 0 0-12.4 0C5.8 15.5 12 21 12 21z"/><circle cx="12" cy="10.4" r="2.1"/>`),
  chevron: s(`<path d="M9.5 5.5L16 12l-6.5 6.5"/>`),
  chevronUp: s(`<path d="M5.5 15L12 8.5l6.5 6.5"/>`),
  truck: s(`<path d="M1.5 6.5h12v9h-12zM13.5 9.5h4.5l3 3.2v2.8h-7.5"/><circle cx="5.5" cy="17" r="1.8"/><circle cx="17" cy="17" r="1.8"/>`),
  route: s(`<circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8.2 18H15a3.5 3.5 0 0 0 0-7H9a3.5 3.5 0 0 1 0-7h6.8"/>`),
  voice: s(`<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>`),
  voiceOff: s(`<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9l5 6M22 9l-5 6"/>`),
  mapIco: s(`<path d="M9 4.2L3.2 6.6v13.2L9 17.4l6 2.4 5.8-2.4V4.2L15 6.6z"/><path d="M9 4.2v13.2M15 6.6v13.2"/>`),
  info: s(`<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.7v.2"/>`),
  trash: s(`<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/>`),
  edit: s(`<path d="M4.5 19.5l1-4.4L15.6 5a2.1 2.1 0 0 1 3 3L8.5 18.5z"/><path d="M13.5 7l3 3"/>`),
  locate: s(`<path d="M12 2.5l7 18.5-7-4-7 4z"/>`),
  check: s(`<circle cx="12" cy="12" r="9"/><path d="M8 12.4l2.8 2.8 5.4-5.6"/>`),
  tick: s(`<path d="M5 12.5l4.5 4.5L19 7.5"/>`),
  warn: s(`<path d="M12 3.6l9.4 16.4H2.6z"/><path d="M12 10v4.4M12 17.3v.2"/>`),
  noentry: s(`<circle cx="12" cy="12" r="9"/><path d="M7 12h10"/>`),
  flag: s(`<path d="M5.5 21V3.8M5.5 4.4h12l-2.2 4 2.2 4h-12"/>`),
  overview: s(`<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>`),
  list: s(`<path d="M9.5 6.5H20M9.5 12H20M9.5 17.5H20"/><path d="M4.5 6.5h.5M4.5 12h.5M4.5 17.5h.5"/>`),
  play: s(`<path d="M7.5 4.8v14.4L19 12z"/>`),
  refresh: s(`<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v5h-5"/>`),
  plus: s(`<path d="M12 5v14M5 12h14"/>`),
  moon: s(`<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>`),
  sun: s(`<circle cx="12" cy="12" r="4"/><path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.4 5.4l1.5 1.5M17.1 17.1l1.5 1.5M5.4 18.6l1.5-1.5M17.1 6.9l1.5-1.5"/>`),
  traffic: s(`<rect x="8" y="2.5" width="8" height="19" rx="3"/><circle cx="12" cy="7" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="17" r="1.4"/>`),
  restr: s(`<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/>`),
  copy: s(`<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.5"/><path d="M15.5 8.5V5.5A1.5 1.5 0 0 0 14 4H5.5A1.5 1.5 0 0 0 4 5.5V14a1.5 1.5 0 0 0 1.5 1.5h3"/>`),
  reroute: s(`<path d="M5 20V13a5 5 0 0 1 5-5h9"/><path d="M15.5 4.5L19 8l-3.5 3.5"/>`),
  stop: s(`<rect x="6" y="6" width="12" height="12" rx="2.5"/>`),
  gps: s(`<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="1.8"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/>`),
  // pauses : tasse (pause 45 min), lit (fin de journée), pompe (station), P (parking)
  cup: s(`<path d="M4.5 9.5h11.5v4.2a5.3 5.3 0 0 1-5.3 5.3h-.9a5.3 5.3 0 0 1-5.3-5.3z"/><path d="M16 11h1.4a2.4 2.4 0 0 1 0 4.8H16"/><path d="M8.3 3.8c-.8 1 .8 1.6 0 2.8M12.1 3.8c-.8 1 .8 1.6 0 2.8"/>`),
  bed: s(`<path d="M2.8 19V6.5M2.8 15.5h18.4V19"/><path d="M21.2 15.5v-3.3a2.7 2.7 0 0 0-2.7-2.7H10.6v6"/><circle cx="6.6" cy="11.6" r="1.9"/>`),
  fuel: s(`<path d="M4.8 20.5V5.6A1.6 1.6 0 0 1 6.4 4h6.2a1.6 1.6 0 0 1 1.6 1.6v14.9M3.4 20.5h12.2M7.4 8.2h4.4"/><path d="M14.2 11.2h1.6a1.6 1.6 0 0 1 1.6 1.6v3.8a1.5 1.5 0 0 0 3 0V9l-2.3-2.4"/>`),
  parking: s(`<rect x="4" y="4" width="16" height="16" rx="4.5"/><path d="M10 16.5v-9h2.7a2.6 2.6 0 0 1 0 5.2H10"/>`),
  // sortie d'autoroute : chaussée + bretelle qui s'échappe à droite
  exit: s(`<path d="M8 21V11.5C8 8 9.5 6 12.5 4.6"/><path d="M12.5 4.6L10 3.4M12.5 4.6l-.6 2.7"/><path d="M8 21v-4.2c0-2.6 2.2-4.2 5-4.2h5"/><path d="M15.6 10.2L18 12.6l-2.4 2.4"/>`),
};

/** Remplit tous les éléments [data-ico] de la page avec l'icône correspondante */
export function paintIcons(root = document) {
  root.querySelectorAll("[data-ico]").forEach((el) => { if (I[el.dataset.ico]) el.innerHTML = I[el.dataset.ico]; });
}
