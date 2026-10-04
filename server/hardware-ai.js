// Hardware AI service abstraction.
// Phase P4d: deterministic scripted proposals — no LLM yet. `propose()` reads
// the prompt + the project's current design and returns a structured proposal
// (components/connections to merge client-side, a plan the Agent dock renders
// as an editable card, warnings, citations). Same prompt + same design always
// yields the same proposal, so browser tests can pin every beat.
// Future: replace the intent matcher with a real LLM call + schema validation.

/**
 * Generate a structured hardware proposal from a user prompt + design context.
 * @param {string} prompt - User's natural-language description
 * @param {object} context - { targetPlatform?, design? } current project state
 * @returns {object} Structured proposal matching the AI proposal schema
 */
async function propose(prompt, context = {}) {
  const design = (context && context.design) || {};
  const comps = Array.isArray(design.components) ? design.components.filter(Boolean) : [];
  const nets = Array.isArray(design.nets) ? design.nets.filter(Boolean) : [];
  const p = String(prompt || '').toLowerCase();

  const typeOf = (c) => String((c && c.type) || '');
  const nameOf = (c) => String((c && c.name) || '');
  const isCtrl = (c) => /^(esp32|arduino-uno)$/.test(typeOf(c));
  const ctrl = comps.find(isCtrl) || null;
  const findRe = (re) => comps.find((c) => re.test(nameOf(c)) || re.test(typeOf(c)));
  const connsOf = (n) => ((n && Array.isArray(n.connections)) ? n.connections : []);
  const netByName = (re) => nets.find((n) => re.test(String((n && n.name) || '')));
  // Next free refdes for a prefix (R, LED, C, U…): highest existing suffix + 1.
  const nextRef = (prefix) => {
    let max = 0;
    comps.forEach((c) => {
      const m = new RegExp('^' + prefix + '(\\d+)$', 'i').exec(nameOf(c));
      if (m) max = Math.max(max, parseInt(m[1], 10));
    });
    return prefix + (max + 1);
  };
  // First controller GPIO pin not already on any net.
  const freeGpio = () => {
    const used = new Set();
    nets.forEach((n) => connsOf(n).forEach((cn) => {
      if (cn && ctrl && cn.componentId === ctrl.id && cn.pinId) used.add(String(cn.pinId));
    }));
    for (let i = 2; i <= 25; i += 1) {
      const pin = 'GPIO' + i;
      if (!used.has(pin)) return pin;
    }
    return 'GPIO2';
  };

  // Base shape — validateProposal requires every key below.
  const base = () => ({
    project_requirements: { prompt: String(prompt || ''), targetPlatform: context.targetPlatform || 'esp32' },
    components: [],
    connections: [],
    power_domains: [],
    firmware_targets: [],
    simulation_scenarios: [],
    pcb_constraints: [],
    assumptions: [],
    warnings: [],
    unresolved_questions: [],
    // Extra (optional) keys the studio Agent dock renders:
    summary: '',
    plan: [],          // [{ id, title, kind: 'analyze'|'fetch'|'edit'|'verify', detail? }]
    citations: [],     // [{ kind, label }] — catalog/datasheet references
    notes: [],         // grounded facts the proposal used ("board has 4 parts…")
  });

  const planStep = (id, title, kind, detail) => ({ id, title, kind, ...(detail ? { detail } : {}) });
  const boardNote = () => `Board currently has ${comps.length} part${comps.length === 1 ? '' : 's'} and ${nets.length} net${nets.length === 1 ? '' : 's'}`;

  // ── intent: explain / review / suggest-values → analysis, no edits ────────
  if (/explain|what does|how does/.test(p)) {
    const j = planStep;
    const out = base();
    out.summary = 'Circuit walkthrough — what each stage does and how signal flows.';
    out.plan = [
      j('a1', 'Inventory parts and nets', 'analyze', boardNote()),
      j('a2', 'Trace power and ground rails', 'analyze'),
      j('a3', 'Describe each connection stage by stage', 'verify'),
    ];
    out.notes = [boardNote()];
    if (ctrl) out.notes.push(`Controller: ${nameOf(ctrl)}${ctrl.value ? ` (${ctrl.value})` : ''}`);
    out.assumptions.push('Scripted agent: walkthrough is grounded in the design JSON, not a live LLM.');
    if (!comps.length) out.unresolved_questions.push('The board is empty — place a few parts first and ask again.');
    return out;
  }

  if (/review|risks?|audit/.test(p)) {
    const out = base();
    out.summary = 'Full design review — findings ranked by severity.';
    out.plan = [
      planStep('r1', 'Check power and ground rails', 'analyze'),
      planStep('r2', 'Check controller pins for shorts', 'analyze'),
      planStep('r3', 'Check LEDs for series resistors', 'analyze'),
      planStep('r4', 'Rank findings by severity', 'verify'),
    ];
    out.notes = [boardNote()];
    if (!netByName(/^(gnd|ground|vss)$/i)) out.warnings.push('No ground (GND) net — every module needs a common ground.');
    if (!netByName(/^(vcc|3v3|3\.3v|5v|vin|\+5v|\+3v3|power)$/i)) out.warnings.push('No power rail (VCC / 3V3 / 5V) net.');
    const compById = {};
    comps.forEach((c) => { compById[c.id] = c; });
    // Pin reuse across nets = short risk.
    const pinNets = {};
    nets.forEach((n) => connsOf(n).forEach((cn) => {
      if (cn && ctrl && cn.componentId === ctrl.id && cn.pinId) {
        (pinNets[cn.pinId] = pinNets[cn.pinId] || []).push(String(n.name || 'net'));
      }
    }));
    Object.entries(pinNets).forEach(([pin, names]) => {
      if (names.length > 1) out.warnings.push(`Controller pin ${pin} is on multiple nets (${names.join(', ')}) — short risk.`);
    });
    // LED on a controller net without a series resistor.
    nets.forEach((n) => {
      const conns = connsOf(n);
      const hasLed = conns.some((cn) => cn && /^led$/.test(typeOf(compById[cn.componentId])));
      const hasRes = conns.some((cn) => cn && /resistor/.test(typeOf(compById[cn.componentId])));
      const hasCtrl = conns.some((cn) => cn && ctrl && cn.componentId === ctrl.id);
      if (hasLed && hasCtrl && !hasRes) {
        out.warnings.push(`LED on ${String(n.name || 'a net')} has no series resistor — add one (150 Ω at 3V3).`);
      }
    });
    if (!out.warnings.length) out.notes.push('No structural risks found by the scripted review.');
    out.assumptions.push('Scripted agent: findings mirror the server-side design checks.');
    return out;
  }

  if (/suggest values|recommend a replacement|replacement for/.test(p)) {
    const out = base();
    const target = /replacement for\s+([a-z]+\d+)/i.exec(String(prompt || ''));
    out.summary = target
      ? `Replacement candidates for ${target[1].toUpperCase()} keeping the key specs.`
      : 'Value suggestions for the parts on this board.';
    out.plan = [
      planStep('v1', 'Read each part’s role from its type and connections', 'analyze'),
      planStep('v2', 'Look up standard values in the catalog', 'fetch'),
      planStep('v3', 'Suggest values with a one-line justification each', 'verify'),
    ];
    out.notes = [boardNote()];
    out.assumptions.push('Scripted agent: suggestions come from the catalog’s standard values.');
    if (target) {
      const t = comps.find((c) => new RegExp('^' + target[1] + '$', 'i').test(nameOf(c)));
      if (t) out.citations.push({ kind: 'catalog', label: `${nameOf(t)} — ${typeOf(t) || 'part'}` });
      else out.unresolved_questions.push(`Couldn’t find ${target[1].toUpperCase()} on this board.`);
    }
    return out;
  }

  // ── intent: wire / connect A to B ──────────────────────────────────────────
  const wireM = /(?:wire|connect)\s+(.+?)\s+(?:to|with|and)\s+(.+)/.exec(p);
  if (wireM && !/led|resistor|sensor/.test(wireM[1] + wireM[2])) {
    const out = base();
    const aName = wireM[1].trim().replace(/^the\s+/, '');
    const bName = wireM[2].trim().replace(/^the\s+/, '');
    const a = findRe(new RegExp(aName, 'i'));
    const b = findRe(new RegExp(bName, 'i'));
    out.summary = `Wire ${aName} to ${bName}.`;
    out.plan = [
      planStep('w1', 'Identify both endpoints', 'analyze', a && b ? `${nameOf(a)} ↔ ${nameOf(b)}` : 'locating parts'),
      planStep('w2', 'Pick pins from each part’s pinout', 'fetch'),
      planStep('w3', 'Create the net', 'edit'),
      planStep('w4', 'Verify one pin per endpoint', 'verify'),
    ];
    if (a && b) {
      out.connections.push({ from: { componentId: a.id }, to: { componentId: b.id } });
      out.notes.push(`Connecting ${nameOf(a)} ↔ ${nameOf(b)}`);
      out.citations.push({ kind: 'datasheet', label: 'Pinout from catalog pins' });
    } else {
      out.unresolved_questions.push(`Couldn’t find ${!a ? aName : bName} on the board — place it first or check the name.`);
    }
    return out;
  }

  // ── intent: series resistor for an LED (Checks → Fix) ──────────────────────
  // Fix-shaped prompts only — “add an LED with a series resistor” is a full
  // LED request and must fall through to the add-LED intent below.
  if (/series resistor|current.?limit/.test(p) && /fix|resolve|address|missing|no /.test(p)) {
    const out = base();
    const resRef = nextRef('R');
    // “Fix: LED on net "DATA" has…” — carry the net name through when present.
    const netM = /\bon (?:net )?"?([A-Za-z0-9_-]+)"?/.exec(String(prompt || ''));
    const netName = netM ? netM[1] : '';
    out.summary = `Add a series resistor (${resRef}) on the LED’s net${netName ? ` (${netName})` : ''}.`;
    out.plan = [
      planStep('sr1', 'Find the LED and its net', 'analyze', boardNote()),
      planStep('sr2', `Place ${resRef} (150 Ω)`, 'edit'),
      planStep('sr3', `Wire it into the LED net${netName ? ` ${netName}` : ''}`, 'edit'),
      planStep('sr4', 'Verify the LED net has its resistor', 'verify'),
    ];
    out.components.push({ type: 'resistor', name: resRef, value: '150Ω' });
    if (netName) {
      out.connections.push({ from: { name: resRef, pinId: 'Pin1' }, to: { net: netName } });
      out.notes.push(`Wiring ${resRef} into net ${netName}`);
    } else {
      out.assumptions.push('Couldn’t tell which net the LED sits on — the resistor is placed but unwired.');
    }
    out.citations.push({ kind: 'datasheet', label: 'Series resistor: (Vsupply − Vf) / If — 150 Ω at 3V3, 20 mA class' });
    return out;
  }

  // ── intent: add LED (with the classic series-resistor pairing) ─────────────
  if (/add.*\bled\b|\bled\b.*add|indicator/.test(p)) {
    const out = base();
    const ledRef = nextRef('LED');
    const resRef = nextRef('R');
    out.summary = `Add an indicator LED (${ledRef}) with a series resistor (${resRef}) on a free GPIO.`;
    out.plan = [
      planStep('l1', 'Read the board — controller and free pins', 'analyze', boardNote()),
      planStep('l2', `Place LED (${ledRef})`, 'edit', 'red indicator, 20 mA class'),
      planStep('l3', `Place series resistor (${resRef})`, 'edit', '150 Ω for 3V3'),
      planStep('l4', `Wire ${ctrl ? `controller → ${resRef} → ${ledRef}` : 'the chain'}`, 'edit'),
      planStep('l5', 'Verify the LED has its series resistor', 'verify'),
    ];
    out.components.push({ type: 'led', name: ledRef, value: 'red' });
    out.components.push({ type: 'resistor', name: resRef, value: '150Ω' });
    if (ctrl) {
      const gpio = freeGpio();
      out.connections.push({ from: { componentId: ctrl.id, pinId: gpio }, to: { name: resRef, pinId: 'Pin1' } });
      out.connections.push({ from: { name: resRef, pinId: 'Pin2' }, to: { name: ledRef, pinId: 'Anode' } });
      out.notes.push(`${nameOf(ctrl)}: using ${gpio} (first free GPIO)`);
    } else {
      out.assumptions.push('No controller on the board yet — LED placed unconnected.');
    }
    out.citations.push({ kind: 'catalog', label: 'LED — Basic' }, { kind: 'catalog', label: 'Resistor — Passive' });
    out.assumptions.push('150 Ω at 3V3 → (3.3 − 2.0)/150 ≈ 8.7 mA — visible and safe.');
    return out;
  }

  // ── intent: fix a missing ground / power net (Checks → Fix) ────────────────
  if (/\bground\b|\bgnd\b|power rail|power net|\bvcc\b|\b3v3\b|\b5v\b/.test(p) && /add|fix|create|missing|no |connect/.test(p)) {
    const out = base();
    const gnd = /\bground\b|\bgnd\b/.test(p);
    const netName = gnd ? 'GND' : 'VCC';
    // Ground-pin names by part type (catalog pinouts); power uses VCC/Anode/Pin1.
    const pinFor = (t) => {
      const s = String(t || '');
      if (gnd) {
        if (/^esp32|arduino/.test(s)) return 'GND';
        if (/^led$/.test(s)) return 'Cathode';
        if (/resistor/.test(s)) return 'Pin2';
        if (/dht/.test(s)) return 'GND';
        if (/buzzer/.test(s)) return 'Negative';
        if (/oled|display/.test(s)) return 'GND';
        if (/capacitor/.test(s)) return 'Pin2';
        if (/pushbutton|button|switch/.test(s)) return 'Pin2';
        return 'GND';
      }
      if (/^led$/.test(s)) return 'Anode';
      if (/resistor/.test(s)) return 'Pin1';
      if (/dht/.test(s)) return 'VCC';
      if (/buzzer/.test(s)) return 'Positive';
      if (/oled|display/.test(s)) return 'VCC';
      if (/capacitor/.test(s)) return 'Pin1';
      if (/pushbutton|button|switch/.test(s)) return 'Pin1';
      return 'VCC';
    };
    out.summary = `Create the ${netName} net and connect every part to it.`;
    out.plan = [
      planStep('n1', 'Inventory parts and their supply pins', 'analyze', boardNote()),
      planStep('n2', `Create net ${netName}`, 'edit'),
      planStep('n3', `Connect ${comps.length || 'the'} part${comps.length === 1 ? '' : 's'} to ${netName}`, 'edit'),
      planStep('n4', 'Verify one supply pin per part', 'verify'),
    ];
    comps.forEach((c) => {
      out.connections.push({ from: { componentId: c.id, pinId: pinFor(typeOf(c)) }, to: { net: netName } });
    });
    out.notes.push(boardNote());
    out.citations.push({ kind: 'datasheet', label: `Common-${netName} reference: every module ties its supply pin to the rail` });
    return out;
  }

  // ── intent: decoupling / bypass capacitor ──────────────────────────────────
  if (/decoupl|bypass|capacitor/.test(p)) {
    const out = base();
    const cRef = nextRef('C');
    out.summary = `Add a 100 nF bypass capacitor (${cRef}) across the controller’s supply.`;
    out.plan = [
      planStep('c1', 'Find supply and ground nets', 'analyze', boardNote()),
      planStep('c2', `Place ${cRef} (100 nF ceramic)`, 'edit'),
      planStep('c3', 'Wire it across the power rail', 'edit'),
      planStep('c4', 'Verify one bypass per IC', 'verify'),
    ];
    out.components.push({ type: 'capacitor', name: cRef, value: '100nF' });
    const vcc = netByName(/^(vcc|3v3|3\.3v|5v|vin|\+5v|\+3v3|power)$/i);
    if (vcc) out.connections.push({ from: { name: cRef, pinId: 'Pin1' }, to: { net: String(vcc.name || 'VCC') } });
    else out.assumptions.push('No power-rail net yet — the cap stays unconnected until one exists.');
    out.citations.push({ kind: 'datasheet', label: 'Bypass caps: one 100 nF per IC, close to the pin' });
    return out;
  }

  // ── intent: add a sensor (temperature/humidity/generic) ───────────────────
  if (/sensor|temperature|humidity|dht|thermistor/.test(p)) {
    const out = base();
    const sRef = nextRef('U');
    const rRef = nextRef('R');
    out.summary = `Add a temperature sensor (${sRef}) with its data pull-up (${rRef}).`;
    out.plan = [
      planStep('s1', 'Check the controller and free pins', 'analyze', boardNote()),
      planStep('s2', `Place ${sRef} (DHT22 class sensor)`, 'edit'),
      planStep('s3', `Place data pull-up ${rRef} (10 kΩ)`, 'edit'),
      planStep('s4', `Wire DATA → ${ctrl ? 'a free GPIO' : 'the controller'}`, 'edit'),
      planStep('s5', 'Verify power, ground and data', 'verify'),
    ];
    out.components.push({ type: 'dht22', name: sRef, value: 'DHT22' });
    out.components.push({ type: 'resistor', name: rRef, value: '10kΩ' });
    if (ctrl) {
      const gpio = freeGpio();
      out.connections.push({ from: { componentId: ctrl.id, pinId: gpio }, to: { name: sRef, pinId: 'DATA' } });
      out.notes.push(`${nameOf(ctrl)}: DATA on ${gpio}`);
    } else {
      out.assumptions.push('No controller on the board yet — sensor placed unconnected.');
    }
    out.citations.push({ kind: 'catalog', label: 'DHT22 — Sensors' });
    out.assumptions.push('DHT22 needs a 10 kΩ pull-up on DATA (5 kΩ works on short runs at 3V3).');
    return out;
  }

  // ── intent: add a generic part ("add a pull-up resistor", "add a buzzer") ──
  if (/add|place|insert/.test(p)) {
    const out = base();
    const kind = /buzzer/.test(p) ? 'buzzer'
      : /resistor|pull.?up|pull.?down/.test(p) ? 'resistor'
        : /cap/.test(p) ? 'capacitor'
          : /button|switch/.test(p) ? 'pushbutton'
            : /display|oled/.test(p) ? 'oled-096'
              : null;
    if (!kind) {
      out.summary = 'I can add that — which part exactly?';
      out.plan = [
        planStep('g1', 'Parse the request', 'analyze', boardNote()),
        planStep('g2', 'Match against the catalog', 'fetch'),
      ];
      out.unresolved_questions.push(`Which part should I add for “${String(prompt || '').trim()}”? Name a catalog part (LED, resistor, buzzer, button, OLED, DHT22…).`);
      return out;
    }
    const refPrefix = { resistor: 'R', capacitor: 'C', buzzer: 'BZ', pushbutton: 'SW', 'oled-096': 'U' }[kind];
    const ref = nextRef(refPrefix);
    const value = { resistor: /10\s?k/.test(p) ? '10kΩ' : '150Ω', capacitor: '100nF', buzzer: '5V', pushbutton: 'SPST', 'oled-096': '0.96″ I2C' }[kind];
    out.summary = `Add ${ref} (${value}).`;
    out.plan = [
      planStep('p1', 'Read the board', 'analyze', boardNote()),
      planStep('p2', `Place ${ref}`, 'edit', value),
      planStep('p3', 'Verify placement', 'verify'),
    ];
    out.components.push({ type: kind, name: ref, value });
    out.citations.push({ kind: 'catalog', label: `${kind} — from the studio catalog` });
    return out;
  }

  // ── fallback: scripted agent answers honestly ──────────────────────────────
  const out = base();
  out.summary = 'Scripted agent — I can add parts, wire them, review the board or explain it.';
  out.plan = [
    planStep('f1', 'Parse the request', 'analyze', boardNote()),
    planStep('f2', 'Match against supported intents', 'fetch'),
  ];
  out.notes = [boardNote()];
  out.unresolved_questions.push('Try: “add an LED”, “add a DHT22 sensor”, “wire DHT22 to ESP32”, “review the design” or “explain this circuit”.');
  return out;
}

/**
 * Validate a proposal against the structured schema.
 * Returns { valid: true } or { valid: false, errors: [...] }
 *
 * @param {object} proposal - The proposal to validate
 * @returns {object} Validation result
 */
function validateProposal(proposal) {
  const errors = [];
  if (!proposal || typeof proposal !== 'object') {
    return { valid: false, errors: ['Proposal must be an object'] };
  }
  const requiredKeys = [
    'project_requirements', 'components', 'connections',
    'power_domains', 'firmware_targets', 'simulation_scenarios',
    'pcb_constraints', 'assumptions', 'warnings', 'unresolved_questions',
  ];
  for (const key of requiredKeys) {
    if (!(key in proposal)) {
      errors.push(`Missing required key: ${key}`);
    }
  }
  if (!Array.isArray(proposal.components)) errors.push('components must be an array');
  if (!Array.isArray(proposal.connections)) errors.push('connections must be an array');
  return { valid: errors.length === 0, errors };
}

module.exports = { propose, validateProposal };
