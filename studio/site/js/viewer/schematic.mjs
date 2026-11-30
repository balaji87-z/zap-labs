/* ZapLabs Studio · schematic renderer core (P5c) — pure geometry, no DOM.
   ONE source of truth for three consumers:
     · site viewer   (studio/site/js/pages/project.js)  — full schematic
     · gallery thumbs(studio/site/js/pages/projects.js) — mini mode
     · editor canvas (studio/app CanvasStage, via schematic.d.ts) — parity
   Called with plain objects. World units: 10 units = 1 mm (app convention).
   Symbols live inside the app's PART_W×PART_H (92×44) bounding box so the
   editor's hit-tests/snapping stay byte-identical; the viewer reuses the same
   geometry for WYSIWYG. */

export const PART_W = 92;
export const PART_H = 44;

const SIDE_VEC = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };

/* ── symbol library ─────────────────────────────────────────────────────────
   paths: [{d, fill?}] in local coords centered on the component origin.
   pins:  known pin name/id → {x, y, side, id?, pos?, pol?}. Unknown pins
          auto-place (below).
            id  — the short label drawn beside the pin (A/K, +/−, VCC…);
                  omitted where a name would only add noise (a resistor's legs)
            pos — which way the label sits off the pin (defaults to side)
            pol — polarised pin: draw the polarity tick inside the body
   names: other names a design may use for a pin (lower case) → the pin. */
