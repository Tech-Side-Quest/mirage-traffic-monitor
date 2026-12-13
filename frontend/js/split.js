// Local presentation preference only; canvas keeps its source pixel dimensions.
export function bindSplit(body, divider, onResize) {
  const key = 'mirage.cameraShare';
  let preferred = 0.65;
  try {
    const saved = Number(localStorage.getItem(key));
    if (saved >= 0.5 && saved <= 0.75) preferred = saved;
  } catch { /* Storage may be disabled. Resizing still works. */ }
  const bounds = () => {
    const available = body.clientWidth - divider.offsetWidth;
    return [Math.max(0.5, 520 / available), Math.min(0.75, 1 - 400 / available)];
  };
  const apply = (value = preferred, persist = false) => {
    if (innerWidth < 980) return;
    const [min, max] = bounds();
    const share = Math.min(max, Math.max(min, value));
    body.style.setProperty('--camera-share', `${(body.clientWidth - divider.offsetWidth) * share}px`);
    divider.setAttribute('aria-valuemin', Math.round(min * 100));
    divider.setAttribute('aria-valuemax', Math.round(max * 100));
    divider.setAttribute('aria-valuenow', Math.round(share * 100));
    divider.setAttribute('aria-valuetext', `${Math.round(share * 100)}% camera, ${Math.round((1 - share) * 100)}% intelligence`);
    if (persist) {
      preferred = share;
      try { localStorage.setItem(key, String(share)); } catch { /* Optional preference. */ }
    }
    onResize?.();
  };
  divider.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    divider.focus();
    divider.setPointerCapture(e.pointerId);
    divider.classList.add('is-dragging');
    document.body.classList.add('is-resizing');
  });
  divider.addEventListener('pointermove', (e) => {
    if (!divider.hasPointerCapture(e.pointerId)) return;
    const r = body.getBoundingClientRect();
    apply((e.clientX - r.left - divider.offsetWidth / 2) / (r.width - divider.offsetWidth), true);
  });
  const finish = (e) => {
    if (divider.hasPointerCapture(e.pointerId)) divider.releasePointerCapture(e.pointerId);
    divider.classList.remove('is-dragging');
    document.body.classList.remove('is-resizing');
  };
  divider.addEventListener('pointerup', finish);
  divider.addEventListener('pointercancel', finish);
  divider.addEventListener('lostpointercapture', finish);
  divider.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const current = Number(divider.getAttribute('aria-valuenow')) / 100;
    apply(e.key === 'Home' ? 0.65 : e.key === 'End' ? bounds()[1] : current + (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 0.05 : 0.01), true);
  });
  divider.addEventListener('dblclick', () => apply(0.65, true));
  new ResizeObserver(() => apply()).observe(body);
  apply();
}
