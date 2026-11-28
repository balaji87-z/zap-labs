// P13 the physical telemetry bridge — acceptance in a real browser with no
// hardware, offline (scripts/studio-offline-harness.js).
//
//   npm run studio:build && node scripts/studio-p13-probe-bridge-verify.js
//
// Part 1 — the Probe panel with the simulated probe: leads on nets, readings
//   beside the solver's voltages, a broken lead flagged, the connection
//   surviving a tab switch, recording to CSV, and the saved design untouched.
// Part 2 — the USB path: a stand-in for the browser's serial port plays the
//   firmware's byte stream (cut mid-line, one line damaged, one frame
//   missing) into the real WebSerial transport, and takes what the Studio
//   writes back to the probe.
// Part 3 — the relay path: the real relay (studio/probe/relay.js) on its
//   WebSocket port, in both directions.
// Part 4 — a net the design drives past the probe's input range is refused
//   before anything is connected.
//
// The firmware itself is covered by studio/app/tests/probe-firmware.test.mts;
// the fast capture the Studio asks the probe for, in a browser, by
// scripts/studio-p13-characterise-verify.js (part 6).
const fs = require('fs');
const { open, tally } = require('./studio-offline-harness');
const { createRelay } = require('../studio/probe/relay');

const { ok, done } = tally();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// An Uno beside a 10k/10k divider across 5 V: MID sits at 2.5 V. The Uno's
// A0, D7 and D2 are on MID, VCC and GND, which is where the leads start.
const dividerBoard = (supply) => ({
  components: [
    { id: 'u1', type: 'module', name: 'Arduino Uno', x: 120, y: 160 },
    { id: 'g1', type: 'generic', name: 'GND', x: 120, y: 380 },
    supply || { id: 'v1', type: 'generic', name: '5V', x: 120, y: 40 },
    { id: 'r1', type: 'resistor', name: 'R1', value: '10k', x: 360, y: 80 },
    { id: 'r2', type: 'resistor', name: 'R2', value: '10k', x: 360, y: 260 },
  ],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: supply ? 'Positive' : 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }, { componentId: 'u1', pinId: 'D7' }] },
    { id: 'mid', name: 'MID', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'r2', pinId: 'Pin1' }, { componentId: 'u1', pinId: 'A0' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'r2', pinId: 'Pin2' }, { componentId: 'u1', pinId: 'D2' }, ...(supply ? [{ componentId: 'v1', pinId: 'Negative' }] : [])] },
  ],
  wires: [], texts: [],
});

const panel = (page) => page.locator('[data-testid=probe-panel]');
const state = (page) => page.locator('[data-testid=probe-state]').innerText();
const verdict = (page) => page.locator('[data-testid=probe-verdict]').innerText();
const lead = (page, ch) => page.locator(`tr[data-lead="${ch}"]`);
const status = (page, ch) => lead(page, ch).getAttribute('data-status');
const board = (page, ch) => lead(page, ch).locator('[data-col=board]').innerText();
const solver = (page, ch) => lead(page, ch).locator('[data-col=solver]').innerText();
const note = (page, ch) => page.locator(`tr[data-note-for="${ch}"]`).innerText().catch(() => '');
const counts = async (page) => {
  const m = (await page.locator('[data-testid=probe-counts]').innerText()).replace(/,/g, '').match(/(\d+) frames · (\d+) damaged · (\d+) lost/);
  return m ? { frames: +m[1], damaged: +m[2], lost: +m[3] } : null;
};
const openProbeTab = (page) => page.getByRole('tab', { name: /^Probe/ }).click();
async function until(cond, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await cond()) return true; await sleep(100); }
  return false;
}