export const SYMBOLS = {
  resistor: {
    w: 76, h: 20,
    // IEEE zigzag — reads as a resistor at any zoom, unlike the IEC box that
    // every other two-pin part also resembles.
    paths: [
      { d: 'M-38,0 H-30 L-25,-7 L-17,7 L-9,-7 L-1,7 L7,-7 L15,7 L23,-7 L30,0 H38' },
    ],
    pins: {
      Pin1: { x: -38, y: 0, side: 'left', pos: 'bottom' },
      Pin2: { x: 38, y: 0, side: 'right', pos: 'bottom' },
    },
  },
  capacitor: {
    w: 68, h: 28,
    paths: [
      { d: 'M-30,0 H-6 M6,0 H30' },
      { d: 'M-6,-13 V13 M6,-13 V13' },
    ],
    pins: {
      Positive: { x: -30, y: 0, side: 'left', id: '+', pos: 'top', pol: true },
      Negative: { x: 30, y: 0, side: 'right', id: '−', pos: 'top', pol: true },
    },
  },
  led: {
    w: 56, h: 34,
    paths: [
      { d: 'M-26,0 H-8 M8,0 H26' },
      { d: 'M-8,-9 L8,0 L-8,9 Z', fill: true },
      { d: 'M8,-9 V9' },
      { d: 'M-3,-12 L3,-18 M3,-10 L9,-16' },
    ],
    pins: {
      Anode: { x: -26, y: 0, side: 'left', id: 'A', pos: 'top' },
      Cathode: { x: 26, y: 0, side: 'right', id: 'K', pos: 'top' },
    },
  },
  diode: {
    w: 76, h: 20,
    paths: [
      { d: 'M-38,0 H-8 M8,0 H38' },
      { d: 'M-8,-9 L8,0 L-8,9 Z', fill: true },
      { d: 'M8,-9 V9' },
    ],
    pins: {
      A: { x: -38, y: 0, side: 'left', id: 'A', pos: 'top' },
      K: { x: 38, y: 0, side: 'right', id: 'K', pos: 'top' },
    },
    // The names the solver and the footprints read as anode and cathode: a
    // diode wired Anode/Cathode like an LED, or Pin1/Pin2, keeps its ends.
    names: { a: 'A', anode: 'A', pin1: 'A', k: 'K', cathode: 'K', pin2: 'K' },
  },
  inductor: {
    w: 76, h: 20,
    // Four humps, the winding seen from the side.
    paths: [
      { d: 'M-38,0 H-28 a7,7 0 0 1 14,0 a7,7 0 0 1 14,0 a7,7 0 0 1 14,0 a7,7 0 0 1 14,0 H38' },
    ],
    pins: {
      1: { x: -38, y: 0, side: 'left', pos: 'bottom' },
      2: { x: 38, y: 0, side: 'right', pos: 'bottom' },
    },
    names: { pin1: '1', pin2: '2' },
  },
  // Bipolar transistors: base in from the left, collector up, emitter down.
  // The two differ only in the arrow on the emitter, so turning one into the
  // other moves no wire. The arrow shows conventional current: out of an NPN's
  // emitter, into a PNP's.
  npn: {
    w: 52, h: 40,
    paths: [
      { d: 'M-7,0 a15,15 0 1 0 30,0 a15,15 0 1 0 -30,0' },
      { d: 'M-26,0 H0 M0,-9 V9' },
      { d: 'M0,-4 L14,-12 V-20 M0,4 L14,12 V20' },
      { d: 'M14,12 L6.4,11.1 L9.4,5.9 Z', fill: true },
    ],
    pins: {
      B: { x: -26, y: 0, side: 'left', id: 'B', pos: 'top' },
      C: { x: 14, y: -20, side: 'top', id: 'C', pos: 'right' },
      E: { x: 14, y: 20, side: 'bottom', id: 'E', pos: 'right' },
    },
  },
  pnp: {
    w: 52, h: 40,
    paths: [
      { d: 'M-7,0 a15,15 0 1 0 30,0 a15,15 0 1 0 -30,0' },
      { d: 'M-26,0 H0 M0,-9 V9' },
      { d: 'M0,-4 L14,-12 V-20 M0,4 L14,12 V20' },
      { d: 'M1.7,5 L6.3,11.1 L9.3,5.9 Z', fill: true },
    ],
    pins: {
      B: { x: -26, y: 0, side: 'left', id: 'B', pos: 'top' },
      C: { x: 14, y: -20, side: 'top', id: 'C', pos: 'right' },
      E: { x: 14, y: 20, side: 'bottom', id: 'E', pos: 'right' },
    },
  },
  // MOSFETs: the gate plate on the left, apart from the channel it controls;
  // drain up, source down, on the places a bipolar transistor's collector and
  // emitter have. The two differ only in the arrow on the source, which shows
  // conventional current: out of an N-channel's source, into a P-channel's.
  nmos: {
    w: 52, h: 40,
    paths: [
      { d: 'M-26,0 H-6 M-6,-9 V9' },
      { d: 'M0,-12 V12' },
      { d: 'M0,-8 H14 V-20 M0,8 H14 V20' },
      { d: 'M12,8 L5,5 L5,11 Z', fill: true },
    ],
    pins: {
      G: { x: -26, y: 0, side: 'left', id: 'G', pos: 'top' },
      D: { x: 14, y: -20, side: 'top', id: 'D', pos: 'right' },
      S: { x: 14, y: 20, side: 'bottom', id: 'S', pos: 'right' },
    },
  },
  pmos: {
    w: 52, h: 40,
    paths: [
      { d: 'M-26,0 H-6 M-6,-9 V9' },
      { d: 'M0,-12 V12' },
      { d: 'M0,-8 H14 V-20 M0,8 H14 V20' },
      { d: 'M2,8 L9,5 L9,11 Z', fill: true },
    ],
    pins: {
      G: { x: -26, y: 0, side: 'left', id: 'G', pos: 'top' },
      D: { x: 14, y: -20, side: 'top', id: 'D', pos: 'right' },
      S: { x: 14, y: 20, side: 'bottom', id: 'S', pos: 'right' },
    },
  },
  // Op-amp: the triangle points at its output. The inverting input is the
  // upper one, as in most schematics; the − and + inside the triangle are
  // strokes, so the two inputs can be told apart where no pin name is drawn.
  // The supplies enter through the sloping sides, V+ from above and V- from
  // below.
  opamp: {
    w: 76, h: 44,
    paths: [
      { d: 'M-20,-20 V20 L20,0 Z' },
      { d: 'M-38,-10 H-20 M-38,10 H-20 M20,0 H38' },
      { d: 'M-16,-10 H-10 M-16,10 H-10 M-13,7 V13' },
      { d: 'M0,-22 V-10 M0,22 V10' },
    ],
    pins: {
      'IN-': { x: -38, y: -10, side: 'left' },
      'IN+': { x: -38, y: 10, side: 'left' },
      OUT: { x: 38, y: 0, side: 'right' },
      'V+': { x: 0, y: -22, side: 'top', id: 'V+', pos: 'right' },
      'V-': { x: 0, y: 22, side: 'bottom', id: 'V−', pos: 'right' },
    },
  },
  power: {
    w: 36, h: 44,
    paths: [
      { d: 'M0,0 V18' },
      { d: 'M0,-18 V-6', },
      { d: 'M-7,-11 L0,-18 L7,-11' },
    ],
    pins: { VCC: { x: 0, y: 18, side: 'bottom', id: 'VCC', pos: 'right' } },
  },
  ground: {
    w: 36, h: 40,
    paths: [
      { d: 'M0,-16 V-2' },
      { d: 'M-12,-2 H12 M-7,4 H7 M-3,10 H3' },
    ],
    pins: { GND: { x: 0, y: -16, side: 'top', id: 'GND', pos: 'right' } },
  },
  thermo: {
    w: 48, h: 42,
    paths: [
      { d: 'M-16,-15 H16 V15 H-16 Z' },
      { d: 'M-9,5 q4.5,-9 9,0 q4.5,9 9,0' },
    ],
    pins: {
      VCC: { x: -15, y: 21, side: 'bottom', id: 'VCC', pos: 'left' },
      DATA: { x: -5, y: 21, side: 'bottom', id: 'DATA', pos: 'bottom' },
      NC: { x: 5, y: 21, side: 'bottom', id: 'NC', pos: 'bottom' },
      GND: { x: 15, y: 21, side: 'bottom', id: 'GND', pos: 'right' },
    },
  },
  gauge: {
    w: 56, h: 40,
    paths: [
      { d: 'M-20,-15 H20 V15 H-20 Z' },
      { d: 'M-11,6 L-4,-5 L3,3 L11,-6' },
    ],
    pins: {
      VCC: { x: -27, y: 7, side: 'left', id: 'VCC', pos: 'left' },
      GND: { x: -27, y: -7, side: 'left', id: 'GND', pos: 'left' },
      SCL: { x: 27, y: 7, side: 'right', id: 'SCL', pos: 'right' },
      SDA: { x: 27, y: -7, side: 'right', id: 'SDA', pos: 'right' },
    },
  },
  display: {
    w: 58, h: 38,
    paths: [
      { d: 'M-22,-15 H22 V15 H-22 Z' },
      { d: 'M-14,-6 H14 M-14,0 H14 M-14,6 H7' },
    ],
    pins: {
      GND: { x: -27, y: 8, side: 'left', id: 'GND', pos: 'left' },
      VCC: { x: -27, y: -8, side: 'left', id: 'VCC', pos: 'left' },
      SCL: { x: 27, y: 8, side: 'right', id: 'SCL', pos: 'right' },
      SDA: { x: 27, y: -8, side: 'right', id: 'SDA', pos: 'right' },
    },
  },
  cpu: {
    w: 84, h: 44,
    // Pin columns are derived from the pin SET (power-ish → left, IO → right).
    paths: [
      { d: 'M-36,-20 H36 V20 H-36 Z' },
      { d: 'M-28,-12 H-6 M6,-12 H28 M-28,-4 H6 M6,-4 H28 M-28,6 H28 M-28,14 H-6' },
    ],
    pins: {
      VCC: { x: -42, y: 8, side: 'left', id: 'VCC', pos: 'left' },
      GND: { x: -42, y: 0, side: 'left', id: 'GND', pos: 'left' },
    },
    pinLayout: 'cpu',
  },
  button: {
    w: 68, h: 40,
    paths: [
      { d: 'M-30,-10 H-18 M-30,10 H-18 M18,-10 H30 M18,10 H30' },
      { d: 'M-18,-14 V14 M18,-14 V14' },
      { d: 'M-20,-2 L14,-12' },
    ],
    pins: {
      Pin1: { x: -30, y: -10, side: 'left', id: '1', pos: 'left' },
      Pin3: { x: -30, y: 10, side: 'left', id: '3', pos: 'left' },
      Pin2: { x: 30, y: -10, side: 'right', id: '2', pos: 'right' },
      Pin4: { x: 30, y: 10, side: 'right', id: '4', pos: 'right' },
    },
  },
  speaker: {
    w: 60, h: 44,
    paths: [
      { d: 'M-26,0 H-18 M8,-22 V22' },
      { d: 'M-18,-12 H-8 L8,-22 V22 L-8,12 H-18 Z' },
      { d: 'M14,-8 a9 9 0 0 1 0 16 M20,-14 a16 16 0 0 1 0 28' },
    ],
    pins: {
      Positive: { x: -26, y: 0, side: 'left', id: '+', pos: 'top', pol: true },
      Negative: { x: 26, y: -7, side: 'right', id: '−', pos: 'top', pol: true },
    },
  },
  dial: {
    w: 56, h: 44,
    paths: [
      { d: 'M-16,-12 H16 V12 H-16 Z' },
      { d: 'M-9,-6 L7,8 M7,8 h-6 M7,8 v-6' },
    ],
    pins: {
      Pin1: { x: -24, y: 0, side: 'left', id: '1', pos: 'left' },
      Wiper: { x: 24, y: 0, side: 'right', id: 'W', pos: 'right' },
      Pin3: { x: 0, y: 17, side: 'bottom', id: '3', pos: 'bottom' },
    },
  },
  generic: {
    w: 64, h: 40,
    paths: [
      { d: 'M-28,-17 H28 V17 H-28 Z' },
      { d: 'M-28,-8 H-14 M-28,8 H-14 M14,-8 H28 M14,8 H28' },
    ],
    pins: {},
    pinLayout: 'cpu',
  },
};

