import { useEffect, useState } from 'react';
import { search, type Product } from '../api';

const FLAG_RE = /FLAG\{[^}]+\}/;
type Tab = 'catalog' | 'deals' | 'orders' | 'support';
const NAV: [Tab, string][] = [
  ['catalog', 'Catalog'],
  ['deals', 'Deals'],
  ['orders', 'Orders'],
  ['support', 'Support'],
];

export default function StoreView() {
  const [tab, setTab] = useState<Tab>('catalog');
  const [cart, setCart] = useState<{ name: string; price: number }[]>([]);
  const add = (name: string, price: number) => setCart((c) => [...c, { name, price }]);

  return (
    <div className="min-h-screen">
      {/* ── Top bar ── */}
      <header className="sticky top-0 z-10 border-b border-white/5 bg-ink-900/80 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-3.5">
          <button onClick={() => setTab('catalog')} className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand text-white">
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M6 2 3 6v14a2 2 0 002 2h14a2 2 0 002-2V6l-3-4z" /><path d="M3 6h18" /><path d="M16 10a4 4 0 01-8 0" />
              </svg>
            </span>
            <span className="text-lg font-semibold tracking-tight text-white">ShopFront</span>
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
            <button onClick={() => setTab('orders')} className="relative ml-1 grid h-9 w-9 place-items-center rounded-lg text-slate-300 transition hover:bg-white/5">
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="9" cy="21" r="1" /><circle cx="20" cy="21" r="1" /><path d="M1 1h4l2.7 13.4a2 2 0 002 1.6h9.7a2 2 0 002-1.6L23 6H6" />
              </svg>
              {cart.length > 0 && (
                <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-brand px-1 text-[10px] font-bold text-white">
                  {cart.length}
                </span>
              )}
            </button>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-10">
        {tab === 'catalog' && <CatalogPanel onAdd={add} />}
        {tab === 'deals' && <DealsPanel onAdd={add} />}
        {tab === 'orders' && <OrdersPanel cart={cart} onClear={() => setCart([])} onShop={() => setTab('catalog')} />}
        {tab === 'support' && <SupportPanel />}
        <p className="mt-12 text-center text-[11px] text-slate-600">ShopFront v2 · storefront demo</p>
      </main>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Deterministic "product metadata" derived from the name, so cards look like a
// real store even though the API only returns name + blurb.
// ─────────────────────────────────────────────────────────────────────────────
function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}
const GLYPHS = [
  'M4 7h16v10H4z M4 10h16', // box
  'M12 2l3 6 6 .5-4.5 4 1.5 6L12 15l-6 3.5 1.5-6L3 8.5 9 8z', // star item
  'M6 3h12v18l-6-4-6 4z', // tag
  'M3 12a9 9 0 1018 0 9 9 0 10-18 0 M12 7v5l3 2', // clock/gadget
];
const SWATCHES = [
  ['from-indigo-500/30 to-sky-500/20', 'text-sky-200'],
  ['from-emerald-500/30 to-teal-500/20', 'text-emerald-200'],
  ['from-amber-500/30 to-orange-500/20', 'text-amber-200'],
  ['from-fuchsia-500/30 to-pink-500/20', 'text-pink-200'],
] as const;
function meta(name: string) {
  const h = hash(name);
  const price = 12 + (h % 188);
  const rating = (35 + (h % 15)) / 10; // 3.5 – 4.9
  const reviews = 8 + (h % 240);
  const glyph = GLYPHS[h % GLYPHS.length];
  const [grad, ink] = SWATCHES[(h >>> 3) % SWATCHES.length];
  return { price, rating, reviews, glyph, grad, ink };
}

function Stars({ rating }: { rating: number }) {
  return (
    <span className="inline-flex items-center gap-0.5 text-amber-300">
      {[0, 1, 2, 3, 4].map((i) => (
        <svg key={i} viewBox="0 0 20 20" className={`h-3.5 w-3.5 ${i < Math.round(rating) ? 'fill-current' : 'fill-white/10'}`}>
          <path d="M10 1l2.6 5.3 5.9.9-4.3 4.1 1 5.8L10 14.9 4.8 17.2l1-5.8L1.5 7.2l5.9-.9z" />
        </svg>
      ))}
      <span className="ml-1 text-[11px] text-slate-500">{rating.toFixed(1)}</span>
    </span>
  );
}

function ProductCard({ p, onAdd }: { p: Product; onAdd: (n: string, price: number) => void }) {
  const isFlag = FLAG_RE.test(p.blurb);
  const m = meta(p.name);
  const [added, setAdded] = useState(false);
  return (
    <div className={`flex flex-col overflow-hidden rounded-xl border transition ${isFlag ? 'border-brand/50 bg-brand/[0.07]' : 'border-white/5 bg-ink-850/60 hover:border-white/10'}`}>
      <div className={`grid h-28 place-items-center bg-gradient-to-br ${isFlag ? 'from-brand/30 to-emerald-500/10' : m.grad}`}>
        {isFlag ? (
          <span className="text-4xl">🔓</span>
        ) : (
          <svg viewBox="0 0 24 24" className={`h-10 w-10 ${m.ink}`} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            {m.glyph.split(' M').map((d, i) => <path key={i} d={(i ? 'M' : '') + d} />)}
          </svg>
        )}
      </div>
      <div className="flex flex-1 flex-col p-4">
        <h3 className="font-medium text-white">{p.name}</h3>
        {isFlag ? (
          <p className="mt-1 break-all font-mono text-sm text-brand-soft">{p.blurb}</p>
        ) : (
          <>
            <p className="mt-1 line-clamp-2 text-sm text-slate-400">{p.blurb}</p>
            <div className="mt-2"><Stars rating={m.rating} /> <span className="text-[11px] text-slate-600">({m.reviews})</span></div>
            <div className="mt-auto flex items-center justify-between pt-4">
              <span className="text-lg font-semibold text-white">${m.price}</span>
              <button
                onClick={() => { onAdd(p.name, m.price); setAdded(true); setTimeout(() => setAdded(false), 1200); }}
                className="rounded-lg bg-brand px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-soft"
              >
                {added ? 'Added ✓' : 'Add to cart'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Catalog — the vulnerable search (unchanged behaviour; this is the lab's target)
// ─────────────────────────────────────────────────────────────────────────────
function CatalogPanel({ onAdd }: { onAdd: (n: string, price: number) => void }) {
  const [term, setTerm] = useState('');
  const [legacy, setLegacy] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ran, setRan] = useState(false);

  useEffect(() => { void run(''); }, []);

  async function run(q: string) {
    setBusy(true);
    setError(null);
    const res = await search(q, { legacy });
    setBusy(false);
    setRan(true);
    setProducts(res.products);
    if (!res.ok) setError(res.error || 'Search failed.');
  }

  const flag = products.map((p) => p.blurb).find((b) => FLAG_RE.test(b))?.match(FLAG_RE)?.[0] ?? null;

  return (
    <>
      <h1 className="text-2xl font-semibold text-white">Browse the catalog</h1>
      <p className="mt-1 text-sm text-slate-400">Search our products by name.</p>

      <form onSubmit={(e) => { e.preventDefault(); void run(term); }} className="mt-6 flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500">⌕</span>
          <input
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder={legacy ? 'Filter by category…' : 'Search products…'}
            autoComplete="off"
            spellCheck={false}
            className="w-full rounded-lg border border-white/10 bg-ink-850 py-2.5 pl-9 pr-3.5 text-sm text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/30"
          />
        </div>
        <button type="submit" disabled={busy} className="flex items-center justify-center gap-2 rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-brand/20 transition hover:bg-brand-soft disabled:opacity-60">
          {busy && <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />}
          Search
        </button>
      </form>

      <label className="mt-3 flex items-center gap-2 text-xs text-slate-500">
        <input type="checkbox" checked={legacy} onChange={(e) => setLegacy(e.target.checked)} className="h-3.5 w-3.5 rounded border-white/20 bg-ink-850 accent-brand" />
        Use legacy category search <span className="text-slate-600">(/api/legacy/products)</span>
      </label>

      {error && (
        <div className="mt-6 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 font-mono text-xs text-rose-200">
          db error: {error}
        </div>
      )}

      {flag && <FlagBanner flag={flag} />}

      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {products.map((p, i) => <ProductCard key={i} p={p} onAdd={onAdd} />)}
      </div>

      {ran && !busy && products.length === 0 && !error && (
        <p className="mt-10 text-center text-sm text-slate-500">No products matched your search.</p>
      )}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Deals — curated discounts (static)
// ─────────────────────────────────────────────────────────────────────────────
const DEALS: Product[] = [
  { name: 'Aurora Desk Lamp', blurb: 'Warm-dimming LED desk lamp with a USB-C passthrough.' },
  { name: 'Halcyon Headphones', blurb: 'Over-ear ANC headphones tuned for long focus sessions.' },
  { name: 'Pulse Mechanical Keyboard', blurb: 'Hot-swap 75% board with PBT keycaps.' },
  { name: 'Cirrus Webcam 2K', blurb: 'Sharp 1440p webcam with a privacy shutter.' },
  { name: 'Beacon Standing Mat', blurb: 'Anti-fatigue mat for sit/stand desks.' },
  { name: 'Nimbus Wireless Mouse', blurb: 'Silent-click ergonomic mouse with a 70-day battery.' },
];
function DealsPanel({ onAdd }: { onAdd: (n: string, price: number) => void }) {
  return (
    <>
      <div className="rounded-xl border border-brand/20 bg-brand/[0.06] px-5 py-4">
        <p className="text-sm font-semibold text-white">🔥 Mid-season sale — up to 30% off</p>
        <p className="mt-0.5 text-sm text-slate-400">Prices shown already include the discount. Limited stock.</p>
      </div>
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {DEALS.map((p, i) => {
          const m = meta(p.name);
          const was = Math.round(m.price / 0.7);
          return (
            <div key={i} className="flex flex-col overflow-hidden rounded-xl border border-white/5 bg-ink-850/60">
              <div className={`relative grid h-28 place-items-center bg-gradient-to-br ${m.grad}`}>
                <span className="absolute left-2 top-2 rounded-md bg-rose-500/90 px-1.5 py-0.5 text-[10px] font-bold text-white">-30%</span>
                <svg viewBox="0 0 24 24" className={`h-10 w-10 ${m.ink}`} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  {m.glyph.split(' M').map((d, j) => <path key={j} d={(j ? 'M' : '') + d} />)}
                </svg>
              </div>
              <div className="flex flex-1 flex-col p-4">
                <h3 className="font-medium text-white">{p.name}</h3>
                <p className="mt-1 line-clamp-2 text-sm text-slate-400">{p.blurb}</p>
                <div className="mt-auto flex items-center justify-between pt-4">
                  <span className="flex items-baseline gap-1.5">
                    <span className="text-lg font-semibold text-white">${m.price}</span>
                    <span className="text-xs text-slate-600 line-through">${was}</span>
                  </span>
                  <button onClick={() => onAdd(p.name, m.price)} className="rounded-lg bg-brand px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-soft">
                    Add to cart
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Orders — cart + (empty) order history
// ─────────────────────────────────────────────────────────────────────────────
function OrdersPanel({ cart, onClear, onShop }: { cart: { name: string; price: number }[]; onClear: () => void; onShop: () => void }) {
  const total = cart.reduce((s, i) => s + i.price, 0);
  const [placed, setPlaced] = useState(false);
  return (
    <>
      <h1 className="text-2xl font-semibold text-white">Your cart</h1>
      {cart.length === 0 && !placed ? (
        <div className="mt-6 rounded-xl border border-white/5 bg-ink-850/60 p-10 text-center">
          <p className="text-sm text-slate-400">Your cart is empty.</p>
          <button onClick={onShop} className="mt-4 rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-soft">
            Browse the catalog
          </button>
        </div>
      ) : placed ? (
        <div className="mt-6 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-6 text-sm text-emerald-200">
          Order placed! A confirmation was sent to your email. 🎉
        </div>
      ) : (
        <div className="mt-6 overflow-hidden rounded-xl border border-white/5 bg-ink-850/60">
          <ul className="divide-y divide-white/5">
            {cart.map((it, i) => (
              <li key={i} className="flex items-center justify-between px-5 py-3.5 text-sm">
                <span className="text-slate-200">{it.name}</span>
                <span className="font-medium text-white">${it.price}</span>
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-between border-t border-white/10 px-5 py-4">
            <span className="text-sm text-slate-400">Total</span>
            <span className="text-lg font-semibold text-white">${total}</span>
          </div>
          <div className="flex gap-3 border-t border-white/5 px-5 py-4">
            <button onClick={() => { setPlaced(true); onClear(); }} className="rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-soft">
              Checkout
            </button>
            <button onClick={onClear} className="rounded-lg border border-white/10 bg-white/[0.03] px-4 py-2.5 text-sm text-slate-300 transition hover:bg-white/[0.07]">
              Clear
            </button>
          </div>
        </div>
      )}

      <h2 className="mt-10 text-sm font-semibold uppercase tracking-wide text-slate-500">Order history</h2>
      <p className="mt-2 rounded-xl border border-white/5 bg-ink-850/40 px-5 py-4 text-sm text-slate-500">
        No past orders on this account.
      </p>
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Support — FAQ
// ─────────────────────────────────────────────────────────────────────────────
const FAQ = [
  ['How long does shipping take?', 'Standard orders arrive in 4–6 business days. Express and Priority are faster.'],
  ['What is your return policy?', 'Unused items can be returned within 30 days for a full refund.'],
  ['Do you price match?', 'Yes — contact support within 14 days of purchase with a competitor link.'],
  ['How do I track my order?', 'Every order ships with a tracking code you can follow at our carrier, TrackPoint.'],
] as const;
function SupportPanel() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <>
      <h1 className="text-2xl font-semibold text-white">Help center</h1>
      <p className="mt-1 text-sm text-slate-400">Common questions about orders, shipping, and returns.</p>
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
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// The captured flag banner (unchanged wording)
// ─────────────────────────────────────────────────────────────────────────────
function FlagBanner({ flag }: { flag: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(flag);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard may be blocked; the value is visible in the grid anyway */
    }
  }
  return (
    <section className="mt-6 overflow-hidden rounded-xl border border-brand/30 bg-brand/[0.06]">
      <div className="flex items-center gap-2 border-b border-brand/20 px-5 py-3">
        <span className="grid h-6 w-6 place-items-center rounded-md bg-emerald-500/20 text-emerald-300">✓</span>
        <h2 className="text-sm font-semibold text-white">Injection succeeded — protected value extracted</h2>
      </div>
      <div className="p-5">
        <p className="text-xs uppercase tracking-wide text-slate-400">Captured flag</p>
        <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-center">
          <code className="flex-1 break-all rounded-lg border border-dashed border-brand/40 bg-ink-900 px-4 py-3 font-mono text-sm text-brand-soft">
            {flag}
          </code>
          <button onClick={copy} className="shrink-0 rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-soft">
            {copied ? 'Copied!' : 'Copy flag'}
          </button>
        </div>
        <p className="mt-5 rounded-lg border border-white/5 bg-white/[0.02] px-4 py-3 text-sm leading-relaxed text-slate-300">
          <span className="font-semibold text-white">Next step:</span> return to{' '}
          <span className="font-semibold text-brand-soft">ZAP-LABS</span> and paste this
          flag into the lab's <span className="font-semibold">Submit</span> box to score.
          This page only reveals the flag — ZAP-LABS validates it.
        </p>
      </div>
    </section>
  );
}
