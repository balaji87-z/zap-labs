/* Unit converter (P6 §7.5) — five categories, two-way live fields, factor
   chip readout, dBm handled as a power ratio (P = 1 mW · 10^(dBm/10)).
   Idempotent per Barba visit. */

const CATS = {
  length: { pairs: [['mm', 'mil']], units: { mm: 1, mil: 0.0254, 'µm': 0.001, in: 25.4 } },
  res: { pairs: [['Ω', 'kΩ'], ['kΩ', 'MΩ']], units: { 'Ω': 1, 'kΩ': 1e3, 'MΩ': 1e6 } },
  volt: { pairs: [['V', 'mV'], ['V', 'kV']], units: { V: 1, mV: 1e-3, kV: 1e3 } },
  curr: { pairs: [['A', 'mA'], ['mA', 'µA']], units: { A: 1, mA: 1e-3, 'µA': 1e-6 } },
  power: { pairs: [['W', 'mW'], ['mW', 'dBm']], units: { W: 1, mW: 1e-3 } },
};

function toBase(cat, unit, v) {
  if (cat === 'power' && unit === 'dBm') return Math.pow(10, v / 10) * 1e-3;  // → W
  return v * (CATS[cat].units[unit] ?? 1);
}
function fromBase(cat, unit, w) {
  if (cat === 'power' && unit === 'dBm') return 10 * Math.log10(w / 1e-3);
  return w / (CATS[cat].units[unit] ?? 1);
}
const fmt = (x) => {
  if (!Number.isFinite(x)) return '—';
  if (x !== 0 && (Math.abs(x) >= 1e6 || Math.abs(x) < 1e-4)) return x.toExponential(4);
  return String(+x.toPrecision(6));
};

export function init(container) {
  if (container.dataset.ucMounted) return;
  container.dataset.ucMounted = '1';
  const $ = (s) => container.querySelector(s);

  const state = { cat: 'length', a: 1, b: 39.3700787, editing: null };
  const aIn = $('#uc-a'); const bIn = $('#uc-b');
  const pairHost = $('#uc-pairs');

  const currentPair = () => {
    const cat = CATS[state.cat];
    const pairName = container.querySelector('[data-pair].active')?.dataset.pair || cat.pairs[0].join('→');
    const [ua, ub] = pairName.split('→');
    return { ua, ub, name: pairName };
  };

  function buildPairs() {
    const cat = CATS[state.cat];
    pairHost.innerHTML = cat.pairs.map((p, i) => `<button class="chip chip-filter${i === 0 ? ' active' : ''}" type="button" data-pair="${p[0]}→${p[1]}">${p[0]} ↔ ${p[1]}</button>`).join('');
    pairHost.querySelectorAll('[data-pair]').forEach((b) => b.addEventListener('click', () => {
      pairHost.querySelectorAll('[data-pair]').forEach((x) => x.classList.toggle('active', x === b));
      state.editing = null;
      syncUnits();
      render();
    }));
  }

  function syncUnits() {
    const { ua, ub } = currentPair();
    $('#uc-a-unit').textContent = ua;
    $('#uc-b-unit').textContent = ub;
    $('#uc-pair-label').textContent = `Pair (${state.cat === 'length' ? 'length' : state.cat === 'res' ? 'resistance' : state.cat})`;
  }

  function render() {
    const { ua, ub } = currentPair();
    // Recompute the non-edited side from the edited one (default: A drives).
    if (state.editing === 'b') {
      const w = toBase(state.cat, ub, state.b);
      const a = fromBase(state.cat, ua, w);
      $('#uc-chip-a').textContent = `A: ${fmt(a)} ${ua}`;
      $('#uc-chip-b').textContent = `B: ${fmt(state.b)} ${ub}`;
      $('#uc-result').textContent = `${fmt(state.b)} ${ub} = ${fmt(a)} ${ua}`;
      if (document.activeElement !== aIn) aIn.value = aIn.value === '' ? '' : String(+a.toPrecision(8));
    } else {
      const w = toBase(state.cat, ua, state.a);
      const b = fromBase(state.cat, ub, w);
      $('#uc-chip-a').textContent = `A: ${fmt(state.a)} ${ua}`;
      $('#uc-chip-b').textContent = `B: ${fmt(b)} ${ub}`;
      $('#uc-result').textContent = `${fmt(state.a)} ${ua} = ${fmt(b)} ${ub}`;
      if (document.activeElement !== bIn) bIn.value = String(+b.toPrecision(8));
    }
    // factor chip: how many ub per ua (dBm has no linear factor)
    const one = fromBase(state.cat, ub, toBase(state.cat, ua, 1));
    $('#uc-chip-f').textContent = state.cat === 'power' && (ua === 'dBm' || ub === 'dBm')
      ? 'P = 1 mW · 10^(dBm/10)'
      : `×${fmt(one)}`;
    $('#uc-lab').textContent = `${fmt(state.editing === 'b' ? fromBase(state.cat, ua, toBase(state.cat, ub, state.b)) : state.a)} ${ua}`;
    $('#uc-rab').textContent = `${fmt(state.editing === 'b' ? state.b : fromBase(state.cat, ub, toBase(state.cat, ua, state.a)))} ${ub}`;
    if (window.zsTrack) window.zsTrack('tool_calc', { tool: 'unit-converter', cat: state.cat });
  }

  aIn.addEventListener('input', () => { state.editing = 'a'; const v = parseFloat(aIn.value); if (Number.isFinite(v)) { state.a = v; render(); } });
  bIn.addEventListener('input', () => { state.editing = 'b'; const v = parseFloat(bIn.value); if (Number.isFinite(v)) { state.b = v; render(); } });

  container.querySelectorAll('[data-cat]').forEach((btn) => btn.addEventListener('click', () => {
    container.querySelectorAll('[data-cat]').forEach((x) => x.classList.toggle('active', x === btn));
    state.cat = btn.dataset.cat;
    state.editing = null;
    buildPairs(); syncUnits();
    // seed with 1 of the A unit
    state.a = 1;
    aIn.value = '1';
    render();
  }));

  $('#uc-copy').addEventListener('click', () => {
    const t = $('#uc-result').textContent;
    const btn = $('#uc-copy');
    const done = () => { btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = 'Copy result'; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done).catch(() => { btn.textContent = 'Select & copy manually'; });
    else btn.textContent = 'Select & copy manually';
  });

  buildPairs(); syncUnits(); render();
}
