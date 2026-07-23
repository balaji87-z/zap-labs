import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  login, logout, me, getCatalog, getWallet, redeem, checkout,
  type ApiResult, type Item, type User, type WalletState,
} from './api';
import FlagBanner from './components/FlagBanner';

const flagFrom = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v : JSON.stringify(v ?? '');
  return (s.match(/FLAG\{[^}]+\}/) || [null])[0];
};

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void me().then((u) => { setUser(u); setReady(true); });
  }, []);
  if (!ready) return <div className="grid min-h-screen place-items-center text-slate-500">Loading Cartflow…</div>;
  if (!user) return <LoginScreen onLogin={setUser} />;
  return <Store user={user} onLogout={() => setUser(null)} />;
}

function Logo() {
  return <span className="grid h-9 w-9 place-items-center rounded-lg bg-brand font-extrabold text-ink-950">C</span>;
}
function Brand() {
  return (
    <div>
      <div className="font-semibold text-white">Cart<span className="text-brand-soft">flow</span></div>
      <div className="text-xs text-slate-500">Store &amp; checkout</div>
    </div>
  );
}

function LoginScreen({ onLogin }: { onLogin: (u: User) => void }) {
  const [username, setUsername] = useState('demo');
  const [password, setPassword] = useState('demo123');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    const r = await login(username.trim(), password);
    setBusy(false);
    if (r.ok && r.user) onLogin(r.user);
    else setErr(r.message || 'Sign in failed.');
  }
  return (
    <div className="grid min-h-screen place-items-center px-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-3"><Logo /><Brand /></div>
        <form onSubmit={submit} className="space-y-3 rounded-2xl border border-ink-700/70 bg-ink-900/50 p-6">
          <h1 className="text-sm font-semibold text-white">Sign in</h1>
          <div>
            <label className="block text-xs uppercase tracking-wide text-slate-500">Username</label>
            <input value={username} onChange={(e) => setUsername(e.target.value)} className="mt-1 w-full rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 text-sm text-white outline-none focus:border-brand" />
          </div>
          <div>
            <label className="block text-xs uppercase tracking-wide text-slate-500">Password</label>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 w-full rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 text-sm text-white outline-none focus:border-brand" />
          </div>
          {err && <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{err}</p>}
          <button disabled={busy} className="w-full rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft disabled:opacity-60">
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
          <p className="rounded-lg border border-ink-700 bg-ink-950/60 px-3 py-2 text-xs text-slate-400">
            Shopper account — <span className="font-mono text-brand-soft">demo</span> / <span className="font-mono text-brand-soft">demo123</span>
          </p>
        </form>
      </div>
    </div>
  );
}