// A bipolar transistor's polarity, said in words or by a part number.
const PNP_RE = /pnp|2n3906|bc557|bc327/;
const NPN_RE = /npn|2n2222|2n3904|bc547|bc337/;
// A MOSFET's channel, said the same two ways. "MOSFET" alone says neither,
// and a channel alone ("N-channel") does not say MOSFET: a JFET has one too.
const PMOS_RE = /\bp-?mos|bs250|irf9540|ao3401/;
const NMOS_RE = /\bn-?mos|2n7000|2n7002|bs170|irlz44n|irf540/;
const MOSFET_RE = /mosfet/;
const P_CHANNEL_RE = /\bp[- ]?ch(an(nel)?)?\b/;
const N_CHANNEL_RE = /\bn[- ]?ch(an(nel)?)?\b/;
// "Transistor" or "BJT" alone says no polarity. A JFET, an IGBT and a
// phototransistor are transistors too, and none of them has a symbol here.
const OTHER_TRANSISTOR_RE = /\bj?fet\b|igbt|photo|\b[np][- ]?ch(an(nel)?)?\b/;
const BJT_RE = new RegExp(`^(?!.*(${OTHER_TRANSISTOR_RE.source})).*(\\btransistor|\\bbjt\\b)`);

// Where a part may say more than its type does: its name, then its value,
// which is where a part number usually is.
const hintsOf = (comp) => ['symbol', 'type', 'name', 'value'].map((key) => String((comp && comp[key]) || '').toLowerCase());

