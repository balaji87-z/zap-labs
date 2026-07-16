// ZAP-LABS · shared headless-victim bot (real Chromium via Playwright).
//
// Replaces the old jsdom simulation: the "victim" (support agent / moderator / reviewer /
// admin, per lab) opens a reported link in a REAL browser, so any XSS payload behaves
// exactly as it would against a human — every vector executes (<script>, <img onerror>,
// <svg onload>, <details ontoggle>, fetch/XHR beacons, …), CSP is really enforced, and
// HttpOnly cookies are truly hidden from document.cookie. That makes these labs faithful
// to real browser behaviour instead of jsdom's partial DOM.
//
// One Chromium process is launched lazily and shared; each visit runs in a fresh, cookie-
// isolated context (like a clean incognito window). Concurrency is capped so a burst of
// /api/report calls can't spawn unbounded browser contexts and exhaust the container.

import { chromium, type Browser } from 'playwright';

const MAX_CONCURRENT_BOTS = 2;
let botsInFlight = 0;
let browserPromise: Promise<Browser> | null = null;

function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    // --no-sandbox: the container already drops all caps + no-new-privileges, and
    //   Chromium's own sandbox needs privileges we intentionally don't grant.
    // --disable-dev-shm-usage: write shared memory under /tmp, not a tiny /dev/shm.
    browserPromise = chromium.launch({
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    });
  }
  return browserPromise;
}

export interface VisitOptions {
  port: number;
  /** path + search + hash to open on the lab's own origin (e.g. "/search?q=…") */
  path: string;
  /** the flag value planted in the victim's `flag` session cookie */
  flag: string;
  /** true on the `impossible` tier — the cookie is HttpOnly (unreadable from JS) */
  httpOnly: boolean;
  /** how long to let an injected beacon complete before tearing the page down */
  waitMs?: number;
}

// Opens `path` in a fresh browser context carrying the flag cookie, so a working XSS
// payload actually runs in a real browser. Returns false if the bot pool is at capacity
// (the caller replies 429 "try again"), matching the old jsdom bot's contract.
export async function botVisit(opts: VisitOptions): Promise<boolean> {
  if (botsInFlight >= MAX_CONCURRENT_BOTS) return false;
  botsInFlight++;
  try {
    const base = `http://127.0.0.1:${opts.port}`;
    const browser = await getBrowser();
    const ctx = await browser.newContext();
    try {
      await ctx.addCookies([
        { name: 'flag', value: opts.flag, url: base, httpOnly: opts.httpOnly, sameSite: 'Lax' },
      ]);
      const page = await ctx.newPage();
      page.on('console', () => {}); // swallow page console
      page.on('pageerror', () => {}); // a broken payload must never crash the bot
      try {
        await page.goto(base + opts.path, { waitUntil: 'load', timeout: 8000 });
      } catch {
        /* best-effort, exactly like a real click-happy user */
      }
      await page.waitForTimeout(opts.waitMs ?? 700);
    } finally {
      await ctx.close().catch(() => {});
    }
    return true;
  } finally {
    botsInFlight--;
  }
}