async function simulated() {
  console.log('\n▸ Part 1 — the Probe panel with the simulated probe');
  const h = await open({ design: dividerBoard() });
  const { page } = h;
  try {
    await openProbeTab(page);
    ok(await panel(page).count() === 1, 'the Probe tab opens the panel');
    ok(/Not connected/.test(await state(page)), 'it starts not connected');
    ok(await page.getByRole('button', { name: 'Connect USB probe' }).isDisabled()
      && /cannot open serial ports.*relay/s.test(await panel(page).innerText()), 'a browser with no serial port access is told so, and pointed at the relay');
    ok(await lead(page, 'A0').locator('select').inputValue() === 'mid'
      && await lead(page, 'D7').locator('select').inputValue() === 'vcc'
      && await lead(page, 'D2').locator('select').inputValue() === 'gnd', 'each lead starts on the net of the Uno pin with its name');
    ok(await page.locator('tr[data-lead]').count() === 8, 'the six analog leads and the two digital leads in use are listed');
    await page.getByRole('button', { name: /Show 10 unused digital leads/ }).click();
    ok(await page.locator('tr[data-lead]').count() === 18, 'all eighteen leads on request');
    await page.getByRole('button', { name: 'Hide unused digital leads' }).click();

    await page.getByRole('button', { name: 'Simulated probe' }).click();
    ok(await until(async () => /Live · simulated-probe\/1\.0 · reference 5\.00 V · 100 frames\/s/.test(await state(page))), 'the simulated probe connects and identifies itself');
    ok(/Run the simulation to compare/.test(await verdict(page)), 'with the simulation stopped there is nothing to compare with, and it says so');
    ok(await status(page, 'A0') === 'no-prediction' && await solver(page, 'A0') === '—', 'no solver column without a solve');

    await page.getByRole('button', { name: /Run/ }).first().click();
    // readings are a half-second average, so a step takes that long to settle
    const settled = (ch, volts) => until(async () => Math.abs(parseFloat(await board(page, ch)) - volts) <= 0.02);
    ok(await settled('A0', 2.5) && await status(page, 'A0') === 'match' && await solver(page, 'A0') === '2.50 V', `Run: A0 reads ${await board(page, 'A0')} on the board against 2.50 V solved, and matches`);
    ok(await until(async () => await status(page, 'D7') === 'match') && await board(page, 'D7') === 'HIGH' && await solver(page, 'D7') === 'HIGH', 'D7 on VCC reads HIGH, as solved');
    ok(await board(page, 'D2') === 'LOW' && await solver(page, 'D2') === 'LOW' && await status(page, 'D2') === 'match', 'D2 on GND reads LOW, as solved');
    ok(await status(page, 'A1') === 'unmapped', 'a lead on no net is not compared');
    ok(/All 3 compared leads match the simulation/.test(await verdict(page)), 'the verdict: all three leads match');
    const tab = page.getByRole('tab', { name: /^Probe/ });
    ok(/is-live/.test(await tab.getAttribute('class')) && !/has-errors/.test(await tab.getAttribute('class')), 'the tab shows the probe is live');

    await page.locator('[data-testid=probe-fault]').selectOption('A0');
    ok(await settled('A0', 0) && await status(page, 'A0') === 'diverges', 'a broken A0 lead is flagged as diverging');
    ok(/Reads 0 V\. The lead may be off the net/.test(await note(page, 'A0')), 'the row says what a 0 V reading suggests');
    ok(/1 of 3 compared leads diverges from the simulation/.test(await verdict(page)), 'the verdict counts it');
    ok(/^Probe · 1$/.test((await tab.innerText()).trim()) && /has-errors/.test(await tab.getAttribute('class')), 'the tab carries the count');

    // the connection belongs to the workspace, not the panel
    const before = await counts(page);
    await page.getByRole('tab', { name: 'Objects' }).click();
    ok(await panel(page).count() === 0 && /^Probe · 1$/.test((await tab.innerText()).trim()), 'on another tab the panel is gone but the divergence still shows on the Probe tab');
    await sleep(600);
    await openProbeTab(page);
    const after = await counts(page);
    ok(after && before && after.frames > before.frames + 30 && /Live/.test(await state(page)), `the connection kept running across the tab switch (${before && before.frames} → ${after && after.frames} frames)`);
    ok(after && after.damaged === 0 && after.lost === 0, 'no damaged or lost frames');

    await page.locator('[data-testid=probe-fault]').selectOption('');
    ok(await settled('A0', 2.5) && await status(page, 'A0') === 'match', 'the lead restored, it matches again');

    // moving a lead
    await lead(page, 'A1').locator('select').selectOption('vcc');
    ok(await settled('A1', 5) && await status(page, 'A1') === 'match', 'A1 moved onto VCC reads 5 V and matches');
    const stored = await page.evaluate((id) => localStorage.getItem(`zs-probe-map:${id}`), h.project.id);
    ok(stored && JSON.parse(stored).A1 === 'vcc', 'the lead map is kept in this browser, per project');
    await page.getByRole('button', { name: 'Reset leads' }).click();
    ok(await status(page, 'A1') === 'unmapped' && await page.getByRole('button', { name: 'Reset leads' }).count() === 0, 'Reset leads returns to the suggestion');

    // recording
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await sleep(700);
    await page.getByRole('button', { name: /Stop recording/ }).click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /Download CSV/ }).click(),
    ]);
    const csv = fs.readFileSync(await download.path(), 'utf8').trimEnd().split('\n');
    const head = csv[1].split(',');
    const firstRow = csv[2].split(',');
    ok(download.suggestedFilename() === 'offline-harness-board-probe.csv', 'the recording downloads as <board>-probe.csv');
    ok(/^# simulated-probe\/1\.0, reference 5\.000 V, 100 frames\/s, 10-bit ADC$/.test(csv[0]) && head[2] === 'A0 (MID) [V]' && head[13] === 'D7 (VCC)', 'its columns are named by lead and net');
    ok(csv.length - 2 >= 40 && Math.abs(Number(firstRow[2]) - 2.5) <= 0.02 && firstRow[13] === '1', `${csv.length - 2} recorded frames, in volts and levels`);

    await page.getByRole('button', { name: /Stop/ }).first().click();
    ok(await until(async () => /Run the simulation to compare/.test(await verdict(page))), 'Stop: the comparison ends');
    ok(/Live/.test(await state(page)), 'the probe stays connected with the simulation stopped');

    await page.getByRole('button', { name: 'Disconnect' }).click();
    ok(await until(async () => /Not connected/.test(await state(page))) && !/is-live/.test(await tab.getAttribute('class')), 'Disconnect returns to not connected');
    ok(h.saves.length === 0, 'nothing the probe did touched the saved design');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
}

