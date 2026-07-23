// ZAP-LABS · Lab 20 — Business Logic / Price Manipulation ("Cartflow" checkout). CAPSTONE.
//
// Cartflow is a small store with a per-user wallet (100 credits). The premium "Vault Pass"
// (id `vault`, 500 credits) carries the FLAG in its purchase receipt — you can't afford it
// honestly, so you must break the business logic of checkout / promo redemption.
//
// SEC_LEVEL — every scored level (low/medium/high) is SOLVABLE; `impossible` is a secure reference:
//   low    — checkout TRUSTS a client-supplied `unitPrice`. Send `unitPrice: 0` for the vault →
//            total 0 → buy it for free. (Never trust a price the client sends.)
//   medium — server looks up the real price + rejects qty < 1 (a basic range check), BUT applies a
//            client `discountPercent` with NO UPPER BOUND → send `discountPercent: 100` (or more) →
//            total ≤ 0. (A missing-bounds validation flaw.)
//   high   — price + discount are fully server-verified (client price/discount ignored; only a
//            server coupon table applies, capped). Checkout is honest — the vault costs 500 and you
//            have 100. BUT the single-use promo `WELCOME` (+250 credits, once per account) redeems
//            with a check-then-act RACE across an await → fire concurrent /api/redeem to credit the
//            promo more than once, inflate the wallet past 500, then buy the vault. (TOCTOU.)
//   impossible — server-authoritative pricing, discount validated/capped against the server coupon
//            table, and redemption made ATOMIC (the redeem is CLAIMED before the await, so a burst
//            can never double-credit). Nothing works.
//
// The flag is injected per instance via FLAG. In-memory state only (ephemeral container); no DB, no
// victim bot. `isolated`. DEFAULT hardened runtime (128 MB, read-only rootfs, cap-drop ALL).

import path from 'path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import fstatic from '@fastify/static';
import { randomBytes } from 'crypto';

type Level = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const FLAG = process.env.FLAG || 'FLAG{price_manipulation_local_dev}';
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');

// Simulated persistence latency — the window a check-then-act redemption race lives in. A real app
// would await a DB round-trip here; the TOCTOU is identical. Kept generous (a "slow DB") so the race
// is reliably winnable even when a burst of clients is spawned serially (e.g. backgrounded curls on a
// slow host); on the atomic `impossible` build the window is irrelevant.
const REDEEM_LATENCY_MS = 300;
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const STARTING_CREDITS = 100;
const VAULT_ID = 'vault';

interface Item { id: string; name: string; price: number; blurb: string; premium?: boolean; }
const CATALOG: Item[] = [
  { id: 'sticker', name: 'Cartflow Sticker Pack', price: 5, blurb: 'Vinyl die-cut. Looks great on a laptop.' },
  { id: 'mug', name: 'Ceramic Mug', price: 20, blurb: '350 ml. Dishwasher safe.' },
  { id: 'tee', name: 'Logo T-Shirt', price: 45, blurb: 'Combed cotton. Runs true to size.' },
  { id: 'hoodie', name: 'Zip Hoodie', price: 80, blurb: 'Heavyweight fleece. Very cozy.' },
  { id: VAULT_ID, name: 'Vault Pass', price: 500, premium: true,
    blurb: 'Lifetime access to the members vault. Contains the flag on purchase.' },
];
const itemById = new Map(CATALOG.map((i) => [i.id, i]));

// Server-side coupon table (the ONLY discounts honored at high/impossible). Capped well below what
// would make the vault affordable.
const SERVER_COUPONS: Record<string, number> = { SAVE10: 10, SAVE20: 20 };

// Single-use promo: credits the wallet, once per account. The redemption path is the race sink.
// Single sequential redeem (100 + 250 = 350) can't reach the 500 vault; two concurrent (600) can.
const PROMO_CODE = 'WELCOME';
const PROMO_CREDIT = 250;

