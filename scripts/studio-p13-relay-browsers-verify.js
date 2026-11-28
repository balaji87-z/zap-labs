// P13-12 the probe relay from each browser engine — the built app in Chromium,
// Firefox and WebKit, reaching the real relay (studio/probe/relay.js) on
// ws://127.0.0.1:8787 from a page served the two ways the Studio is served:
// plain http (local development) and https (the hosted Studio), with the
// Content-Security-Policy the server sends for the studio host.
//
//   npm run studio:build && node scripts/studio-p13-relay-browsers-verify.js [chromium] [firefox] [webkit]
//
// What it pins is what was observed (studio/probe/README.md, "Which browsers
// reach the relay"): if a browser changes its mind, a check here fails.
//
// Per engine:
//   the http page and the https page: connects and carries data both ways, or
//     is refused and the Probe tab says why;
//   a page whose policy leaves the relay out (a proxy in front that sends its
//     own): the Probe tab names the policy instead of waiting;
//   the page at a public address, as the hosted Studio is: Chromium and
//     Firefox then ask the user first. Chromium is run unanswered, refused and
//     allowed; Firefox only as far as the note that it may be asking.
//
// These are Playwright's builds: its WebKit is not Safari and its Firefox is a
// patched one. A browser that is not installed, or will not start on this
// machine, is reported as not run ("-"), unless STUDIO_E2E_BROWSERS names it
// (comma-separated), which makes it a failure. Chromium is always required.
//
// Seen to pass when this was written: every Chromium check; Firefox 153 up to
// and including the waiting note. The WebKit checks are written from what a
// bare WebSocket did in WebKit and have never been run: the machine that had
// WebKit was gone before they could be.
const { open, tally, until, studioPolicies, throwawayCertificate, browserReady } = require('./studio-offline-harness');
const { createRelay } = require('../studio/probe/relay');

const { ok, skip, done } = tally();

const ENGINES = ['chromium', 'firefox', 'webkit'];
// 'connects', or the reason the browser refuses: 'insecure' is an https page
// not being allowed a ws:// connection, even to this machine.
const OBSERVED = {
  chromium: { http: 'connects', https: 'connects' },
  firefox: { http: 'connects', https: 'connects' },
  webkit: { http: 'connects', https: 'insecure' },
};
const SAYS = {
  none: /No relay answered at ws:\/\/127\.0\.0\.1:8787\. Start it with: node studio\/probe\/relay\.js\./,
  insecure: /This browser does not let an https page connect to a program on this computer.*Use Chrome or Edge with Connect USB probe/,
  policy: /Content-Security-Policy does not allow that address, so the relay cannot be used here/,
  denied: /has been told not to let this site connect to programs on this computer\. Allow it in the site\u2019s permissions/,
  waiting: /If it is asking whether this site may connect to apps or devices on this computer, allow it/,
};

// An Uno beside a 10k/10k divider across 5 V: A0 sits on the 2.5 V midpoint.
const board = {
  components: [
    { id: 'u1', type: 'module', name: 'Arduino Uno', x: 120, y: 160 },
    { id: 'g1', type: 'generic', name: 'GND', x: 120, y: 380 },
    { id: 'v1', type: 'generic', name: '5V', x: 120, y: 40 },
    { id: 'r1', type: 'resistor', name: 'R1', value: '10k', x: 360, y: 80 },
    { id: 'r2', type: 'resistor', name: 'R2', value: '10k', x: 360, y: 260 },
  ],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'mid', name: 'MID', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'r2', pinId: 'Pin1' }, { componentId: 'u1', pinId: 'A0' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'r2', pinId: 'Pin2' }] },
  ],
  wires: [], texts: [],
};

const state = (page) => page.locator('[data-testid=probe-state]').innerText();
const said = (page) => page.locator('.probe-error').innerText().catch(() => '');
const a0 = (page, what) => page.locator('tr[data-lead="A0"]').locator(`[data-col=${what}]`).innerText();
const useRelay = async (page) => {
  if (await page.locator('[data-testid=probe-panel]').count() === 0) await page.getByRole('tab', { name: /^Probe/ }).click();
  await page.getByRole('button', { name: 'Use relay' }).click();
};

