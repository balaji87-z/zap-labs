// Minimal, dependency-free metrics. Two shapes:
//   counters — monotonic totals you inc() at an event (launches, failures, evictions).
//   gauges   — a point-in-time value read live at scrape time via a registered fn
//              (e.g. how many managed containers are running right now).
// render() emits the Prometheus text-exposition format so any scraper can read it.
// In-process only (single-node) — the same scale caveat as the rest of the platform.

const counters = new Map(); // name -> { value, help }
const gauges = new Map();    // name -> { fn, help }

function counter(name, help) {
  if (!counters.has(name)) counters.set(name, { value: 0, help: help || name });
  return name;
}
function inc(name, by = 1) {
  const c = counters.get(name) || counters.set(name, { value: 0, help: name }).get(name);
  c.value += by;
}
function gauge(name, fn, help) {
  gauges.set(name, { fn, help: help || name });
}
function value(name) {
  return counters.get(name)?.value ?? 0;
}

// Prometheus text format. Gauge fns may be async (they hit Docker); await them.
async function render() {
  const lines = [];
  for (const [name, c] of counters) {
    lines.push(`# HELP ${name} ${c.help}`, `# TYPE ${name} counter`, `${name} ${c.value}`);
  }
  for (const [name, g] of gauges) {
    let v = 0;
    try { v = await g.fn(); } catch { v = 0; } // scrape must not throw on a Docker hiccup
    lines.push(`# HELP ${name} ${g.help}`, `# TYPE ${name} gauge`, `${name} ${Number(v) || 0}`);
  }
  return lines.join('\n') + '\n';
}

// Reset — tests only.
function _reset() { counters.clear(); gauges.clear(); }

module.exports = { counter, inc, gauge, value, render, _reset };