/** Which MOSFET a part is when its type or name says only "MOSFET". With no
    hint it is an N-channel one. */
function mosfetOf(comp) {
  for (const text of hintsOf(comp)) {
    if (PMOS_RE.test(text) || P_CHANNEL_RE.test(text)) return 'pmos';
    if (NMOS_RE.test(text) || N_CHANNEL_RE.test(text)) return 'nmos';
  }
  return 'nmos';
}

/** Which transistor a part is when its type or name says only "transistor":
    a polarity or a part number makes it that one, a MOSFET is drawn as one,
    and a transistor of a kind with no symbol here keeps the box. With no
    hint it is an NPN. */
function transistorOf(comp) {
  const texts = hintsOf(comp);
  for (const text of texts) {
    if (PNP_RE.test(text)) return 'pnp';
    if (NPN_RE.test(text)) return 'npn';
    if (PMOS_RE.test(text) || NMOS_RE.test(text) || MOSFET_RE.test(text)) return mosfetOf(comp);
  }
  return texts.some((text) => OTHER_TRANSISTOR_RE.test(text)) ? 'generic' : 'npn';
}

// An op-amp, said in words or by a part number; a comparator has the same
// pins and the same triangle. A longer number is another part, and the logic
// chip that compares two numbers is a comparator by name only.
const OPAMP_RE = /^(?!.*(digital|magnitude)[- ]?comparator).*((^|[^a-z])op[- _]?amp|operational[- ]amplifier|comparator|(lm358|lm324|tl072|tl081|mcp6002|lm393)(?!\d))/;

