/* Journal content (P5d §7.3–7.4). One module drives three consumers:
     · the index page (search / chips / sort / cursor-follow thumbnails)
     · scripts/gen-journal.mjs → static article pages (SEO + Article/FAQ
       schema baked in at generation time)
     · related-post cards + read-time metadata
   Prose lives here so posts are edited in one place, then regenerated. */
import { SYMBOLS, symbolFor } from '../viewer/schematic.mjs';

export const CATEGORIES = ['Engineering', 'Workflow', 'Checks'];

export const POSTS = [
  {
    slug: 'pin-accurate-schematics',
    title: 'Why our wires bend: pin-to-pin schematics in the browser',
    excerpt: 'Straight lines between boxes are easy to draw and awful to read. Here is how the ZapLabs renderer connects real pins with routed, rounded copper — the same drawing everywhere you see a board.',
    category: 'Engineering',
    date: '2026-10-06',
    readMin: 7,
    motif: [
      { symbol: 'cpu', x: 34, y: 44, scale: 0.5 },
      { symbol: 'resistor', x: 108, y: 26, scale: 0.52, rotation: 0 },
      { symbol: 'led', x: 170, y: 26, scale: 0.6 },
      { symbol: 'ground', x: 108, y: 74, scale: 0.62 },
    ],
    prompt: 'Add an LED with a series resistor on a free GPIO',
    sections: [
      {
        id: 'boxes',
        title: 'The box problem',
        blocks: [
          { t: 'p', text: 'Most browser PCB tools draw a component as a rounded rectangle with two pads, then connect the rectangles centre to centre. It is honest about the data model — a component has a position, a net is a list of components — but it lies about the circuit. A wire that ends in the middle of an IC tells you nothing about which pin it lands on. Two nets that cross in space look connected. A part with thirty pins looks like a part with one.' },
          { t: 'p', text: 'We rebuilt the renderer around a simple rule: <strong>a wire connects pins, so it should start and end on pins</strong>. Everything below follows from that.' },
        ],
      },
      {
        id: 'symbols',
        title: 'Symbols, not boxes',
        blocks: [
          { t: 'p', text: 'Every part carries a symbol class — the component catalog has had one since our first schema, because footprints alone never told the whole story. We hand-drew thirteen of them: a CPU module, a thermistor-style sensor body, a gauge, an OLED, an LED, a resistor, a capacitor, a button, a speaker, a trimmer, power, ground, and a generic IC for everything else.' },
          { t: 'p', text: 'Each symbol declares where its known pins sit. A resistor knows <code>Pin1</code> and <code>Pin2</code> live on its left and right edges. An OLED knows its I²C four-pack. When a net references a pin name the symbol has never heard of, the renderer auto-places it deterministically — power-ish names down the left edge, I/O down the right — so an unknown part never crashes, it just draws.' },
          { t: 'callout', title: 'One renderer, no drift', text: 'The same module draws the editor canvas, the gallery thumbnails and the public board viewer. If a symbol or a bend changes, it changes everywhere — the site and the app literally import the same file.' },
        ],
      },
      {
        id: 'routing',
        title: 'Routing that reads like a board',
        blocks: [
          { t: 'p', text: 'A route leaves a pin along the pin\'s own side — never through the symbol — runs an orthogonal path with a mid elbow, and bends into the target pin the same way. Corners get a quadratic fillet, so traces look like copper, not a CAD grid exercise.' },
          { t: 'formula', text: 'rounded(points, r) → M a L b Q corner c … with r = min(7, ½·min(segment lengths))' },
          { t: 'p', text: 'Multi-pin nets chain pin to pin and drop a junction dot where three or more segments meet. Nets keep their own colour when one is set; otherwise they ride the copper red. Old boards that only recorded component-level connections still draw: the route anchors at the body centre and exits toward the rest of the net.' },
          { t: 'quote', text: 'The schematic should be readable by a person who has never seen the tool — and match what the editor shows while you are actually designing.', by: 'Renderer notes, ZapLabs' },
        ],
      },
      {
        id: 'bending',
        title: 'Bending by hand',
        blocks: [
          { t: 'p', text: 'Auto-routing covers the logical connections, but real intent sometimes needs a human bend. In the editor, click a wire and its bend points become handles: drag to move one (grid-snapped), double-click a segment to add a bend, alt-click a handle to remove it. The stored geometry is what you see — the same rounded path renders in the viewer after you publish.' },
          { t: 'p', text: 'Hand-drawn wires and pin-routed nets coexist: nets describe <em>what</em> is connected, wires describe <em>how</em> you want it drawn. A fork of a published board keeps both.' },
        ],
      },
      {
        id: 'verify',
        title: 'What this buys you',
        blocks: [
          { t: 'p', text: 'Pin-accurate drawing makes the checks legible: when the ERC says “controller pin GPIO4 is on multiple nets”, you can see both traces land on the same pin. It makes forks faithful: a copy re-renders identically. And it makes the gallery worth browsing — a board\'s thumbnail is recognisably <em>that board</em>, not five boxes and three lines.' },
          { t: 'p', text: 'Grab any published board and zoom in: every trace ends on a copper dot at a real pin.' },
        ],
      },
    ],
    faq: [
      { q: 'Why does a wire not go in a straight line between two parts?', a: 'Because it connects pins, not parts. The route exits each pin along its side and takes orthogonal segments with rounded corners — the shortest straight line would often cut through a symbol or obscure which pin it lands on.' },
      { q: 'What happens with a component type you have no symbol for?', a: 'It falls back to a generic IC symbol with auto-placed pins. The renderer is deterministic — the same board always draws the same way — and unknown parts never break the canvas.' },
      { q: 'Can I still draw a wire exactly where I want it?', a: 'Yes. The wire tool stores hand-drawn polylines with real bend points; you can drag, insert and remove bends in the editor, and they render with the same rounded corners as routed nets.' },
    ],
  },
  {
    slug: 'agent-drafts-you-steer',
    title: 'The agent drafts, you steer',
    excerpt: 'Describe a board in a sentence; review a plan; approve a diff; watch the checks re-run. A walk through the ZapLabs workflow, and the design decisions that keep the agent a draftsman instead of a black box.',
    category: 'Workflow',
    date: '2026-10-02',
    readMin: 6,
    motif: [
      { symbol: 'cpu', x: 40, y: 40, scale: 0.62 },
      { symbol: 'gauge', x: 120, y: 30, scale: 0.6 },
      { symbol: 'display', x: 170, y: 62, scale: 0.6 },
      { symbol: 'power', x: 40, y: 78, scale: 0.6 },
    ],
    prompt: 'Add a DHT22 temperature sensor with a 10k pull-up and wire it to a free GPIO',
    sections: [
      {
        id: 'describe',
        title: 'Start from a sentence',
        blocks: [
          { t: 'p', text: 'The blank canvas is the hardest screen in any design tool. So the first interaction is a sentence: “temperature logger that pings Wi-Fi every ten minutes”, “blink an LED on a free pin”, “add a sensor and decouple the power rail”. The launcher turns it into a board; the agent dock turns it into edits.' },
          { t: 'code', lang: 'text', text: 'you › add a DHT22 temperature sensor with a 10k pull-up\n      and wire it to a free GPIO' },
        ],
      },
      {
        id: 'plan',
        title: 'A plan before a change',
        blocks: [
          { t: 'p', text: 'Ask for an edit and the first thing you get is not a mutation — it is a plan. Four to five steps, each labelled by kind: analyse the current sheet, fetch the part from the catalog, place it, wire it, run the checks. The plan card is live: the current step highlights, done steps stay visible, and you can reorder what has not run yet.' },
          { t: 'p', text: 'This is deliberate. A plan is the cheapest place to catch a misunderstanding. “Wire it” is ambiguous until you see the agent intends to pick GPIO2 because GPIO4 is already taken — at which point you can say “use GPIO18 instead” before anything moves.' },
          { t: 'callout', title: 'Steer, do not restart', text: 'New instructions mid-run reorder the remaining steps. Finished work is locked; everything not yet executed follows your redirection. You rarely need to stop and start over.' },
        ],
      },
      {
        id: 'diff',
        title: 'Approve a diff, not a black box',
        blocks: [
          { t: 'p', text: 'When the plan reaches an edit step, the proposal lands as a readable diff: what gets added, what changes, where new parts will be placed, and the wires that will connect them. Nothing touches your sheet until you press Apply. Discard costs nothing.' },
          { t: 'code', lang: 'diff', text: '+ place  DHT22 “S1” at (42, 18) mm\n+ place  R  “R1”  10 kΩ at (42, 30) mm\n~ wire   S1.DATA ↔ U1.GPIO2\n+ wire   R1.Pin1 → VCC · R1.Pin2 → S1.DATA' },
          { t: 'p', text: 'Apply commits the change as one revision: the design saves, the activity trail records it, and the checks re-run against the new sheet — not a stale copy.' },
        ],
      },
      {
        id: 'checks',
        title: 'The checks are the second reviewer',
        blocks: [
          { t: 'p', text: 'Every applied proposal goes straight through the validation pass: power rails present, no controller pin on two nets, LEDs have series resistors, I²C devices sit near an SDA/SCL pair. Findings land in the Checks panel with severity, a category and a fix path — some open the agent with the repair prompt pre-written.' },
          { t: 'p', text: 'Waiving is allowed, but a reason is required. Five minutes later, nobody remembers why the rule was skipped; the waiver text is for that person.' },
        ],
      },
    ],
    faq: [
      { q: 'Does the agent change my board without asking?', a: 'No. Proposals arrive as diffs with an explicit Apply. Until you apply, the design document is untouched — discarding a proposal leaves zero trace.' },
      { q: 'Can I use the editor without the agent at all?', a: 'Yes — Manual mode is a full place-and-wire editor. The agent is a dock you can ignore, and its edits obey the same rules and checks as your own.' },
      { q: 'What happens to a run if I give new instructions halfway through?', a: 'The remaining steps reorder around your instruction; completed steps are locked. The run finishes with your new direction baked into the rest of the plan.' },
    ],
  },
  {
    slug: 'erc-before-copper',
    title: 'ERC before copper: the checks that save a respin',
    excerpt: 'A ten-cent part on the wrong pin is a $200 respin and two weeks of waiting. The checks ZapLabs runs on every change — and how to read them without drowning in noise.',
    category: 'Checks',
    date: '2026-09-28',
    readMin: 5,
    motif: [
      { symbol: 'display', x: 36, y: 34, scale: 0.55 },
      { symbol: 'thermo', x: 110, y: 34, scale: 0.62 },
      { symbol: 'led', x: 176, y: 30, scale: 0.6 },
      { symbol: 'resistor', x: 168, y: 70, scale: 0.5 },
    ],
    prompt: 'Review the design for risks',
    sections: [
      {
        id: 'why',
        title: 'Cheap feedback, early',
        blocks: [
          { t: 'p', text: 'Fabrication is where mistakes get expensive. A missing ground, an LED with no series resistor, a controller pin shared by two nets — each of them is a five-second fix at the schematic stage and a scrapped board after copper. The validation pass exists to move every one of those findings to the moment they cost nothing.' },
          { t: 'p', text: 'Every save runs the checks automatically. You do not “request validation”; the Checks panel simply always describes the board on screen.' },
        ],
      },
      {
        id: 'levels',
        title: 'Errors, warnings, and the noise budget',
        blocks: [
          { t: 'p', text: 'Three severities, and they mean specific things:' },
          { t: 'list', items: [
            '<strong>Error</strong> — the board will very likely not work as drawn. Example: a controller pin appearing on two different nets (short risk).',
            '<strong>Warning</strong> — it can work, but you are relying on luck or an external guarantee. Example: an LED directly on a controller pin with no current-limiting resistor.',
            '<strong>Info</strong> — observations worth a glance: “sensor is present but not wired to any net yet”, or the all-clear summary.',
          ] },
          { t: 'p', text: 'The ordering is deliberate. Errors gate the status bar into “DRC · n err”; warnings are visible but do not scream. Noise is how checkers die.' },
        ],
      },
      {
        id: 'classic',
        title: 'The LED-without-resistor classic',
        blocks: [
          { t: 'p', text: 'Wire an LED straight from GPIO to ground and the checker flags it the moment the net exists: the net contains an LED and a controller pin, and no resistor. The finding carries the component ids, so clicking it selects the exact LED on the canvas and cross-probes to the Checks panel.' },
          { t: 'code', lang: 'json', text: '{\n  "severity": "warning",\n  "category": "protection",\n  "message": "LED on net \\"LED_A\\" has no series resistor — add one to limit current.",\n  "componentIds": ["comp-led-1"]\n}' },
          { t: 'p', text: 'The Fix button hands the finding to the agent with the repair pre-scoped — place a resistor, put it in series, pick a sane value — and you approve the diff as usual.' },
        ],
      },
      {
        id: 'waive',
        title: 'Waiving with a reason',
        blocks: [
          { t: 'p', text: 'Sometimes a warning is wrong for your design: the display module really does have an integrated pull-up, the pin really is current-limited by an external driver. Waive the finding and write why. Waivers survive re-runs by keying on the finding itself, not on a row id — and they are local to your browser until you publish the board.' },
          { t: 'callout', title: 'A waiver is a sentence to your future self', text: '“Protected by the 5 V rail\'s polyfuse” is useful in six months. “ok” is not. The box asks because the reason is the product.' },
        ],
      },
      {
        id: 'try',
        title: 'Try it on a real board',
        blocks: [
          { t: 'p', text: 'Open any board in the gallery and hit Fit: the checks panel lists what its author fixed, ignored and waived. Fork the board and introduce a fault on purpose — a second LED without its resistor — and watch the panel catch it before you ever think about copper.' },
        ],
      },
    ],
    faq: [
      { q: 'When do the checks run?', a: 'On every save, automatically, plus once when a board first loads. There is no separate “run validation” button to forget.' },
      { q: 'Do I have to fix every warning before exporting?', a: 'No — warnings are advisory. Errors gate the status chip, warnings inform. Every finding can be waived with a written reason, and the reason travels with the board.' },
      { q: 'Are the checks electrical simulations?', a: 'No — they are deterministic rule checks over the netlist: connectivity, pin reuse, protection parts, protocol pairings. They catch structural mistakes instantly and never claim to replace SPICE.' },
    ],
  },
];

