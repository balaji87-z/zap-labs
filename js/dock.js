/* =========================================
   ZAP-LABS DOCK — mouse proximity magnification.
   Navigation + notifications keep their existing SPA wiring
   (js/app-spa.js selectors were extended to .dock-item[data-page]);
   this file only owns the magnify effect.
   Respects reduced motion (no-op).
   ========================================= */
(function initZapLabsDock() {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

  const dock = document.getElementById('mainDock');
  if (!dock) return;

  const items = Array.from(dock.querySelectorAll('.dock-item'));
  if (!items.length) return;

  // Peak scale matches the React Bits config (base 50 -> magnified 70).
  var MAX_RATIO = 70 / 50;
  var MAX_DISTANCE = 120;

  var mouseX = null;
  var animationFrame = null;

  function baseSize() {
    var w = items[0] ? items[0].getBoundingClientRect().width : 50;
    return w > 0 ? w : 50;
  }

  function updateDock() {
    animationFrame = null;
    if (mouseX === null) return;
    var base = baseSize();
    items.forEach(function (item) {
      var rect = item.getBoundingClientRect();
      var centerX = rect.left + rect.width / 2;
      var distance = Math.abs(mouseX - centerX);
      if (distance > MAX_DISTANCE) {
        item.style.transform = 'translate3d(0, 0, 0) scale(1)';
        return;
      }
      var proximity = Math.max(0, 1 - distance / MAX_DISTANCE);
      var eased = proximity * proximity * (3 - 2 * proximity);
      var scale = 1 + (MAX_RATIO - 1) * eased;
      var lift = 8 * (base / 50) * eased;
      item.style.transform = 'translate3d(0, ' + -lift + 'px, 0) scale(' + scale + ')';
    });
  }

  dock.addEventListener('pointermove', function (event) {
    // Mouse-only: a touch pointermove (finger dragging or landing on a tap)
    // would lift/scale items mid-tap, moving the click target out from under
    // the finger and leaving magnified residue. Touch gets :active instead.
    // Empty pointerType (synthetic events) is treated as mouse.
    if (event.pointerType && event.pointerType !== 'mouse') return;
    mouseX = event.clientX;
    if (!animationFrame) animationFrame = requestAnimationFrame(updateDock);
  }, { passive: true });

  dock.addEventListener('pointerleave', function () {
    mouseX = null;
    items.forEach(function (item) {
      item.style.transform = 'translate3d(0, 0, 0) scale(1)';
    });
  });

  // Keyboard focus keeps a clear active state via CSS :focus-visible.
  items.forEach(function (item) {
    item.addEventListener('focus', function () { item.classList.add('keyboard-focus'); });
    item.addEventListener('blur', function () { item.classList.remove('keyboard-focus'); });
  });
})();