const SYMBOL_ALIASES = [
  [/^(gnd|ground|earth|vss)$/, 'ground'],
  [/^(vcc|vdd|power|supply|5v|3v3|3\.3v|12v|vin|battery-holder|lipo|battery)$/, 'power'],
  [/esp32|esp8266|arduino|rp2040|stm32|mcu|microcontroller|cpu|dev-?board/, 'cpu'],
  // Ahead of 'thermo': an LM358 is not an LM35.
  [OPAMP_RE, 'opamp'],
  [/dht|thermo|temperature|temp-|lm35|ds18|aht|sht|^dht\d/, 'thermo'],
  [/bmp|bme|gauge|pressure|baro/, 'gauge'],
  [/oled|lcd|display|screen/, 'display'],
  [/^led|rgb/, 'led'],
  [/resistor|^res-|-res$/, 'resistor'],
  [/capacitor|^cap-|-cap$/, 'capacitor'],
  // Ahead of 'button' (a 1N4148 is a "switching diode") and of 'dial' (a
  // "radial inductor"). An LED is a diode by name only: one that the 'led'
  // rule above did not take is never drawn as a plain diode.
  [/^(?!.*(\bleds?\b|light[- ]?emitting)).*(diode|zener|schottky|\b1n\d{4})/, 'diode'],
  [/inductor|^(inductance|coil)$/, 'inductor'],
  // Ahead of 'button': a "switching transistor" is a transistor. An id that
  // is a function reads the rest of the part.
  [PMOS_RE, 'pmos'],
  [NMOS_RE, 'nmos'],
  [MOSFET_RE, mosfetOf],
  [PNP_RE, 'pnp'],
  [NPN_RE, 'npn'],
  [BJT_RE, transistorOf],
  [/button|switch|tact/, 'button'],
  [/buzzer|speaker|beeper|piezo/, 'speaker'],
  [/potentiometer|trimmer|dial/, 'dial'],
];

function aliasOf(text, comp) {
  for (const [re, id] of SYMBOL_ALIASES) if (re.test(text)) return typeof id === 'function' ? id(comp) : id;
  return 'generic';
}

/** Map a component (type and/or symbol field, then its name) to a symbol id.
    Catalog parts often land typed 'generic' with the real identity in the
    name ("Potentiometer", "5V") — the name is the fallback so they still
    draw as what they are instead of an anonymous box. */
export function symbolFor(comp) {
  const raw = String((comp && (comp.symbol || comp.type)) || '').toLowerCase().trim();
  if (raw && raw !== 'generic') {
    if (SYMBOLS[raw]) return raw;
    const id = aliasOf(raw, comp);
    if (id !== 'generic') return id;
  }
  const name = String((comp && comp.name) || '').toLowerCase().trim();
  if (name && name !== raw) {
    if (SYMBOLS[name] && name !== 'generic') return name;
    return aliasOf(name, comp);
  }
  return 'generic';
}

// Reference designators. A part drawn as a transistor or a MOSFET is a Q
// whatever its name goes on to say; the rest go by a word in the type or the
// name, and a part that matches none is a U. The app and the read-only
// project page both number by this, so one board has one set of designators.
const Q_SYMBOLS = new Set(['npn', 'pnp', 'nmos', 'pmos']);
const REF_PREFIX = [
  [/resistor/i, 'R'],
  [/capacitor/i, 'C'],
  [/inductor/i, 'L'],
  [/diode|led/i, 'D'],
  [/supply|regulator|battery/i, 'V'],
  [/gnd/i, 'GND'],
  // A transistor of a kind with no symbol here (a JFET, an IGBT) is a Q too.
  [/transistor|mosfet|\bj?fet\b|\bigbt\b/i, 'Q'],
];
export function refPrefix(comp) {
  if (Q_SYMBOLS.has(symbolFor(comp))) return 'Q';
  const hay = `${(comp && comp.type) || ''} ${(comp && comp.name) || ''}`;
  for (const [re, p] of REF_PREFIX) if (re.test(hay)) return p;
  return 'U';
}

/* ── pin placement ───────────────────────────────────────────────────────────
   Known names come from the symbol def; everything else auto-places
   deterministically: 'cpu' layout spreads IO down the right edge and power
   down the left; other symbols cycle right/left edges. */