// A stand-in for navigator.serial: the page asks for a port and reads its
// stream exactly as it would a USB device; the harness decides what it sends.
function fakeSerial() {
  const s = { opens: [], mode: 'ok', controller: null, closes: 0, written: [] };
  window.__serial = s;
  Object.defineProperty(navigator, 'serial', {
    configurable: true,
    value: {
      async requestPort() {
        if (s.mode === 'cancel') throw new DOMException('No port selected by the user.', 'NotFoundError');
        const dec = new TextDecoder();
        const port = {
          readable: null,
          writable: null,
          async open(opts) {
            s.opens.push(opts);
            if (s.mode === 'busy') throw new DOMException('Failed to open serial port.', 'NetworkError');
            port.readable = new ReadableStream({ start(c) { s.controller = c; } });
            port.writable = new WritableStream({ write(chunk) { s.written.push(dec.decode(chunk)); } });
          },
          async close() { s.closes += 1; port.readable = null; port.writable = null; },
        };
        return port;
      },
    },
  });
  const enc = new TextEncoder();
  window.__feed = (text) => s.controller.enqueue(enc.encode(text));
  // delivers `text` a few bytes at a time, ignoring line boundaries
  window.__play = (text, bytes, everyMs) => {
    let at = 0;
    const iv = setInterval(() => {
      if (at >= text.length) { clearInterval(iv); return; }
      s.controller.enqueue(enc.encode(text.slice(at, at + bytes)));
      at += bytes;
    }, everyMs);
  };
  window.__unplug = () => s.controller.close();
}