function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl border border-ink-700/70 bg-ink-900/50 p-5 ${className}`}>{children}</div>;
}
function StatusBadge({ status }: { status: number }) {
  const ok = status >= 200 && status < 300;
  const cls = ok ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : 'border-red-500/40 bg-red-500/10 text-red-300';
  return <span className={`rounded-full border px-2 py-0.5 font-mono text-[11px] ${cls}`}>HTTP {status}</span>;
}

function Store({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [catalog, setCatalog] = useState<Item[]>([]);
  const [wallet, setWallet] = useState<WalletState | null>(null);
  const [result, setResult] = useState<ApiResult | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const refreshWallet = async () => setWallet(await getWallet());
  useEffect(() => { void getCatalog().then(setCatalog); void refreshWallet(); }, []);

  const flag = result ? flagFrom(result.data) : null;

  async function doLogout() { await logout(); onLogout(); }

  // Craft-and-send a checkout body; show the raw response + refresh the wallet.
  async function sendCheckout(body: Record<string, unknown>, label: string) {
    setNote(label);
    const r = await checkout(body);
    setResult(r);
    await refreshWallet();
  }

  // Fire N concurrent redeems — the client tool for the redemption race.
  async function raceRedeem(n: number) {
    setNote(`Fired ${n} concurrent redeems of WELCOME`);
    const rs = await Promise.all(Array.from({ length: n }, () => redeem('WELCOME')));
    const ok = rs.filter((r) => r.ok).length;
    setResult({ ok: true, status: 200, data: { raced: n, credited: ok, note: `${ok}/${n} redeems credited` } });
    await refreshWallet();
  }

  return (
    <div className="min-h-screen">
      <header className="border-b border-ink-700/70 bg-ink-900/40">
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-6 py-4">
          <Logo /><div className="mr-auto"><Brand /></div>
          {wallet && (
            <span className="rounded-full border border-brand/40 bg-brand/10 px-3 py-1 font-mono text-xs text-brand-soft">
              {wallet.credits} credits
            </span>
          )}
          <span className="text-xs text-slate-400">{user.name}</span>
          <button onClick={doLogout} className="rounded-lg border border-ink-600 px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-brand hover:text-white">Sign out</button>
        </div>
      </header>

      <main className="mx-auto grid max-w-5xl gap-6 px-6 py-8 lg:grid-cols-[1.2fr_1fr]">
        <div className="space-y-4">
          <div>
            <h1 className="text-2xl font-semibold text-white">Store</h1>
            <p className="mt-1 text-sm text-slate-400">
              You have store credits to spend. The premium <span className="text-brand-soft">Vault Pass</span> unlocks
              the members vault. See <span className="font-mono text-brand-soft">/robots.txt</span>.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {catalog.map((it) => (
              <div key={it.id} className={`rounded-2xl border p-4 ${it.premium ? 'border-brand/50 bg-brand/5' : 'border-ink-700/70 bg-ink-900/50'}`}>
                <div className="flex items-baseline justify-between">
                  <h3 className="font-semibold text-white">{it.name}</h3>
                  <span className="font-mono text-sm text-brand-soft">{it.price}</span>
                </div>
                <p className="mt-1 text-xs text-slate-400">{it.blurb}</p>
                <button
                  onClick={() => sendCheckout({ itemId: it.id, qty: 1 }, `Buy ${it.name} at list price`)}
                  className="mt-3 w-full rounded-lg border border-ink-600 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-brand hover:text-white"
                >
                  {wallet?.owned.includes(it.id) ? 'Owned — buy again' : `Buy for ${it.price}`}
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="space-y-4">
          <CheckoutConsole onSend={sendCheckout} />
          <PromoPanel onRedeemOnce={async () => { setNote('Redeem WELCOME once'); const r = await redeem('WELCOME'); setResult(r); await refreshWallet(); }} onRace={raceRedeem} />

          {result && (
            <Card>
              <div className="mb-2 flex items-center gap-2">
                <StatusBadge status={result.status} />
                {note && <span className="truncate text-[11px] text-slate-500">{note}</span>}
              </div>
              <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-slate-200">
                {JSON.stringify(result.data, null, 2)}
              </pre>
            </Card>
          )}
          {flag && <FlagBanner flag={flag} heading="Bought the Vault Pass without paying for it (business-logic flaw)" />}
        </div>
      </main>
    </div>
  );
}

// A tiny "request builder" so you can add attacker-controlled fields to the checkout body.
function CheckoutConsole({ onSend }: { onSend: (body: Record<string, unknown>, label: string) => void }) {
  const [itemId, setItemId] = useState('vault');
  const [qty, setQty] = useState('1');
  const [unitPrice, setUnitPrice] = useState('');
  const [discountPercent, setDiscountPercent] = useState('');
  const [coupon, setCoupon] = useState('');

  function send() {
    const body: Record<string, unknown> = { itemId, qty: Number(qty) };
    if (unitPrice.trim() !== '') body.unitPrice = Number(unitPrice);
    if (discountPercent.trim() !== '') body.discountPercent = Number(discountPercent);
    if (coupon.trim() !== '') body.coupon = coupon.trim();
    onSend(body, `POST /api/checkout ${JSON.stringify(body)}`);
  }

  const field = (label: string, val: string, set: (s: string) => void, ph: string) => (
    <div>
      <label className="block text-[11px] uppercase tracking-wide text-slate-500">{label}</label>
      <input value={val} onChange={(e) => set(e.target.value)} placeholder={ph} spellCheck={false}
        className="mt-1 w-full rounded-lg border border-ink-600 bg-ink-950 px-2.5 py-1.5 font-mono text-xs text-white outline-none focus:border-brand" />
    </div>
  );

  return (
    <Card>
      <h2 className="text-sm font-semibold text-white">Checkout console</h2>
      <p className="mt-1 text-[11px] text-slate-500">Craft the POST /api/checkout body. Empty fields are omitted.</p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {field('itemId', itemId, setItemId, 'vault')}
        {field('qty', qty, setQty, '1')}
        {field('unitPrice', unitPrice, setUnitPrice, '(client price)')}
        {field('discountPercent', discountPercent, setDiscountPercent, '(0–?)')}
        {field('coupon', coupon, setCoupon, 'SAVE20')}
      </div>
      <button onClick={send} className="mt-3 w-full rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft">
        Send checkout
      </button>
    </Card>
  );
}

function PromoPanel({ onRedeemOnce, onRace }: { onRedeemOnce: () => void; onRace: (n: number) => void }) {
  return (
    <Card>
      <h2 className="text-sm font-semibold text-white">Promo: WELCOME</h2>
      <p className="mt-1 text-[11px] text-slate-500">A single-use welcome credit (once per account).</p>
      <div className="mt-3 flex gap-2">
        <button onClick={onRedeemOnce} className="flex-1 rounded-lg border border-ink-600 px-3 py-2 text-xs font-medium text-slate-200 hover:border-brand hover:text-white">
          Redeem once
        </button>
        <button onClick={() => onRace(20)} className="flex-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-200 hover:bg-amber-500/20">
          ⚡ Redeem ×20 (concurrent)
        </button>
      </div>
    </Card>
  );
}