/** The real relay on its real port, playing a probe that reads 2.5 V on A0. */
async function startRelay() {
  const { encodeFrame, encodeHello } = await import('../studio/app/src/canvas/probe.ts');
  const toProbe = [];
  const log = [];
  const relay = createRelay({ listen: 8787, toProbe: (command) => toProbe.push(command), log: (m) => log.push(m) });
  try {
    await relay.start();
  } catch (e) {
    ok(false, `port 8787 is not free on this machine (${e.code}): the relay cannot be started`);
    return null;
  }
  let seq = 0;
  relay.write(encodeHello({ proto: 1, firmware: 'zap-probe/1.1', vrefMv: 5000, hz: 100, adcBits: 10 }));
  const pump = setInterval(() => {
    for (let i = 0; i < 5; i++, seq++) relay.write(encodeFrame({ seq, ms: seq * 10, analog: [512, 0, 0, 0, 0, 0], dmask: 0 }));
  }, 50);
  let stopped = false;
  const stop = async () => { if (!stopped) { stopped = true; clearInterval(pump); await relay.stop(); } };
  return { toProbe, stop, reached: () => log.some((m) => /^page connected/.test(m)) };
}

/** The page reaches the relay: the probe is live, a reading arrives, the Studio's question gets back to the probe. */
async function connectsAndCarries(h, relay, who) {
  const { page } = h;
  await useRelay(page);
  ok(await until(async () => /Live · zap-probe\/1\.1 · reference 5\.00 V/.test(await state(page)), 8000), `${who}: Use relay connects, and the probe is live`);
  await page.getByRole('button', { name: /Run/ }).first().click();
  ok(await until(async () => await a0(page, 'board') === '2.50 V' && await page.locator('tr[data-lead="A0"]').getAttribute('data-status') === 'match', 8000), `${who}: A0 reads 2.50 V through the relay and matches the solver`);
  ok(await until(async () => relay.toProbe.length >= 1, 8000) && relay.toProbe.every((c) => c === '$ZPC,H*2D\n'), `${who}: the Studio\u2019s question reaches the probe through the relay`);
  await relay.stop();
  ok(await until(async () => /Not connected/.test(await state(page)) && /The relay closed the connection/.test(await said(page)), 8000), `${who}: when the relay stops, the panel says so`);
}

/** The browser refuses, and the Probe tab says which refusal it was instead of waiting. */
async function refusedAndSaysWhy(h, relay, who, why, what) {
  const { page } = h;
  await useRelay(page);
  ok(await until(async () => SAYS[why].test(await said(page)), 8000), `${who}: ${what}`);
  ok(/Not connected/.test(await state(page)) && await page.getByRole('button', { name: 'Use relay' }).count() === 1, `${who}: it is back at not connected, not left on \u201cConnecting\u2026\u201d`);
  ok(!relay.reached(), `${who}: nothing reached the relay`);
}

async function served(name, version, scheme) {
  const observed = OBSERVED[name][scheme];
  const who = `${name} ${version}, ${scheme} page`;
  const h = await open({ design: board, browser: name, serve: scheme });
  let relay = null;
  try {
    await useRelay(h.page);
    ok(await until(async () => SAYS[observed === 'connects' ? 'none' : observed].test(await said(h.page)), 8000),
      observed === 'connects' ? `${who}: with no relay running, the panel says how to start one` : `${who}: with no relay running, the panel already says this browser will not reach one`);
    relay = await startRelay();
    if (!relay) return;
    if (observed === 'connects') await connectsAndCarries(h, relay, who);
    else await refusedAndSaysWhy(h, relay, who, observed, 'with the relay running, the panel says the browser does not allow it from an https page, and what to use instead');
    ok(h.unhandled.length === 0, `${who}: no unanswered requests (${h.unhandled.join(' | ') || 'clean'})`);
  } finally {
    if (relay) await relay.stop();
    await h.close();
  }
}

// The policy every other host gets has no relay in it: what the studio host is
// left with behind a proxy that replaces the server's policy with its own.
async function withoutThePolicy(name, version, scheme) {
  const who = `${name} ${version}, ${scheme} page whose policy leaves the relay out`;
  const h = await open({ design: board, browser: name, serve: scheme, csp: studioPolicies().site });
  const relay = await startRelay();
  try {
    if (relay) await refusedAndSaysWhy(h, relay, who, 'policy', 'the panel names the Content-Security-Policy');
  } finally {
    if (relay) await relay.stop();
    await h.close();
  }
}