async function usb() {
  console.log('\n▸ Part 2 — the USB path (WebSerial transport, the firmware\u2019s byte stream)');
  const { encodeFrame, encodeHello } = await import('../studio/app/src/canvas/probe.ts');
  const h = await open({ design: dividerBoard(), init: fakeSerial });
  const { page } = h;
  try {
    await openProbeTab(page);
    const connect = page.getByRole('button', { name: 'Connect USB probe' });
    ok(await connect.isEnabled(), 'with serial port access the USB button is live');

    await page.evaluate(() => { window.__serial.mode = 'cancel'; });
    await connect.click();
    await sleep(300);
    ok(/Not connected/.test(await state(page)) && await page.locator('.probe-error').count() === 0, 'closing the port picker is not an error');

    await page.evaluate(() => { window.__serial.mode = 'busy'; });
    await connect.click();
    ok(await until(async () => /Could not open the port\. Close anything else that is using it/.test(await page.locator('.probe-error').innerText().catch(() => ''))), 'a port that is in use says what to close');

    await page.evaluate(() => { window.__serial.mode = 'ok'; });
    await connect.click();
    ok(await until(async () => /Connected\. Waiting for the probe/.test(await state(page))), 'connected: waiting for the probe to identify itself');
    ok(await page.locator('.probe-error').count() === 0, 'the earlier error is cleared');
    ok(JSON.stringify(await page.evaluate(() => window.__serial.opens.at(-1))) === '{"baudRate":115200}', 'the port is opened at 115200 baud');

    // a board running some other sketch
    await page.evaluate(() => window.__feed('Hello from blink\r\nLED on\r\n'));
    ok(await until(async () => /nothing on this port speaks the probe protocol\. Upload the zap_probe sketch/.test(await state(page)), 5000), 'a board without the probe firmware is recognised as such');
    ok((await page.evaluate(() => window.__serial.written)).length === 0, 'and nothing is written to a port that has not said it is a probe');

    await page.getByRole('button', { name: /Run/ }).first().click();
    await sleep(400);

    // three seconds of the firmware's stream on a 4.687 V supply: MID at 2.5 V
    // on A0, D7 high, D2 low; one line damaged in transit, one frame missing.
    const VREF = 4687;
    const hello = encodeHello({ proto: 1, firmware: 'zap-probe/1.0', vrefMv: VREF, hz: 100, adcBits: 10 });
    const c = (volts) => Math.round((volts / (VREF / 1000)) * 1023);
    let stream = hello;
    for (let seq = 0; seq < 300; seq++) {
      if (seq === 100) continue;                                  // never sent
      let line = encodeFrame({ seq, ms: seq * 10, analog: [c(2.5), 0, 0, 0, 0, 0], dmask: 1 << 5 });
      if (seq === 200) line = line.replace('ZPF,200,', 'ZPF,201,');   // a flipped byte: the checksum fails
      stream += line;
    }
    await page.evaluate(({ text }) => window.__play(text, 157, 33), { text: stream });
    ok(await until(async () => /Live · zap-probe\/1\.0 · reference 4\.69 V · 100 frames\/s/.test(await state(page))), 'the firmware\u2019s hello is read: name, reference, rate');
    ok(await until(async () => (await page.evaluate(() => window.__serial.written.join(''))) === '$ZPC,H*2D\r\n'), 'the hello is answered with one question, written to the port: what can your fast capture do?');
    ok(await until(async () => await status(page, 'A0') === 'match'), 'A0 matches the solver');
    ok(await board(page, 'A0') === '2.50 V', 'counts are converted with the reference the probe reported, not an assumed 5 V');
    ok(await status(page, 'D7') === 'match' && await status(page, 'D2') === 'match', 'D7 and D2 match');
    ok(await until(async () => { const n = await counts(page); return n && n.frames === 298; }, 8000), 'every intact frame arrived, though the bytes came in 157-byte pieces');
    const n = await counts(page);
    ok(n && n.damaged === 1 && n.lost === 2, `the damaged line is counted, and the two frames that never arrived intact (${n && n.damaged} damaged, ${n && n.lost} lost)`);
    ok((await page.evaluate(() => window.__serial.written.join(''))) === '$ZPC,H*2D\r\n', 'firmware 1.0 never answers, and is not asked again until its next hello');

    ok(await until(async () => /gone quiet/.test(await state(page)), 4000), 'when frames stop, the panel says the probe has gone quiet');
    ok(await status(page, 'A0') === 'no-signal' && await board(page, 'A0') === '—', 'a stale reading is not shown as current');

    await page.evaluate(() => window.__unplug());
    ok(await until(async () => /Not connected/.test(await state(page))), 'unplugging ends the connection');
    ok(/The probe stopped responding\. Check the USB cable/.test(await page.locator('.probe-error').innerText()), 'and says why');
    ok(await page.evaluate(() => window.__serial.closes) >= 1, 'the port is released');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
}

async function relayPath() {
  console.log('\n▸ Part 3 — the relay path (studio/probe/relay.js)');
  const { encodeFrame, encodeHello } = await import('../studio/app/src/canvas/probe.ts');
  // Chromium asks the user before a page may reach this machine's loopback, and
  // refuses outright from a plain-http page such as the harness's. The check is
  // switched off here; a real user answers the browser's prompt once.
  const h = await open({ design: dividerBoard(), launchArgs: ['--disable-features=LocalNetworkAccessChecks'] });
  const { page } = h;
  let relay = null;
  let pump = null;
  try {
    await openProbeTab(page);
    await page.getByRole('button', { name: 'Use relay' }).click();
    ok(await until(async () => /No relay answered at ws:\/\/127\.0\.0\.1:8787\. Start it with: node studio\/probe\/relay\.js\. If it is running, the browser is blocking/.test(await page.locator('.probe-error').innerText().catch(() => ''))), 'with no relay reachable, the panel says how to start one and what else can block it');

    const toProbe = [];
    relay = createRelay({ listen: 8787, origins: ['http://studio.offline.test'], toProbe: (command) => toProbe.push(command) });
    try {
      await relay.start();
    } catch (e) {
      ok(false, `port 8787 is not free on this machine (${e.code}) — the relay part cannot run`);
      relay = null;
      return;
    }
    let seq = 0;
    relay.write(encodeHello({ proto: 1, firmware: 'zap-probe/1.0', vrefMv: 5000, hz: 100, adcBits: 10 }));
    pump = setInterval(() => {
      for (let i = 0; i < 5; i++, seq++) relay.write(encodeFrame({ seq, ms: seq * 10, analog: [512, 0, 0, 0, 0, 0], dmask: 1 << 5 }));
    }, 50);

    await page.getByRole('button', { name: 'Use relay' }).click();
    // the hello was sent before the page connected: the relay replays it
    ok(await until(async () => /Live · zap-probe\/1\.0 · reference 5\.00 V/.test(await state(page))), 'through the relay the probe is live, with the hello it sent before the page connected');
    await page.getByRole('button', { name: /Run/ }).first().click();
    ok(await until(async () => await status(page, 'A0') === 'match' && await board(page, 'A0') === '2.50 V'), 'A0 reads 2.50 V and matches the solver');
    ok(await until(async () => toProbe.length >= 1) && toProbe.every((c) => c === '$ZPC,H*2D\n'), `the Studio\u2019s question reaches the probe through the relay, and nothing else does (${JSON.stringify(toProbe)})`);
    // the probe answers: its hello now carries what its fast capture can do
    relay.write(encodeHello({ proto: 1, firmware: 'zap-probe/1.1', vrefMv: 5000, hz: 100, adcBits: 10, burst: { maxSamples: 512, rate: 71428, bits: 10 } }));
    ok(await until(async () => /Live · zap-probe\/1\.1 · reference 5\.00 V/.test(await state(page))), 'and a hello with capabilities reads as a hello');
    const asked = toProbe.length;
    await sleep(2500);
    ok(toProbe.length === asked, 'a probe that has said what it can do is not asked again');
    ok(await until(async () => { const n = await counts(page); return n && n.frames > 50; }), 'frames keep arriving');
    const n = await counts(page);
    ok(n && n.damaged === 0 && n.lost === 0, `a clean stream (${n && n.frames} frames, ${n && n.damaged} damaged, ${n && n.lost} lost)`);

    clearInterval(pump);
    pump = null;
    await relay.stop();
    relay = null;
    ok(await until(async () => /Not connected/.test(await state(page))) && /The relay closed the connection/.test(await page.locator('.probe-error').innerText()), 'when the relay stops, the panel says so');
    // the one console error allowed is the browser reporting the refused first attempt
    const others = h.errors.filter((e) => !/WebSocket connection to 'ws:\/\/127\.0\.0\.1:8787\/' failed/.test(e));
    ok(others.length === 0 && h.unhandled.length === 0, `no other console errors, no unanswered requests (${[...others, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    if (pump) clearInterval(pump);
    if (relay) await relay.stop();
    await h.close();
  }
}

async function unsafe() {
  console.log('\n▸ Part 4 — a net outside the probe\u2019s input range');
  const h = await open({ design: dividerBoard({ id: 'v1', type: 'supply', name: 'DC source', value: '12V', x: 120, y: 40 }) });
  const { page } = h;
  try {
    await openProbeTab(page);
    ok(await page.locator('[data-testid=probe-unsafe]').count() === 0, 'nothing is flagged before there is a solve');
    await page.getByRole('button', { name: /Run/ }).first().click();
    ok(await until(async () => await status(page, 'D7') === 'unsafe'), 'Run: the lead on the 12 V rail is flagged with no probe connected');
    ok(/The design puts 12\.00 V on this net\..*do not connect it here without a divider/.test(await note(page, 'D7')), 'the row names the voltage and says not to connect it');
    ok(await status(page, 'A0') === 'unsafe' && /6\.00 V/.test(await note(page, 'A0')), 'the 6 V midpoint is past the input limit too');
    ok(/2 leads are on a net the design drives outside the probe’s 0 to 5 V input range\. Do not connect them\./.test(await page.locator('[data-testid=probe-unsafe]').innerText()), 'the panel leads with the warning');
    ok(await status(page, 'D2') !== 'unsafe', 'the ground lead is fine');
    ok(h.errors.length === 0, `no console errors (${h.errors.join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
}

// Run every part, or only the ones named: node scripts/studio-p13-probe-bridge-verify.js 3 4
(async () => {
  const parts = [simulated, usb, relayPath, unsafe];
  const only = process.argv.slice(2).map(Number);
  for (const [i, part] of parts.entries()) if (!only.length || only.includes(i + 1)) await part();
  process.exit(done('P13 probe bridge') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