const POWER_RE = /^(vcc|vdd|vin|3v3|3\.3v|5v|bat|vbatt|gnd|vss|ground)$/i;

const pinCache = new Map(); // symbolId + '|' + sorted names → pins map

/** Which of the symbol's own pins a net's name means: the name itself, a
    bare number as PinN, or one of the def's other names for the pin. */
function knownPin(def, name) {
  const numbered = name.replace(/^\d+$/, 'Pin$&');
  if (def.pins[name]) return name;
  if (def.pins[numbered]) return numbered;
  const other = def.names && (def.names[name.toLowerCase()] || def.names[numbered.toLowerCase()]);
  return other && def.pins[other] ? other : undefined;
}

export function pinLayout(symbolId, pinNames) {
  const def = SYMBOLS[symbolId] || SYMBOLS.generic;
  const names = [...new Set((pinNames || []).filter(Boolean).map(String))].sort();
  const key = symbolId + '|' + names.join(',');
  if (pinCache.has(key)) return pinCache.get(key);
  // Curated def pins always render (a DHT reads as a DHT even with 2 wires);
  // auto pins appear only when a net names them.
  const out = {};
  for (const [n, p] of Object.entries(def.pins)) out[n] = { ...p };
  const auto = [];
  for (const n of names) {
    const known = knownPin(def, n);
    if (known === undefined) { auto.push(n); continue; }
    out[n] = { ...def.pins[known] };
    // A pin wired under another of its names is one pin: it is drawn once,
    // under the name the net uses.
    if (def.names && known !== n && !names.includes(known)) delete out[known];
  }
  if (auto.length) {
    if (def.pinLayout === 'cpu') {
      const power = auto.filter((n) => POWER_RE.test(n));
      const io = auto.filter((n) => !POWER_RE.test(n));
      const place = (list, side) => {
        const x = side === 'left' ? -42 : 42;
        const y0 = -16; const span = 32;
        list.forEach((n, i) => {
          const y = list.length === 1 ? 0 : y0 + (span * i) / (list.length - 1);
          const taken = Object.values(out).some((p) => p.side === side && Math.abs(p.y - y) < 3);
          out[n] = { x, y: taken ? y + 4 : y, side, pos: side };
        });
      };
      place(power, 'left');
      place(io, 'right');
    } else {
      const y0 = Math.min(20, (def.h || 40) / 2 + 2);
      auto.forEach((n, i) => {
        const side = i % 2 === 0 ? 'right' : 'left';
        const row = Math.floor(i / 2);
        const y = (row % 2 === 0 ? -1 : 1) * (y0 - row * 6);
        out[n] = { x: side === 'left' ? -(def.w || 64) / 2 : (def.w || 64) / 2, y, side, pos: side };
      });
    }
  }
  pinCache.set(key, out);
  return out;
}

/** Local pin point for a component instance ({type|symbol, pins?}).
    Pass the FULL pin-name list seen for that component (built from the
    design's net connections) so auto-placed pins land consistently. */
export function pinLocal(comp, pinId, catalogPins) {
  const id = symbolFor(comp);
  const names = (comp && comp.pins) || catalogPins || [];
  const map = pinLayout(id, names);
  if (map[pinId]) return map[pinId];
  // Pin id might be a raw index/name not in the list — place ad hoc.
  const one = pinLayout(id, [...names, pinId]);
  return one[pinId];
}

const rad = (deg) => (Number(deg) || 0) * Math.PI / 180;

/** World point of a pin: rotate the local anchor around the component origin. */
export function pinWorld(comp, pinId, catalogPins) {
  const p = pinLocal(comp, pinId, catalogPins);
  if (!p) return null;
  const a = rad(comp && comp.rotation);
  const cos = Math.cos(a); const sin = Math.sin(a);
  const x = p.x * cos - p.y * sin;
  const y = p.x * sin + p.y * cos;
  const v = SIDE_VEC[p.side] || [0, 0];
  const sv = {
    x: v[0] * cos - v[1] * sin,
    y: v[0] * sin + v[1] * cos,
  };
  // Side label after rotation (nearest of the four — routers only need a hint).
  let side = p.side;
  if (Math.abs(sv.x) >= Math.abs(sv.y)) side = sv.x >= 0 ? 'right' : 'left';
  else side = sv.y >= 0 ? 'bottom' : 'top';
  return { x: Number(comp.x || 0) + x, y: Number(comp.y || 0) + y, side };
}