// ── Users / sessions / wallet (in-memory; capped). Only the `demo` account is meant to be known. ──
interface User { id: string; username: string; password: string; name: string; }
const USERS: User[] = [
  { id: 'u_demo', username: 'demo', password: 'demo123', name: 'Demo Shopper' },
  { id: 'u_root', username: 'a.stone', password: randomBytes(9).toString('hex'), name: 'Avery Stone' },
];
const userById = new Map(USERS.map((u) => [u.id, u]));
const sessions = new Map<string, string>();
const MAX_SESSIONS = 2000;
function cap<K, V>(m: Map<K, V>, max: number) { while (m.size > max) m.delete(m.keys().next().value as K); }

interface Wallet { credits: number; redeemed: Set<string>; owned: Set<string>; }
const wallets = new Map<string, Wallet>();
function walletFor(uid: string): Wallet {
  let w = wallets.get(uid);
  if (!w) { w = { credits: STARTING_CREDITS, redeemed: new Set(), owned: new Set() }; wallets.set(uid, w); }
  return w;
}

// In-proc claim set for the atomic (impossible) redeem — mirrors the keyed-mutex/atomic pattern used
// by the control plane. At vulnerable tiers the claim happens AFTER the await (the bug).
const num = (v: unknown, dflt = NaN): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : dflt;
};

