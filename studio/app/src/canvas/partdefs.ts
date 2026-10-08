// PartDef schema (P11, plan §2): every catalog part maps to a breadboard-art
// kind and, for resistors, the physical 4-band colour code its value paints.
// Pure + deterministic — the bands come from the value, never from a guess.
// SI prefixes are case-sensitive exactly like the solver (`M` mega vs `m` milli).

export type BreadKind =
  | 'resistor' | 'led' | 'electrolytic' | 'ceramic' | 'button'
  | 'supply' | 'gnd' | 'ic' | 'body';

// ── §3.15 resistor colour code (industry standard band colours) ─────────────

const BAND: Record<string, string> = {
  '0': '#2B2420', '1': '#7A4A21', '2': '#C2410C', '3': '#E08A2E',
  '4': '#E8C23A', '5': '#5A8A3C', '6': '#3C6EA8', '7': '#7A5AC2',
  '8': '#9A9A9A', '9': '#F5F0E8',
};
const GOLD = '#C9A227';
const SILVER = '#C0C0C0';

const OHM_RE = /^([\d.]+)\s*([kKmMrR]?)/;

/** Parse a resistor value into ohms — SI prefixes case-sensitive (`M` mega,
    `m` milli, `k`/`K` kilo, `R`/`r` = ×1). Returns NaN for junk. */
export function parseOhms(value: string | undefined): number {
  const m = OHM_RE.exec(String(value || '').trim());
  if (!m) return NaN;
  const n = parseFloat(m[1]);
  if (!isFinite(n)) return NaN;
  const mult: Record<string, number> = { '': 1, k: 1e3, K: 1e3, M: 1e6, m: 1e-3, r: 1, R: 1 };
  return n * (mult[m[2]] ?? 1);
}

/** The physical 4-band code for a resistance: two significant digits, a
    multiplier and gold tolerance. `330` → orange-orange-brown-gold;
    `150` → brown-green-brown-gold; `1k` → brown-black-red-gold. Junk → null
    (the plain body renders instead — never an invented code). */
export function resistorBands(value: string | undefined): string[] | null {
  const ohms = parseOhms(value);
  if (!isFinite(ohms) || ohms <= 0 || ohms >= 1e12) return null;
  let exp = Math.floor(Math.log10(ohms)) - 1;
  let sig = Math.round(ohms / Math.pow(10, exp));
  if (sig >= 100) { sig = Math.round(sig / 10); exp += 1; }   // rounding edge (999 → 100)
  const d1 = Math.floor(sig / 10);
  const d2 = sig % 10;
  const multColor = exp >= 0 ? BAND[String(exp)] : exp === -1 ? GOLD : SILVER;
  return [BAND[String(d1)], BAND[String(d2)], multColor, GOLD];
}

// ── §2 part kind for the breadboard art ─────────────────────────────────────

const SUPPLY_RE = /\b(dc|ac)\s+source\b|supply|battery|power rail|barrel/i;
const SUPPLY_TYPES = ['supply', 'voltage', 'vsource', 'vdc', 'power', 'rail', 'battery'];
const IC_RE = /cpu|mcu|arduino|esp|sensor|thermo|dht|display|screen|gauge|opamp|555|regulator|imu|accel/i;

export type KindInput = { type?: string; name?: string; value?: string };

/** Map a catalog part to its breadboard-art kind. Capacitors split by value:
    ≥1 µF reads as an electrolytic can, smaller as a ceramic disc. */
export function kindOf(c: KindInput): BreadKind {
  const t = String(c.type || '').toLowerCase();
  const n = String(c.name || '').toLowerCase();
  const v = String(c.value || '');
  if (t === 'ground' || t === 'gnd' || /^(gnd|ground|earth|0v)$/i.test(n)) return 'gnd';
  if (t === 'resistor' || t === 'resistance' || t === 'inductor') return 'resistor';
  if (t === 'led') return 'led';
  if (t === 'button' || t === 'switch' || /button|switch/.test(n)) return 'button';
  if (SUPPLY_TYPES.includes(t) || SUPPLY_RE.test(n)) return 'supply';
  if (t === 'capacitor' || t === 'capacitance') {
    const m = /^([\d.]+)\s*(µf|uf|nf|pf|f)/i.exec(v);
    if (m) {
      const scale: Record<string, number> = { µf: 1e-6, uf: 1e-6, nf: 1e-9, pf: 1e-12, f: 1 };
      const farads = parseFloat(m[1]) * (scale[m[2].toLowerCase()] ?? 1);
      if (farads >= 1e-6) return 'electrolytic';
      return 'ceramic';
    }
    return 'ceramic';
  }
  if (t === 'ic' || IC_RE.test(t) || IC_RE.test(n)) return 'ic';
  return 'body';
}

// ── §3.2 LED dome colour (shared with the schematic's bloom table) ──────────

export const LED_DOME: Array<{ re: RegExp; dome: string }> = [
  { re: /red|rgb/i, dome: '#E8483B' },
  { re: /orange|amber/i, dome: '#FF9500' },
  { re: /yellow/i, dome: '#FFC400' },
  { re: /green/i, dome: '#2EEA4F' },
  { re: /blue|cyan/i, dome: '#2F7BFF' },
  { re: /white|pink|uv|violet/i, dome: '#FFF4DC' },
];

/** The LED's physical dome colour from its value/name — red default. */
export function ledDomeColor(value: string | undefined, name: string): string {
  const hay = `${value || ''} ${name || ''}`;
  return (LED_DOME.find((c) => c.re.test(hay)) || LED_DOME[0]).dome;
}