/* ── routing ─────────────────────────────────────────────────────────────────
   Pin-to-pin copper: leave along the pin's side, then a Manhattan run with a
   mid elbow, then into the target. roundedPath() turns any polyline into a
   path with quadratic corner fillets — the "curved and bent" trace look. */
const dedupe = (pts) => {
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || Math.abs(last.x - p.x) > 0.01 || Math.abs(last.y - p.y) > 0.01) out.push(p);
  }
  return out;
};

export function routePair(a, b, stub = 16) {
  const va = SIDE_VEC[a.side] || [0, 0];
  const vb = SIDE_VEC[b.side] || [0, 0];
  const p1 = { x: a.x + va[0] * stub, y: a.y + va[1] * stub };
  const p2 = { x: b.x + vb[0] * stub, y: b.y + vb[1] * stub };
  const dx = p2.x - p1.x; const dy = p2.y - p1.y;
  let mids = [];
  if (Math.abs(dx) > 1 && Math.abs(dy) > 1) {
    if (Math.abs(dx) >= Math.abs(dy)) {
      const mx = (p1.x + p2.x) / 2;
      mids = [{ x: mx, y: p1.y }, { x: mx, y: p2.y }];
    } else {
      const my = (p1.y + p2.y) / 2;
      mids = [{ x: p1.x, y: my }, { x: p2.x, y: my }];
    }
  }
  // Strip side hints — path points are plain {x,y}.
  return dedupe([a, p1, ...mids, p2, b].map(({ x, y }) => ({ x, y })));
}

const round2 = (n) => Math.round(n * 100) / 100;

export function roundedPath(points, r = 7) {
  const pts = dedupe((points || []).map((p) => ({ x: Number(p.x) || 0, y: Number(p.y) || 0 })));
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M${round2(pts[0].x)},${round2(pts[0].y)}`;
  if (pts.length === 2) return `M${round2(pts[0].x)},${round2(pts[0].y)} L${round2(pts[1].x)},${round2(pts[1].y)}`;
  let d = `M${round2(pts[0].x)},${round2(pts[0].y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i]; const prev = pts[i - 1]; const next = pts[i + 1];
    const l1 = Math.hypot(p.x - prev.x, p.y - prev.y);
    const l2 = Math.hypot(next.x - p.x, next.y - p.y);
    const rr = Math.max(0, Math.min(r, l1 / 2.2, l2 / 2.2));
    if (rr < 0.5) { d += ` L${round2(p.x)},${round2(p.y)}`; continue; }
    const a = { x: p.x + (prev.x - p.x) * (rr / l1), y: p.y + (prev.y - p.y) * (rr / l1) };
    const b = { x: p.x + (next.x - p.x) * (rr / l2), y: p.y + (next.y - p.y) * (rr / l2) };
    d += ` L${round2(a.x)},${round2(a.y)} Q${round2(p.x)},${round2(p.y)} ${round2(b.x)},${round2(b.y)}`;
  }
  const end = pts[pts.length - 1];
  d += ` L${round2(end.x)},${round2(end.y)}`;
  return d;
}

/** Route a whole net through its pin points (sorted deterministically).
    Returns { d, junctions, pts } — one path + junction dots + the chain. */
export function routeNet(pins, stub = 16, radius = 7) {
  const pts = (pins || []).filter(Boolean).slice().sort((a, b) => (a.x - b.x) || (a.y - b.y));
  if (pts.length < 2) return { d: '', junctions: [], pts: [] };
  if (pts.length === 2) {
    const chain = routePair(pts[0], pts[1], stub);
    return { d: roundedPath(chain, radius), junctions: [], pts: chain };
  }
  let d = '';
  const junctions = [];
  const chain = [];
  for (let i = 1; i < pts.length; i++) {
    const sub = routePair(pts[i - 1], pts[i], stub);
    d = i === 1 ? roundedPath(sub, radius) : d + roundedPath(sub, radius).replace(/^M/, 'L');
    chain.push(...(i === 1 ? sub : sub.slice(1)));
    if (i < pts.length - 1) junctions.push({ x: pts[i].x, y: pts[i].y });
  }
  return { d, junctions, pts: chain };
}