// The hosted Studio is at a public address. From there Chromium asks the user
// before a page may reach this machine; a headless browser has nobody to ask,
// which is the same as the prompt being dismissed.
async function chromiumFromAPublicAddress(version, scheme) {
  const launch = (at) => ({ args: [`--ip-address-space-overrides=${at.host}:${at.port}=public`] });
  const who = `chromium ${version}, ${scheme} page at a public address`;
  for (const answer of ['unanswered', 'denied', 'granted']) {
    const h = await open({ design: board, browser: 'chromium', serve: scheme, launch, permissions: answer === 'granted' ? ['local-network-access'] : [] });
    const relay = await startRelay();
    try {
      if (!relay) return;
      if (answer === 'denied') {
        // what a user's Block leaves behind, set through the DevTools protocol: a headless browser shows no prompt to refuse
        const cdp = await h.context.newCDPSession(h.page);
        const { targetInfo } = await cdp.send('Target.getTargetInfo');
        await cdp.send('Browser.setPermission', { permission: { name: 'loopback-network' }, setting: 'denied', origin: h.origin, browserContextId: targetInfo.browserContextId });
      }
      if (answer === 'granted') await connectsAndCarries(h, relay, `${who}, the permission granted`);
      else if (answer === 'denied') await refusedAndSaysWhy(h, relay, `${who}, the permission refused`, 'denied', 'the panel says the browser was told not to, and where to allow it');
      else await refusedAndSaysWhy(h, relay, `${who}, the prompt not answered`, 'none', 'the panel says the browser may be blocking a relay that is running');
    } finally {
      if (relay) await relay.stop();
      await h.close();
    }
  }
}

// Firefox holds the connection open while it asks. Its release builds have the
// check on; Playwright's build of 153 has it off, so it is switched on here.
async function firefoxFromAPublicAddress(version, scheme) {
  const launch = (at) => ({
    firefoxUserPrefs: {
      'network.lna.enabled': true, 'network.lna.blocking': true, 'network.lna.websocket.enabled': true,
      'network.lna.address_space.public.override': `${at.host}:${at.port}`,
    },
  });
  const who = `firefox ${version}, ${scheme} page at a public address, the prompt not answered`;
  const h = await open({ design: board, browser: 'firefox', serve: scheme, launch });
  const relay = await startRelay();
  try {
    if (!relay) return;
    const { page } = h;
    await useRelay(page);
    ok(await until(async () => SAYS.waiting.test(await page.locator('[data-testid=probe-waiting]').innerText().catch(() => '')), 9000)
      && /Connecting/.test(await state(page)), `${who}: after a few seconds of \u201cConnecting\u2026\u201d the panel says the browser may be asking, and to allow it`);
    skip('firefox: what follows an unanswered prompt is not checked. On the one run made the attempt ended by itself within a second of the note, and how was not established');
    skip('firefox: its prompt cannot be answered from Playwright. Allowed and refused were observed in release Firefox 161 through geckodriver, with a bare WebSocket and not the app (studio/probe/README.md)');
  } finally {
    await relay.stop();
    await h.close();
  }
}

(async () => {
  const only = process.argv.slice(2).filter((a) => ENGINES.includes(a));
  const required = new Set(['chromium', ...String(process.env.STUDIO_E2E_BROWSERS || '').split(',').map((b) => b.trim()).filter(Boolean)]);
  const https = !!throwawayCertificate();
  if (!https) skip('https pages: this machine has no openssl to make a throwaway certificate with, so none of the https checks ran');
  for (const name of ENGINES) {
    if (only.length && !only.includes(name)) continue;
    const b = await browserReady(name);
    console.log(`\n▸ ${name}${b.ready ? ` ${b.version} (Playwright\u2019s build)` : ''}`);
    if (!b.ready) {
      if (required.has(name)) ok(false, `${name} is required here and is ${b.why}`);
      else skip(`${name}: ${b.why}. None of its checks ran`);
      continue;
    }
    await served(name, b.version, 'http');
    if (https) await served(name, b.version, 'https');
    const scheme = https ? 'https' : 'http';
    await withoutThePolicy(name, b.version, scheme);
    if (name === 'chromium') await chromiumFromAPublicAddress(b.version, scheme);
    else if (name === 'firefox') await firefoxFromAPublicAddress(b.version, scheme);
    else skip('webkit: it has no check of its own on a page reaching this machine, so there is no public-address case to run');
  }
  process.exit(done('P13-12 relay in each browser') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
