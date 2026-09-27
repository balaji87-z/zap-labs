// ZAP-LABS landing preloader: fast cinematic boot that plays once, then
// hands off to the scroll journey. Emits `range:boot` progress (0..1) for
// the reactor wake-up and `range:ready` when the page unlocks. Reduced
// motion and missing markup resolve instantly — content never traps.
const REDUCED =
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

const LINES = [
  '> zap init --range',
  '> link uplink ............ OK',
  '> mount targets ........... OK',
  '> calibrate optics ........ OK',
];

const loader = document.getElementById('bootLoader');
const box = document.getElementById('bootLines');
const bar = document.getElementById('bootBar');
let finished = false;

function progress(p) {
  if (bar) bar.style.transform = `scaleX(${p})`;
  window.dispatchEvent(new CustomEvent('range:boot', { detail: { p } }));
}

function done() {
  if (finished) return;
  finished = true;
  progress(1);
  document.body.classList.remove('booting');
  document.body.classList.add('boot-done');
  window.dispatchEvent(new Event('range:ready'));
  setTimeout(() => loader?.remove(), 800);
}

if (!loader || !box) {
  done();
} else if (REDUCED) {
  done();
} else {
  document.body.classList.add('booting');
  let i = 0;
  progress(0.05);
  const step = () => {
    if (finished) return;
    if (i < LINES.length) {
      const div = document.createElement('div');
      div.textContent = LINES[i];
      box.appendChild(div);
      progress(0.05 + ((i + 1) / LINES.length) * 0.9);
      i += 1;
      setTimeout(step, 260);
    } else {
      setTimeout(done, 320);
    }
  };
  setTimeout(step, 200);
  setTimeout(done, 4000); // failsafe: never trap the visitor
}
