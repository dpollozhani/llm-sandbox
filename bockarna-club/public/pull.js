// Drag down to reload. An app opened from the home screen has no reload button of its own;
// a browser tab does, so nothing is added there.
const THRESHOLD = 90;

export function pullToRefresh(hasUnsaved) {
  if (!(navigator.standalone || matchMedia('(display-mode: standalone)').matches)) return;
  const hint = Object.assign(document.createElement('div'), { className: 'pull', hidden: true });
  document.body.append(hint);
  let start, distance = 0;

  const reset = () => { start = null; distance = 0; hint.hidden = true; };

  addEventListener('touchstart', (e) => {
    reset();
    // Not from a form field, which may scroll or select on a drag.
    if (e.touches.length === 1 && scrollY <= 0 && !e.target.closest('input, textarea, select')) start = e.touches[0];
  }, { passive: true });

  addEventListener('touchmove', (e) => {
    if (!start) return;
    const dx = e.touches[0].clientX - start.clientX;
    distance = e.touches[0].clientY - start.clientY;
    if (e.touches.length > 1 || Math.abs(dx) > Math.abs(distance)) return reset();
    hint.hidden = distance < 20;
    hint.textContent = distance < THRESHOLD ? '↓ Pull to refresh' : '↻ Release to refresh';
  }, { passive: true });

  addEventListener('touchend', () => {
    const pulled = distance >= THRESHOLD;
    reset();
    if (pulled && (!hasUnsaved() || confirm('Refresh and lose what you have typed?'))) location.reload();
  });
  addEventListener('touchcancel', reset);
}