export const postBySlug = (slug) => POSTS.find((p) => p.slug === slug) || null;

const fmt = (iso) => new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

export function relatedFor(post) {
  return POSTS.filter((p) => p.slug !== post.slug).slice(0, 2).concat([null]); // 2 posts + gallery promo
}

/** Small schematic motif per post — the shared symbol library, laid out on a
    220×100 sheet. Used by the index cursor-follow card and article heros. */
export function motifSVG(post, w = 220, h = 100) {
  const parts = (post.motif || []).map((it) => {
    const id = SYMBOLS[it.symbol] ? it.symbol : symbolFor({ type: it.symbol });
    const def = SYMBOLS[id] || SYMBOLS.generic;
    const sc = it.scale || 0.55;
    const paths = def.paths.map((p) => `<path d="${p.d}" class="${p.fill ? 'motif-fill' : 'motif-line'}"/>`).join('');
    return `<g transform="translate(${it.x} ${it.y}) rotate(${it.rotation || 0}) scale(${sc})">${paths}</g>`;
  }).join('');
  return `<svg viewBox="0 0 ${w} ${h}" class="motif" role="img" aria-label="${post.category} illustration" preserveAspectRatio="xMidYMid meet">
    <path class="motif-trace" d="M8,78 H52 L64,66 H120 M120,66 H150" fill="none"/>
    ${parts}
  </svg>`;
}

export const dateLabel = fmt;