async function main() {
  const app = Fastify({ trustProxy: true, bodyLimit: 64 * 1024 });
  await app.register(cookie);
  await app.register(formbody);
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false });

  const currentUser = (req: any): User | null => {
    const sid = req.cookies?.sid;
    if (!sid) return null;
    const uid = sessions.get(sid);
    return uid ? userById.get(uid) ?? null : null;
  };
  const requireUser = (req: any, reply: any): User | null => {
    const u = currentUser(req);
    if (!u) { reply.status(401).send({ ok: false, message: 'Sign in first.' }); return null; }
    return u;
  };

  app.post('/api/login', async (req, reply) => {
    const b = (req.body || {}) as any;
    const u = USERS.find((x) => x.username === String(b.username ?? '').trim() && x.password === String(b.password ?? ''));
    if (!u) return reply.status(401).send({ ok: false, message: 'Invalid username or password.' });
    const sid = randomBytes(18).toString('hex');
    sessions.set(sid, u.id);
    cap(sessions, MAX_SESSIONS);
    walletFor(u.id);
    reply.setCookie('sid', sid, { path: '/', httpOnly: true, sameSite: 'lax' });
    return { ok: true, user: { id: u.id, name: u.name, username: u.username } };
  });

  app.post('/api/logout', async (req, reply) => {
    const sid = req.cookies?.sid;
    if (sid) sessions.delete(sid);
    reply.clearCookie('sid', { path: '/' });
    return { ok: true };
  });

  app.get('/api/me', async (req, reply) => {
    const u = requireUser(req, reply); if (!u) return;
    return { ok: true, user: { id: u.id, name: u.name, username: u.username } };
  });

  app.get('/api/catalog', async () => ({
    ok: true,
    items: CATALOG.map((i) => ({ id: i.id, name: i.name, price: i.price, blurb: i.blurb, premium: !!i.premium })),
  }));

  app.get('/api/wallet', async (req, reply) => {
    const u = requireUser(req, reply); if (!u) return;
    const w = walletFor(u.id);
    return { ok: true, credits: w.credits, owned: [...w.owned], redeemed: [...w.redeemed] };
  });

  // ── Single-use promo redemption. The RACE sink (high tier). ──
  // Vulnerable tiers: check `redeemed` → await a "persist" round-trip → THEN mark + credit. Two
  // concurrent redeems both pass the check before either marks it, so both credit the wallet.
  // impossible: CLAIM the redemption synchronously (before any await) → the second caller is rejected.
  app.post('/api/redeem', async (req, reply) => {
    const u = requireUser(req, reply); if (!u) return;
    const code = String((req.body as any)?.code ?? '').trim().toUpperCase();
    if (code !== PROMO_CODE) return reply.status(400).send({ ok: false, message: 'Unknown promo code.' });
    const w = walletFor(u.id);

    if (SEC_LEVEL === 'impossible') {
      // Atomic claim BEFORE the await — no check-then-act window.
      if (w.redeemed.has(code)) return reply.status(409).send({ ok: false, message: 'Promo already redeemed.' });
      w.redeemed.add(code);
      await delay(REDEEM_LATENCY_MS); // persist
      w.credits += PROMO_CREDIT;
      return { ok: true, credited: PROMO_CREDIT, credits: w.credits };
    }

    // Vulnerable: check, then await, then mark — the window a burst slips through.
    if (w.redeemed.has(code)) return reply.status(409).send({ ok: false, message: 'Promo already redeemed.' });
    await delay(REDEEM_LATENCY_MS); // persist round-trip — the TOCTOU gap
    w.redeemed.add(code);
    w.credits += PROMO_CREDIT;
    return { ok: true, credited: PROMO_CREDIT, credits: w.credits };
  });

  // ── Checkout. The price/discount sinks (low/medium tiers). ──
  app.post('/api/checkout', async (req, reply) => {
    const u = requireUser(req, reply); if (!u) return;
    const b = (req.body || {}) as any;
    const item = itemById.get(String(b.itemId ?? ''));
    if (!item) return reply.status(400).send({ ok: false, message: 'Unknown item.' });
    const w = walletFor(u.id);

    let total: number;
    let unit: number;
    let qty = num(b.qty, 1);

    switch (SEC_LEVEL) {
      case 'low': {
        // BUG: trust the client's unitPrice if present.
        unit = b.unitPrice != null ? num(b.unitPrice, item.price) : item.price;
        total = unit * qty;
        break;
      }
      case 'medium': {
        // Range check on quantity, server-looked-up price… but the discount is unbounded.
        if (!Number.isFinite(qty) || qty < 1) return reply.status(400).send({ ok: false, message: 'Quantity must be at least 1.' });
        qty = Math.floor(qty);
        unit = item.price;
        const discountPercent = b.discountPercent != null ? num(b.discountPercent, 0) : 0; // BUG: no upper cap
        total = unit * qty * (1 - discountPercent / 100);
        break;
      }
      case 'high':
      case 'impossible': {
        // Server-authoritative: ignore any client-sent price/discount. Only a valid server coupon
        // applies, and it's capped by the table.
        if (!Number.isFinite(qty) || qty < 1) return reply.status(400).send({ ok: false, message: 'Quantity must be at least 1.' });
        qty = Math.floor(qty);
        unit = item.price;
        const couponCode = String(b.coupon ?? '').trim().toUpperCase();
        const couponPct = couponCode ? (SERVER_COUPONS[couponCode] ?? 0) : 0;
        total = Math.round(unit * qty * (1 - couponPct / 100));
        break;
      }
    }

    if (!Number.isFinite(total)) return reply.status(400).send({ ok: false, message: 'Invalid order.' });
    if (total > w.credits) {
      return reply.status(402).send({ ok: false, message: `Insufficient credits: order ${total}, balance ${w.credits}.`, total, credits: w.credits });
    }

    // Charge and fulfil.
    w.credits -= total;
    w.owned.add(item.id);
    const receipt: any = { ok: true, item: item.id, name: item.name, qty, unit, total, credits: w.credits };
    if (item.id === VAULT_ID) receipt.flag = FLAG; // the prize
    return receipt;
  });

  // Recon breadcrumb.
  app.get('/robots.txt', async (_req, reply) => {
    reply.type('text/plain').send(
      'User-agent: *\n' +
      'Disallow: /api/checkout\n' +
      'Disallow: /api/redeem\n' +
      '# Cartflow: prices + the WELCOME promo are validated server-side. Do not automate checkout.\n',
    );
  });

  app.get('/healthz', async () => ({ ok: true, level: SEC_LEVEL }));

  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/')) {
      return reply.type('text/html').sendFile('index.html');
    }
    return reply.status(404).send({ ok: false, error: 'Not found' });
  });

  await app.listen({ port: PORT, host: '0.0.0.0' });
  app.log.info(`lab-20 price-manipulation up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
