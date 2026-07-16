import { useState } from 'react';
import { track, type TrackResult } from '../api';

const DEMO_CODE = 'TP-DEMO-1000';
type Tab = 'track' | 'ship' | 'rates' | 'support';
const NAV: [Tab, string][] = [
  ['track', 'Track'],
  ['ship', 'Ship'],
  ['rates', 'Rates'],
  ['support', 'Support'],
];

export default function TrackView() {
  const [tab, setTab] = useState<Tab>('track');

  return (
    <div className="min-h-screen">
      {/* ── Top bar ── */}
      <header className="sticky top-0 z-10 border-b border-white/5 bg-ink-900/80 backdrop-blur">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-6 py-3.5">
          <button onClick={() => setTab('track')} className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand text-white">
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2a7 7 0 00-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 00-7-7z" /><circle cx="12" cy="9" r="2.5" />
              </svg>
            </span>
            <span className="text-lg font-semibold tracking-tight text-white">TrackPoint</span>
          </button>
          <nav className="flex items-center gap-1">
            {NAV.map(([id, label]) => (
              <button
                key={id}
                onClick={() => setTab(id)}
                className={`rounded-lg px-3 py-1.5 text-sm transition ${
                  tab === id ? 'bg-white/10 font-medium text-white' : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-6 py-10">
        {tab === 'track' && <TrackPanel />}
        {tab === 'ship' && <ShipPanel onTracked={() => setTab('track')} />}
        {tab === 'rates' && <RatesPanel onQuote={() => setTab('ship')} />}
        {tab === 'support' && <SupportPanel />}
        <p className="mt-12 text-center text-[11px] text-slate-600">TrackPoint · shipment tracking demo</p>
      </main>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Track — the vulnerable lookup (unchanged behaviour; this is the lab's target)
// ─────────────────────────────────────────────────────────────────────────────
function TrackPanel() {
  const [code, setCode] = useState('');
  const [res, setRes] = useState<TrackResult | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(value: string) {
    setBusy(true);
    const r = await track(value);
    setBusy(false);
    setRes(r);
  }

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    void run(code);
  }

  return (
    <>
      <h1 className="text-2xl font-semibold text-white">Track your shipment</h1>
      <p className="mt-1 text-sm text-slate-400">
        Enter your tracking code to see its latest status. Try the sample{' '}
        <button
          type="button"
          onClick={() => { setCode(DEMO_CODE); void run(DEMO_CODE); }}
          className="font-mono text-brand-soft underline decoration-dotted underline-offset-2 hover:text-white"
        >
          {DEMO_CODE}
        </button>.
      </p>

      <form onSubmit={onSubmit} className="mt-6 flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500">#</span>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Tracking code…"
            autoComplete="off"
            spellCheck={false}
            className="w-full rounded-lg border border-white/10 bg-ink-850 py-2.5 pl-9 pr-3.5 font-mono text-sm text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/30"
          />
        </div>
        <button
          type="submit"
          disabled={busy}
          className="flex items-center justify-center gap-2 rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-brand/20 transition hover:bg-brand-soft disabled:opacity-60"
        >
          {busy && <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />}
          Track
        </button>
      </form>

      {res && <ResultCard res={res} />}
      {res && <Inspector res={res} />}
    </>
  );
}

function ResultCard({ res }: { res: TrackResult }) {
  if (res.httpStatus >= 500 || (!res.ok && res.httpStatus !== 0)) {
    return (
      <div className="mt-6 rounded-xl border border-rose-500/30 bg-rose-500/10 px-5 py-4 text-sm text-rose-200">
        <p className="font-semibold text-rose-100">Tracking service error</p>
        <p className="mt-1 text-rose-200/80">We couldn’t process that request right now. Please try again.</p>
      </div>
    );
  }
  if (res.message) {
    return (
      <div className="mt-6 rounded-xl border border-white/10 bg-ink-850/60 px-5 py-4 text-sm text-slate-300">
        {res.message}
      </div>
    );
  }
  if (res.found) {
    return (
      <div className="mt-6 overflow-hidden rounded-xl border border-brand/30 bg-brand/[0.06]">
        <div className="flex items-center gap-2 border-b border-brand/20 px-5 py-3">
          <span className="grid h-6 w-6 place-items-center rounded-md bg-emerald-500/20 text-emerald-300">✓</span>
          <h2 className="text-sm font-semibold text-white">Shipment found</h2>
        </div>
        <div className="grid gap-4 p-5 sm:grid-cols-2">
          <Field label="Status" value={res.status ?? '—'} />
          <Field label="Current hub" value={res.hub ?? '—'} />
        </div>
        <ol className="flex items-center gap-1 border-t border-white/5 px-5 py-4 text-[11px] text-slate-500">
          {['Booked', 'In transit', 'At hub', 'Out for delivery', 'Delivered'].map((s, i) => (
            <li key={s} className="flex flex-1 items-center gap-1">
              <span className={`h-2 w-2 shrink-0 rounded-full ${i <= 2 ? 'bg-brand' : 'bg-white/15'}`} />
              <span className={i <= 2 ? 'text-slate-300' : ''}>{s}</span>
              {i < 4 && <span className={`h-px flex-1 ${i < 2 ? 'bg-brand/40' : 'bg-white/10'}`} />}
            </li>
          ))}
        </ol>
      </div>
    );
  }
  return (
    <div className="mt-6 rounded-xl border border-white/10 bg-ink-850/60 px-5 py-4 text-sm text-slate-400">
      No shipment found for that tracking code.
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 font-medium text-white">{value}</p>
    </div>
  );
}

function Inspector({ res }: { res: TrackResult }) {
  const slow = res.elapsedMs >= 400;
  return (
    <details className="mt-4 rounded-xl border border-white/5 bg-ink-900/50 text-sm" open>
      <summary className="cursor-pointer select-none px-5 py-3 font-medium text-slate-300">
        Response inspector <span className="text-slate-600">— the side channels</span>
      </summary>
      <div className="border-t border-white/5 px-5 py-4">
        <div className="flex flex-wrap gap-2">
          <Chip label="HTTP" value={res.httpStatus || 'ERR'} tone={res.httpStatus >= 500 ? 'bad' : 'ok'} />
          <Chip label="time" value={`${Math.round(res.elapsedMs)} ms`} tone={slow ? 'warn' : 'ok'} />
          <Chip label="found" value={res.found === undefined ? '—' : String(res.found)} tone="ok" />
        </div>
        <pre className="mt-4 overflow-x-auto rounded-lg border border-white/5 bg-ink-950 px-4 py-3 font-mono text-xs text-slate-300">
{res.raw || '(empty body)'}
        </pre>
      </div>
    </details>
  );
}

function Chip({ label, value, tone }: { label: string; value: string | number; tone: 'ok' | 'warn' | 'bad' }) {
  const tones = {
    ok: 'border-white/10 bg-white/[0.03] text-slate-300',
    warn: 'border-amber-500/30 bg-amber-500/10 text-amber-200',
    bad: 'border-rose-500/30 bg-rose-500/10 text-rose-200',
  } as const;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-mono text-xs ${tones[tone]}`}>
      <span className="text-slate-500">{label}</span>
      {value}
    </span>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Ship — a working quote calculator (client-side)
// ─────────────────────────────────────────────────────────────────────────────
const SERVICES = [
  { id: 'standard', name: 'Standard', base: 6, perKg: 1.2, days: '4–6' },
  { id: 'express', name: 'Express', base: 12, perKg: 2.1, days: '2–3' },
  { id: 'priority', name: 'Priority', base: 22, perKg: 3.4, days: '1' },
] as const;

function ShipPanel({ onTracked }: { onTracked: () => void }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [weight, setWeight] = useState('2');
  const [svc, setSvc] = useState<(typeof SERVICES)[number]['id']>('standard');
  const [quote, setQuote] = useState<{ price: string; days: string; ref: string } | null>(null);

  function calc(e: React.FormEvent) {
    e.preventDefault();
    const s = SERVICES.find((x) => x.id === svc)!;
    const w = Math.max(0.1, Number(weight) || 0);
    const price = (s.base + w * s.perKg).toFixed(2);
    const ref = 'TP-' + Math.floor(1000 + Math.random() * 8999) + '-' + String.fromCharCode(65 + Math.floor(Math.random() * 26)) + String.fromCharCode(65 + Math.floor(Math.random() * 26));
    setQuote({ price, days: s.days, ref });
  }

  return (
    <>
      <h1 className="text-2xl font-semibold text-white">Create a shipment</h1>
      <p className="mt-1 text-sm text-slate-400">Get an instant quote and a tracking reference.</p>

      <form onSubmit={calc} className="mt-6 grid gap-4 sm:grid-cols-2">
        <Labeled label="Origin">
          <input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="City, Country" required className={inputCls} />
        </Labeled>
        <Labeled label="Destination">
          <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="City, Country" required className={inputCls} />
        </Labeled>
        <Labeled label="Weight (kg)">
          <input value={weight} onChange={(e) => setWeight(e.target.value)} type="number" min="0.1" step="0.1" className={inputCls} />
        </Labeled>
        <Labeled label="Service">
          <select value={svc} onChange={(e) => setSvc(e.target.value as any)} className={inputCls}>
            {SERVICES.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.days} days</option>)}
          </select>
        </Labeled>
        <div className="sm:col-span-2">
          <button type="submit" className="rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-brand/20 transition hover:bg-brand-soft">
            Get quote
          </button>
        </div>
      </form>

      {quote && (
        <div className="mt-6 overflow-hidden rounded-xl border border-brand/30 bg-brand/[0.06]">
          <div className="border-b border-brand/20 px-5 py-3 text-sm font-semibold text-white">Quote ready</div>
          <div className="grid gap-4 p-5 sm:grid-cols-3">
            <Field label="Estimated cost" value={`$${quote.price}`} />
            <Field label="Transit time" value={`${quote.days} business days`} />
            <Field label="Tracking ref" value={quote.ref} />
          </div>
          <div className="border-t border-white/5 px-5 py-4">
            <button onClick={onTracked} className="text-sm font-medium text-brand-soft hover:text-white">
              Go to tracking →
            </button>
          </div>
        </div>
      )}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Rates — service comparison table
// ─────────────────────────────────────────────────────────────────────────────
function RatesPanel({ onQuote }: { onQuote: () => void }) {
  return (
    <>
      <h1 className="text-2xl font-semibold text-white">Shipping rates</h1>
      <p className="mt-1 text-sm text-slate-400">Transparent pricing. Final cost depends on weight and destination.</p>

      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        {SERVICES.map((s) => (
          <div key={s.id} className="flex flex-col rounded-xl border border-white/5 bg-ink-850/60 p-5">
            <p className="text-sm font-semibold text-white">{s.name}</p>
            <p className="mt-2 text-3xl font-semibold text-white">
              ${s.base}
              <span className="text-sm font-normal text-slate-500"> base</span>
            </p>
            <ul className="mt-4 space-y-2 text-sm text-slate-400">
              <li>+ ${s.perKg.toFixed(2)} per kg</li>
              <li>{s.days} business days</li>
              <li>Insurance included</li>
            </ul>
            <button onClick={onQuote} className="mt-5 rounded-lg border border-white/10 bg-white/[0.03] py-2 text-sm text-slate-200 transition hover:bg-white/[0.07]">
              Get a quote
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Support — FAQ + contact form
// ─────────────────────────────────────────────────────────────────────────────
const FAQ = [
  ['Where is my package?', 'Enter your tracking code on the Track page for the latest scan and current hub.'],
  ['My tracking code isn’t found.', 'Codes can take up to 24 hours to appear after a label is created. Double-check for typos.'],
  ['Can I change the delivery address?', 'Address changes are possible while a parcel is still In transit. Contact us with your tracking ref.'],
  ['Do you ship internationally?', 'Yes — Standard, Express, and Priority services cover 180+ countries.'],
] as const;

function SupportPanel() {
  const [open, setOpen] = useState<number | null>(0);
  const [sent, setSent] = useState(false);

  return (
    <>
      <h1 className="text-2xl font-semibold text-white">Support</h1>
      <p className="mt-1 text-sm text-slate-400">Answers to common questions, or send us a message.</p>

      <div className="mt-6 space-y-2">
        {FAQ.map(([q, a], i) => (
          <div key={i} className="overflow-hidden rounded-xl border border-white/5 bg-ink-850/60">
            <button onClick={() => setOpen(open === i ? null : i)} className="flex w-full items-center justify-between px-5 py-3.5 text-left text-sm font-medium text-slate-200">
              {q}
              <span className={`text-slate-500 transition ${open === i ? 'rotate-45' : ''}`}>+</span>
            </button>
            {open === i && <p className="border-t border-white/5 px-5 py-3.5 text-sm text-slate-400">{a}</p>}
          </div>
        ))}
      </div>

      <div className="mt-8 rounded-xl border border-white/5 bg-ink-850/60 p-5">
        <p className="text-sm font-semibold text-white">Still need help?</p>
        {sent ? (
          <p className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
            Thanks — ticket <span className="font-mono">#{Math.floor(100000 + Math.random() * 899999)}</span> created. We’ll reply by email.
          </p>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); setSent(true); }} className="mt-3 grid gap-3 sm:grid-cols-2">
            <input required placeholder="Your name" className={inputCls} />
            <input required type="email" placeholder="Email" className={inputCls} />
            <textarea required placeholder="How can we help?" rows={3} className={`${inputCls} sm:col-span-2`} />
            <div className="sm:col-span-2">
              <button type="submit" className="rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-soft">
                Send message
              </button>
            </div>
          </form>
        )}
      </div>
    </>
  );
}

// Shared bits
const inputCls =
  'w-full rounded-lg border border-white/10 bg-ink-850 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/30';

function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs uppercase tracking-wide text-slate-500">{label}</span>
      {children}
    </label>
  );
}