/** Stored wire tool output: flat number array [x1,y1,x2,y2,…] → path. */
export function wirePath(flat, radius = 7) {
  const arr = Array.isArray(flat) ? flat : [];
  const pts = [];
  for (let i = 0; i + 1 < arr.length; i += 2) pts.push({ x: arr[i], y: arr[i + 1] });
  return roundedPath(pts, radius);
}

const crPoint = (p0, p1, p2, p3, t) => {
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    x: 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
    y: 0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
  };
};

/** User wires as a physical strand: a Catmull-Rom spline through the bend
    points — droops and hangs between handles like real hookup wire instead
    of snapping to Manhattan corners. Endpoint tangents come from the first
    interior segment so pins leave along the same direction the wire runs.
    Falls back to the plain rounded path for 2-point wires (a straight span
    needs no sag). Returns { d, pts } — pts is the densified polyline so hit
    tests and measurement can follow the visible curve. */
export function wireSplinePath(flat, radius = 7, samplesPerSpan = 12) {
  const arr = Array.isArray(flat) ? flat : [];
  const pts = [];
  for (let i = 0; i + 1 < arr.length; i += 2) pts.push({ x: arr[i], y: arr[i + 1] });
  if (pts.length < 3) return { d: roundedPath(pts, radius), pts: dedupe(pts) };
  let d = `M${round2(pts[0].x)},${round2(pts[0].y)}`;
  const dense = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const p0 = i === 1 ? pts[0] : pts[i - 2];
    const p1 = pts[i - 1];
    const p2 = pts[i];
    const p3 = i === pts.length - 1 ? pts[pts.length - 1] : pts[i + 1];
    for (let s = 1; s <= samplesPerSpan; s++) {
      const q = crPoint(p0, p1, p2, p3, s / samplesPerSpan);
      d += ` L${round2(q.x)},${round2(q.y)}`;
      dense.push(q);
    }
  }
  return { d, pts: dedupe(dense) };
}

/* ── net colours ─────────────────────────────────────────────────────────────
   Rails read by colour the way they do on a bench: ground dark, supply red,
   3V3 blue. A net's own `color` always wins; anything unrecognised returns
   null so the caller keeps its default copper stroke. Values are CSS custom
   properties with literal fallbacks, so themes can restyle them. */
export const NET_COLOURS = {
  gnd: 'var(--net-gnd, #1b1b1b)',
  vcc: 'var(--net-vcc, #b3372f)',
  vdd: 'var(--net-vdd, #b3372f)',
  '3v3': 'var(--net-33, #2f6fb3)',
  '3.3v': 'var(--net-33, #2f6fb3)',
  '5v': 'var(--net-vcc, #b3372f)',
  vin: 'var(--net-vin, #8a5a2f)',
  aref: 'var(--net-aref, #7a4fb3)',
};

export function netColour(net) {
  if (!net) return null;
  if (net.color) return net.color;
  const name = String(net.name || net.id || '').toLowerCase().trim();
  if (!name) return null;
  if (NET_COLOURS[name]) return NET_COLOURS[name];
  if (/^gnd|ground|vss|^earth$/.test(name)) return NET_COLOURS.gnd;
  if (/^vcc|^vdd|^5v|\+5|power|^supply$/.test(name)) return NET_COLOURS.vcc;
  if (/^3\.?3v|^3v3/.test(name)) return NET_COLOURS['3v3'];
  if (/^vin|^vbatt|^bat/.test(name)) return NET_COLOURS.vin;
  if (/^aref/.test(name)) return NET_COLOURS.aref;
  return null;
}

/** Short pin lead from the anchor toward the body (visual stub with dot). */
export function pinLead(anchor, len = 6) {
  const v = SIDE_VEC[anchor.side] || [0, 0];
  return { x1: anchor.x, y1: anchor.y, x2: anchor.x + v[0] * len, y2: anchor.y + v[1] * len };
}

/** Fit scale so a symbol's natural size lands inside a mini box. */
export function miniScale(symbolId, box = 26) {
  const def = SYMBOLS[symbolId] || SYMBOLS.generic;
  return Math.min(box / def.w, box / def.h, 0.42);
}
