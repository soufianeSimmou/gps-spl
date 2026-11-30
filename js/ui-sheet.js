// Feuilles du bas : glisser la poignée pour fermer (fenêtres) ou replier / déplier (panneau principal).
// Sans bibliothèque : Pointer Events + transform, retour élastique si le geste est trop court.

const TAP = 6;

function track(handle, { onMove, onEnd, skip }) {
  let st = null;
  handle.addEventListener("pointerdown", (e) => {
    if (e.button > 0 || (skip && skip(e))) return;
    st = { y: e.clientY, t: performance.now(), id: e.pointerId, dy: 0 };
    try { handle.setPointerCapture(e.pointerId); } catch {}
  });
  handle.addEventListener("pointermove", (e) => {
    if (!st || e.pointerId !== st.id) return;
    st.dy = e.clientY - st.y;
    if (Math.abs(st.dy) > TAP) onMove(st.dy);
  });
  const end = (e) => {
    if (!st || e.pointerId !== st.id) return;
    const dt = Math.max(1, performance.now() - st.t);
    const r = { dy: st.dy, v: st.dy / dt, tap: Math.abs(st.dy) <= TAP && e.type === "pointerup" };
    st = null;
    onEnd(r);
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
}

const isButton = (e, handle) => { const b = e.target.closest("button,input,select,a,[data-nodrag]"); return b && b !== handle && handle.contains(b); };

/** Fenêtre (bottom sheet modale) : glisser vers le bas pour fermer */
export function dismissable(card, handles, onDismiss) {
  const set = (y, anim) => { card.style.transition = anim ? "transform .22s cubic-bezier(.2,.8,.2,1)" : "none"; card.style.transform = y ? `translateY(${y}px)` : ""; };
  for (const h of handles) {
    if (!h) continue;
    h.style.touchAction = "none";
    track(h, {
      skip: (e) => isButton(e, h),
      onMove: (dy) => set(dy > 0 ? dy : dy * 0.15, false),
      onEnd: ({ dy, v, tap }) => {
        if (tap) { set(0, false); return; }
        if (dy > 110 || (dy > 24 && v > 0.55)) {
          set(card.offsetHeight + 40, true);
          setTimeout(() => { onDismiss(); set(0, false); }, 210);
        } else set(0, true);
      },
    });
  }
}

/**
 * Panneau principal : deux états (déplié / replié).
 * opts.enabled() : le repli est-il possible maintenant ; opts.onChange(collapsed) ; opts.tapToggles
 */
export function collapsible(sheet, handles, opts) {
  const set = (y, anim) => { sheet.style.transition = anim ? "transform .24s cubic-bezier(.2,.8,.2,1)" : "none"; sheet.style.transform = y ? `translateY(${y}px)` : ""; };
  const api = {
    get collapsed() { return sheet.classList.contains("collapsed"); },
    setCollapsed(c) {
      if (c === api.collapsed) return;
      sheet.classList.toggle("collapsed", c);
      opts.onChange && opts.onChange(c);
    },
  };
  for (const h of handles) {
    if (!h) continue;
    h.style.touchAction = "none";
    track(h, {
      skip: (e) => isButton(e, h) || !opts.enabled(),
      onMove: (dy) => {
        // vers le bas : suit le doigt (déplié) ; vers le haut : léger élastique
        if (dy > 0) set(api.collapsed ? Math.min(30, dy * 0.25) : Math.min(dy, sheet.offsetHeight * 0.8), false);
        else set(Math.max(-40, dy * 0.3), false);
      },
      onEnd: ({ dy, v, tap }) => {
        set(0, true);
        if (tap) { if (opts.tapToggles === undefined || opts.tapToggles(h)) api.setCollapsed(!api.collapsed); return; }
        if (!api.collapsed && (dy > 60 || (dy > 20 && v > 0.45))) api.setCollapsed(true);
        else if (api.collapsed && (dy < -30 || (dy < -12 && v < -0.35))) api.setCollapsed(false);
      },
    });
  }
  return api;
}
