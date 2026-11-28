# ZapLabs probe

Read a real board next to its simulation. An Arduino Uno or Nano running the
`zap_probe` sketch samples up to 18 nodes of your circuit and streams them over
USB. The Studio's **Probe** panel puts each lead on a net of the design and,
while the simulation runs, compares what the board does with what the solver
predicts.

| Part | Where |
|---|---|
| Firmware | `zap_probe/zap_probe.ino`, `zap_probe/zap_frame.h` |
| Relay for browsers without serial access | `relay.js` |
| Studio side | `studio/app/src/canvas/probe.ts`, `probelink.ts`, `ProbePanel.tsx` |
| Recording to component models | `studio/app/src/canvas/characterise.ts` |
| Part library | `studio/app/src/canvas/partlib.ts` |
| Self-test for a real probe, no browser | `selftest.js` |
| First run on real hardware | `BENCH.md` |

**No real probe board has been connected to any of this.** Everything here,
the fast capture included, has been run against a simulated ATmega328P, a
stand-in serial port, a pseudo-terminal and circuits computed from their
equations. The numbers that only hardware can confirm are listed under
[What a real board still has to show](#what-a-real-board-still-has-to-show).

## 1. Flash the probe

Open `zap_probe/zap_probe.ino` in the Arduino IDE, pick **Arduino Uno** or
**Arduino Nano** and the port, and upload. The sketch needs no libraries. Built with avr-gcc 9.5 for an Uno it is
6.7 KB of flash and 1.5 KB of the chip's 2 KB of RAM (1 KB of that is the
fast capture's sample buffer).

## 2. Wire it

1. Connect the probe's **GND** to the ground of the board under test. Do this first.
2. Clip **A0–A5** to nodes whose voltage you want, and **D2–D13** to nodes you only need as HIGH or LOW.

Every lead is a high-impedance input, with one exception you have to ask
for: during a [fast capture](#fast-capture-esr-and-inductance) the probe
drives one digital lead. Limits that matter:

- **0 V to the probe's supply (about 5 V) only.** A higher or negative voltage
  can destroy the pin. The panel warns when the design puts such a voltage on a
  mapped net, but it cannot protect the hardware.
- Analog readings are most accurate on nodes with a source impedance of 10 kΩ
  or less. On a very high-impedance node the ADC itself loads the circuit.
- D13 carries the board's own LED, which loads the node it is clipped to.
- A PWM signal reads as its average on an analog lead and as "toggling" on a digital one.

## 3. Connect in the Studio

Open a board, choose the **Probe** tab in the panels dock, then:

- **Connect USB probe** (Chrome or Edge): pick the probe's serial port. Close
  the Arduino IDE's Serial Monitor first; a port can only be open once.
- **Use relay** (a browser without serial ports: Firefox, and Safari when the
  Studio is served over http): see "The relay" below.
- **Simulated probe**: no hardware. It reads back the solver's own voltages
  with ADC noise, and lets you break a lead to see a divergence.

Set the net each lead is clipped to. Leads start on the net of the controller
pin with the same name, when the design has a controller. Press **Run**: each
row shows the board's reading beside the solver's, and whether they agree.

An analog reading agrees within ±(0.10 V + 5 %). A digital reading agrees when
it is the level the solved voltage implies (LOW below 0.3 × supply, HIGH above
0.6 × supply). The lead map is stored in the browser per project; connecting,
comparing and recording never change the saved design.

**Record** captures frames; **Download CSV** saves them with one column per
lead, named by its net.

## 4. Measure the parts

A recording also says what the board's parts actually are. The **Measure
parts** section of the Probe tab lists every part the leads can pin down, and
for each one either what the last recording measured or which net still needs
an analog lead.

| Part | How it is read | What to record |
|---|---|---|
| LED or diode with a series resistor | The resistor's drop gives the current, so each steady stretch is one point on the part's V-I curve. Reported as the forward voltage at 20 mA (LED) or 10 mA (diode). | The part lit. Change the drive (a pot, the supply) during the recording for several points. |
| Two resistors in series | The ratio of their drops is the ratio of their values. Reported against the design ratio and the pair's combined tolerance. | The board powered. |
| Capacitor fed through one resistor | The time constant of each rising or falling edge on the node, divided by the resistor. | The node switching, with time to settle between edges. |
| Inductor with a series resistor | At rest an inductor is only its winding: its drop against the resistor's gives the winding resistance. A winding too small to resolve is given as an upper bound. | A steady current through it. |
| Potentiometer whose wiper feeds only a controller input | Where the wiper sits, from the last steady reading. | The knob at rest when the recording stops. |
| Capacitor fed through one resistor from a net the probe can drive | Its **ESR**, and its capacitance from the same edge. | Nothing: a [fast capture](#fast-capture-esr-and-inductance). |
| Inductor above a grounded resistor, fed from a net the probe can drive | Its **inductance**. | Nothing: a fast capture. |

A part is only read from nets that have an **analog** lead, are ground, or are
a supply rail. A rail with no lead is taken at its design voltage, and the
result says so; put a lead on it for a tighter result. Each result opens to
show how it was read and what it assumes.

**Use … in the simulation** stores the measurement as the part's simulation
model (`measured 3.01V`, `measured 8.2µF` in the Inspector's Model field).
The solver then models the part as measured, and its warnings name every part
it models this way. The part's value, and so the BOM, stays as designed.
**Back to the design value** removes the model. This is the one probe action
that edits the design.

A potentiometer's position is not a model of the part, so it is not stored:
**Set the simulation's wiper to …** moves the running simulation's control to
where the board's knob is, and the saved design is not changed.

**Download dataset** saves the recording's and the fast captures'
measurements as JSON (`zaplabs-characterisation/1`): the probe and its
reference, each measured part with its design value and part number, how it
was measured, the V-I points, ratio, time constant, ESR or inductance, the
uncertainty, and the assumptions behind it.

### Fast capture: ESR and inductance

At 100 frames a second the probe is a multimeter. A capacitor's ESR and an
inductor's inductance show only in the first tens to hundreds of microseconds
after an edge, so for these the probe makes the edge itself and samples one
analog lead as fast as its converter is specified to run: 71 428 samples a
second, 512 samples, about 7 ms.

**This is the one time the probe is not passive.** For the length of a
capture (under a second, usually a few tens of milliseconds) it makes one
digital lead an output: 0 V, then its own supply, then 0 V again, then an
input once more. So:

- Clip a **digital** lead (D2 to D13) to the net that feeds the part, and an
  **analog** lead to the node between the part and its resistor.
- **Nothing else may drive that net.** If the board's own controller has a pin
  there, hold the controller in reset or leave the board unpowered. The Studio
  names the net and the lead and asks before it drives anything, but it cannot
  see whether something else is driving the net.
- The series resistor must be 175 Ω or more, so the probe's pin supplies at
  most 25 mA (the datasheet characterises a pin at 20 mA and forbids 40 mA).
- An inductor must sit **above** its resistor (drive ── L ── node ── R ──
  ground). The other way round, the node swings below ground when the current
  is switched off, which the probe's input must not see: the Studio refuses it.

In **Measure parts** each such part has a **Fast capture** button. It is
live when a probe is connected whose firmware has a fast capture; with older
firmware the panel says "This firmware (zap-probe/1.0) has no fast capture"
and to upload the current sketch, within a second and a half of connecting.

| | How it is read | Result |
|---|---|---|
| **ESR** | The capacitor is discharged, charged to about half, then the drive is switched back. Across that switch the capacitor's own voltage cannot change, so the node's jump is the current change times the ESR: ESR ÷ (R + pin + ESR) of the supply. The curves either side are fitted and carried to the instant of the switch; the jump is their difference there. | ESR ± its uncertainty in ohms, or "too small to read: under X". |
| **Capacitance** (same capture) | The time constant of the curves either side of the jump, divided by R + pin + ESR. | Farads ± %, against the design value and its tolerance. Offered to the simulation. |
| **Inductance** | Sixteen readings at rest, then the drive goes high. The node (across the resistor) rises as the current does; its time constant times the loop resistance is the inductance, and the loop resistance is read from where the node settles: R ÷ (settled share of the supply). | Henries ± %. Offered to the simulation. |

The result opens to show how it was read; the captured edge is drawn under
it with the fitted curve.

**What the simulation does with them.** The solvers model an inductor's
inductance and a capacitor's capacitance, so both can be put to use
(`measured 82mH`, `measured 8.2µF`). They model a capacitor **without ESR**
and an inductor without winding resistance, so an ESR is reported, kept in
the dataset and the part library, and never offered to the simulation; the
finding says so.

**What can be measured at all.** These follow from the sample rate (14 µs),
the 10-bit converter and the series resistor, and the Studio refuses outside
them with the limit and what would bring the part into range:

| | Limit | Why | What helps |
|---|---|---|---|
| ESR, smallest | About 1.15 × ((R + 25 Ω) × 1.6 ÷ 1023 + 2 µs ÷ C). Through 220 Ω: 0.7 Ω for 10 µF, 0.5 Ω for 100 µF, 3 Ω for 1 µF. | One count of converter error and half a count of fit, and the edge's timing is only known to 2 µs. A 1 Ω ESR behind 220 Ω is a 20 mV jump, four counts: it reads as 1.0 Ω ± 0.7 Ω. Below the limit the uncertainty is larger than the value, and the result is "under X", never a number. | A smaller series resistor (down to 175 Ω). A larger capacitor. |
| Capacitor, smallest | (R + 25 Ω) × C ≥ 168 µs: 0.7 µF through 220 Ω. | Twelve samples per time constant are needed to follow the curve either side of the jump. | A larger series resistor, at the cost of ESR resolution (stated in the refusal). |
| Capacitor, largest | (R + 25 Ω) × C ≤ 229 ms: 900 µF through 220 Ω. | Slower than that and the node moves by under 8 counts in a capture: nothing shows the probe is what moves it. | A smaller series resistor. |
| Inductor, smallest | L ÷ (R + 25 Ω) ≥ 56 µs: 14 mH through 220 Ω, and **12 mH at best** (through 175 Ω). | Four samples per time constant. | A smaller series resistor, down to 175 Ω. Below 12 mH: a different instrument. |
| Inductor, largest | 3 × L ÷ (R + 25 Ω) ≤ 6.9 ms: 0.56 H through 220 Ω. | The capture must see the current settle. | A larger series resistor. |
| Series resistor | 175 Ω or more. | 25 mA from the probe's pin. | |

Small inductors (the microhenries of a switching regulator) and the ESR of
ceramic capacitors (milliohms) are out of reach of this probe, and the Studio
says so rather than guessing.

**What the uncertainty is made of**, and where each figure comes from:

- **Sample rate.** The converter runs from the 16 MHz system clock divided by
  16: 1 MHz, the fastest the ATmega328P datasheet specifies (50 kHz to 1 MHz,
  table 29-15). A conversion takes 13 converter clocks, and one that is
  restarted at once begins on the next clock edge, so samples are 14 clocks
  apart: 71 428 a second. The capture carries its own length, measured by the
  chip's timer 1, and the Studio times it by that, not by the nominal rate; a
  capture whose length is more than 8 % off is refused.
- **Resolution.** 10 bits are kept. Above a 200 kHz converter clock the
  datasheet no longer promises 10 good bits: absolute accuracy goes from 2
  counts to 4.5 (table 29-15). An ESR is the difference of two nearby readings,
  so the absolute error cancels; one count is assumed for the difference
  (the step-size error is only specified, at 0.25 counts, up to 200 kHz), and
  readings within 8 counts of either end of the range are not used.
- **Edge timing.** The reading after an edge is taken 1.5 converter clocks
  after its conversion starts (table 24-1) and the firmware moves the pin less
  than a clock before that: about 2 µs. The whole 2 µs is carried as
  uncertainty, which is what limits small capacitors (2 µs ÷ C).
- **The probe's pin.** It is not an ideal switch: at most 0.9 V lost sinking
  20 mA and 0.8 V sourcing it (45 and 40 Ω), typically about 25 Ω. It is
  counted in series with the resistor as 25 Ω ± 20 Ω. This is most of the
  capacitance's ±15 % through 220 Ω, and little of the ESR's.
- **The resistor's tolerance**, 5 % unless the part says otherwise.

The ESR is the one seen over the first tens of microseconds after an edge:
nearer a 10 kHz to 100 kHz figure than the 120 Hz one some datasheets quote.

With the **simulated probe** a fast capture plays back the design's own
values (no ESR, no winding): it shows the workflow, is marked as such, and is
never offered as a model or filed in the library.

### The part library

**Save to part library** keeps LED, diode, capacitor and inductor
measurements by kind of part, in this browser. A capacitor's ESR is kept
beside its capacitance as a record: the library lists it, with the parts of
the board it describes, and offers nothing to apply. A part is recognised by its
manufacturer part number when it has one, otherwise by its type, value and
footprint ("LED red THT", "Capacitor 10µF 0805"); a part the design says
nothing about cannot be recognised again and is skipped by name. Measuring the
same part on the same board again replaces its earlier sample; the same kind
of part on another board adds one.

On any board, the Probe tab's **Part library** section lists each kept part
with the mean of its samples, their spread and how many boards they came from,
and offers **Use … for D1, D3** for the parts of this board that have no
simulation model yet. A part with a model of its own keeps it. **Download
library** and **Import…** (also under Project → Settings) move a library
between browsers; importing merges, and importing the same file twice changes
nothing. A recording from the simulated probe cannot be saved.

Limits:

- A voltage is only as accurate as the probe's reference (see Protocol, below,
  for calibrating it). Ratios and time constants do not depend on it.
- A reading at the top of the probe's range is a lower bound. A rail there is
  taken at its design voltage; any other net cannot be read.
- At 100 frames/s a time constant must be about 20 ms or longer, and the node
  must settle between edges. Signals that switch faster than ten times a
  second (PWM) give no steady reading.
- The current through an LED comes from its resistor's design value, so the
  resistor's tolerance is part of the stated ±.
- A recording from the simulated probe is the solver's own numbers. It is
  marked as such and never offered as a model.
- A recording cannot show inductance or ESR: the probe sends one reading every
  10 ms. Those come from a fast capture, within the ranges in its table.
- Not measured: an inductor's inductance when it sits on the ground side of
  its resistor, an inductor under about 12 mH, a ceramic capacitor's ESR.
- Not measured: parts on a node shared with a third conducting part, and
  anything behind a net that has no lead and no design voltage.
- The part library is kept in this browser only. It is not synced to an
  account or shared with a team except by its file.

## The relay

For a browser that cannot open serial ports:

```sh
node studio/probe/relay.js              # the one USB serial port it finds
node studio/probe/relay.js --list       # show candidate ports
node studio/probe/relay.js --port /dev/cu.usbmodem1101
```

It reads the port and re-sends every byte over a WebSocket at
`ws://127.0.0.1:8787`, accepting pages from the Studio and from this machine
only (`--allow-origin` adds another). It has no dependencies and runs on macOS
and Linux.

In the other direction it writes one kind of thing to the port: a probe
command from the page (a hello request, or a `$ZPC` line whose checksum
holds). Anything else a page sends is dropped and logged. With `--stdin` it
has no port to write to, so a fast capture cannot be asked for.

### Which browsers reach the relay

Checked 2026-11-28 (P13-12). Three things each have to allow the connection:
the site's Content-Security-Policy, the browser's rule about an https page
opening an unencrypted connection, and, in Chromium and Firefox, the user's
permission for a public site to reach this computer.

| Engine, version, and what ran it | http page | https page | https page at a public address (the hosted Studio) |
|---|---|---|---|
| Chromium 151.0.7922.34 and 159.0.8154.6. Playwright's headless builds, macOS arm64 | connects | connects | Asks the user first. Unanswered or refused: blocked. Allowed: connects |
| Firefox 153.0 and 159.0. Playwright's patched builds, Linux arm64 | connects | connects | 159: the connection waits behind a prompt that nothing could answer. 153: connects without asking; with `network.lna.*` switched on, as 159 |
| Firefox 161.0. Mozilla's release build, Linux arm64, driven by geckodriver 0.37.1 | connects | connects | Waits behind the prompt. Permission set to allow: connects. Set to block: refused at once |
| WebKit 26.5 and 27.2. Playwright's builds (the WPE port), Linux arm64 | connects | **refused** as insecure content | not run separately: WebKit has no check of its own for this, and the https refusal comes first |
| Safari, any version | not tried | not tried | not tried |
| Firefox on macOS or Windows | not tried | not tried | not tried |

What the cells mean, and what they do not:

- The pages were served from `127.0.0.1` by a local server with the
  Content-Security-Policy that `server/index.js` sends for the studio host.
  The https page used a certificate made for the run and accepted by a flag.
  "At a public address" is the same page with the browser told that its
  server is public (Chromium `--ip-address-space-overrides`, Firefox
  `network.lna.address_space.public.override`): that is what decides whether
  it asks. No browser loaded the hosted Studio itself; the host was
  answering 530 that day.
- Every cell is a bare `new WebSocket('ws://127.0.0.1:8787')` from a blank
  page against the real relay. The Studio's own Probe tab was then run by
  `scripts/studio-p13-relay-browsers-verify.js`: in Chromium 151 all of it
  (25 checks, on macOS and on Linux); in Firefox 153 the http page, the https
  page, the page with no relay in its policy, and the note shown while Firefox
  waits (16 checks); in WebKit not at all. What the Probe tab says in WebKit is
  tested only against a stand-in socket that fails the way WebKit's was seen
  to (`studio/app/tests/probelink.test.mts`).
- Firefox and WebKit ran on Linux in a throwaway virtual machine, because
  Playwright's macOS builds of them need a desktop session and the machine
  this was done on had none. That machine was removed before the WebKit run of
  the script, and before one Firefox question was settled: with its prompt
  unanswered, the attempt ended by itself within a second of the note, and it
  is not known whether Firefox gave up or let it through.
- Playwright's WebKit is not Safari. On Linux it is the WPE port: the same
  engine rule about insecure content, a different network stack from Safari's.
  WebKit printed: "The page at https://… requested insecure content from
  ws://127.0.0.1:8787/. This content was blocked and must be served over
  HTTPS." It refused `ws://localhost:8787` and `ws://[::1]:8787` the same way.
- `safaridriver` needs "Allow Remote Automation" switched on in Safari, which
  was left alone, so Safari itself was not driven. To try it by hand:
  1. `node studio/probe/relay.js --stdin` in a terminal, and leave it running.
     No board is needed.
  2. In Safari open a board on the hosted Studio (https), Probe tab, **Use
     relay**. Write down the sentence that appears under the buttons, and
     whether the terminal printed `page connected`.
  3. The same with the Studio served from this computer over http.
  4. Note the version from Safari → About Safari. Expected from WebKit: step
     2 is refused, step 3 connects ("Connected. Waiting for the probe…").

What the Probe tab says in each case:

| The browser | The Probe tab |
|---|---|
| finds nothing listening, or its prompt was dismissed | "No relay answered at ws://127.0.0.1:8787. Start it with: node studio/probe/relay.js. If it is running, the browser is blocking the connection: …" |
| will not let an https page open `ws://` (WebKit) | "This browser does not let an https page connect to a program on this computer, … Use Chrome or Edge with Connect USB probe, use the relay from Firefox, or open the Studio locally over http." |
| is stopped by the site's policy | "The browser blocked the connection to ws://127.0.0.1:8787: this site's Content-Security-Policy does not allow that address, …" |
| has been told to block this site | "This browser has been told not to let this site connect to programs on this computer. Allow it in the site's permissions …" |
| is waiting for an answer to its prompt | "Connecting…", and after four seconds: "Still waiting for the browser. If it is asking whether this site may connect to apps or devices on this computer, allow it. Cancel stops waiting." |

In the second and third cases the browser reports an error and never a close
(Chromium under a policy, WebKit for insecure content), or throws (Firefox and
WebKit under a policy). Before P13-12 the tab waited for the close and stayed
on "Connecting…".

Not done, and why:

- WebKit from an https page cannot be made to work by changing the address:
  `localhost` is refused like `127.0.0.1`. It would take `wss://` with a
  certificate the browser trusts for a name that points at this computer.
  The relay has no TLS and none was added. The address and the policy are
  unchanged.
- The relay still binds to 127.0.0.1 only and still checks the page's origin.

### The site's policy

The page may connect only if the Content-Security-Policy that reaches the
browser lists `ws://127.0.0.1:8787` under `connect-src`.

- Behind the Cloudflare tunnel (`start.sh`) the platform's own header is the
  only one. `server/index.js` adds the relay for the studio host and for no
  other. Not observed on the live host.
- Behind Caddy (`deploy/Caddyfile`) the proxy's header **replaces** the
  platform's: measured with Caddy 2.11.9 in front of a stand-in sending the
  platform's two policies, one header reached the client, Caddy's, for every
  host. That policy had no relay in it, so the relay was blocked there. The
  Caddyfile now adds the one source for the studio host only (`STUDIO_HOST`,
  default `studio.zaplabs.me`; `ZAPLABS_DOMAIN` has to list that host for
  Caddy to serve it). Checked with the same Caddy and `curl`: the studio host
  gets the source, four other host names do not. This takes effect when the
  front is redeployed. The production proxy and the Docker Compose file were
  not run.
- `studio/probe/csp.test.js` fails if the page, the relay, the platform and
  the Caddyfile stop agreeing on the address.

## Protocol (ZP1)

One ASCII line per message at 115200 baud, 8N1:

```
$ZPH,1,<firmware>,<reference mV>,<frames/s>,<adc bits>*CS
$ZPF,<seq>,<ms>,<a0>,<a1>,<a2>,<a3>,<a4>,<a5>,<digital mask hex>*CS
```

`CS` is the XOR of every byte between `$` and `*`, as two upper-case hex
digits. `seq` wraps at 65536. The analog fields are raw ADC counts. Bit 0 of
the digital mask is D2 and bit 11 is D13. The probe sends a hello at start-up,
every two seconds, and whenever it receives `?`.

The reference is the probe's own supply, measured against the chip's internal
1.1 V bandgap, which varies part to part. To calibrate, measure the probe's 5V
pin with a multimeter and scale `BANDGAP_MV` in the sketch by
measured ÷ reported.

### What the host can ask (firmware 1.1)

The link used to be one-way. It is two-way for one purpose, a fast capture,
and a host that never asks gets exactly the stream above: the same two
messages, the same hello. The host's lines end in a newline:

```
?                                                          a hello now (firmware 1.0 too)
$ZPC,H*CS                                                  from now on, say what your fast capture can do
$ZPC,B,<id>,<ch>,<n>,<pin>,<idle>,<first>,<rest ms>,<lead µs>,<flip at>*CS
```

After `$ZPC,H` every hello carries three more fields:

```
$ZPH,1,<firmware>,<reference mV>,<frames/s>,<adc bits>,<max samples>,<samples/s>,<bits>*CS
```

Firmware 1.0 ignores `$ZPC,H` and keeps sending the six-field hello, which is
how the Studio tells it apart: it asks at each hello that carries no
capabilities, and after 1.5 s without an answer says the firmware has no fast
capture. The protocol number stays 1.

`$ZPC,B` asks for `n` samples (1 to 512) of analog lead `ch` (0 to 5). With
`pin` 0 nothing is driven. With `pin` 2 to 13 that digital lead becomes an
output: at `idle` (0 or 1) for `rest ms` while the stream carries on; then at
`first` for `lead µs`; then the capture starts, and just before sample
`flip at` the pin goes to the opposite of `first` (never, when `flip at` is 0
or `n`). Afterwards the pin is back at `idle` for `rest ms`, then an input.
Limits: rest 5000 ms, lead 400 000 µs. The probe answers:

```
$ZPB,<id>,<status>,<ch>,<n>,<pin>,<idle>,<first>,<flip at>,<elapsed µs>,<bits>*CS
$ZPD,<id>,<offset>,<three hex digits per sample, up to 16 samples>*CS
$ZPE,<id>,<n>,<sum of the samples mod 65536, hex>*CS
```

`status` 0 is a capture and the data and end lines follow; 1 is a request the
firmware cannot carry out and 2 one that arrived while another capture was
under way, and for those the `$ZPB` line is the whole answer. `elapsed µs` is
from the first conversion starting to the last one finishing, by timer 1.
A command whose checksum is wrong is ignored: a command makes a pin an
output, so line noise must never be one. The Studio only accepts a capture
whose every line arrived in order and whose sum matches.

During a capture interrupts are off (7 ms for 512 samples), so the samples
are evenly spaced; the probe's millisecond clock is moved on by the time it
missed. The stream pauses while the capture is made and sent, about 0.2 s
for 512 samples, and no frame number is skipped.

## Checking a real probe

`node studio/probe/selftest.js` listens to the probe for a few seconds without
a browser and reports, check by check, whether the firmware answers, the frame
rate holds, bytes are lost, and leads clipped to known voltages read what they
should (`--expect A0=3.3 --expect D7=high`). Given the supply as measured by a
multimeter (`--vcc 4.93`) it reports the reference error and the `BANDGAP_MV`
value that corrects it. It then asks the probe for a fast capture that drives
nothing (`--burst A3` chooses the lead) and checks that it arrives whole, at
the rate the firmware states, and, on a lead you gave an `--expect` for, how
far the converter is off at capture speed. `--loopback A2=D8`, with a jumper
from D8 to A2 and nothing else on either, has the probe drive D8 and checks
the edge lands on the sample the firmware says it does. `BENCH.md` is the
full first-run procedure.

## What a real board still has to show

Computed or simulated so far, and unconfirmed until a probe is on the bench:

- **The sample spacing.** 14 converter clocks is the datasheet's timing
  applied to the sketch's compiled code, cycle by cycle, on a simulated CPU.
  The self-test measures it on a real chip (the capture's own timer).
- **Where the edge lands.** The Studio takes the sample after an edge to be
  2 µs after it. The self-test's loopback checks the sample index; the 2 µs
  itself is not measured by anything yet.
- **The converter at 1 MHz.** Noise, and how far a reading at capture speed
  is from the same lead in the stream. The self-test reports both.
- **The pin's resistance.** Taken as 25 Ω ± 20 Ω from the datasheet. `BENCH.md`
  checks it by adding a known resistor in series with the capacitor.
- **Real parts.** An electrolytic is not one capacitance and one resistance,
  and an inductor's core is not linear. The simulated circuits are ideal.
- **Contention.** What happens when something else does drive the net is not
  modelled anywhere. The Studio asks; it cannot check.
- **The flyback of an inductor** when the pin goes low: in the simulated
  circuit the current dies away through the resistor and the node stays
  between 0 V and the supply. Not seen on a real coil.

## Tests

```sh
npm test                                              # protocol, decoder, compare, controller, relay, self-test, measuring parts, fast capture, part library
npm run studio:build && node scripts/studio-p13-probe-bridge-verify.js   # the panel in a real browser
node scripts/studio-p13-relay-browsers-verify.js                          # the relay from Chromium, Firefox and WebKit, http and https page; a browser that is not installed is reported as not run
node scripts/studio-p13-characterise-verify.js                           # Measure parts, fast capture, the part library and Settings in a real browser
```

`studio/app/tests/probe-firmware.test.mts` compiles `zap_frame.h` for the host
and checks its formatters and its command parser against the Studio's, byte
for byte. With the AVR toolchain present (`scripts/studio-p12-vendor-avr.sh`)
it also compiles the sketch and runs it on a simulated ATmega328P, checking
that what the sketch transmits decodes to the voltages and levels on its
pins, and that a fast capture of a simulated RC or RL circuit on its pins
reads back as that circuit's ESR, capacitance and inductance.

The simulated chip (avr8js) runs the compiled code cycle for cycle but does
not model the converter's timing: it samples the instant a conversion is asked
for and does not wait for the converter's clock. For the fast-capture tests
the converter is replaced by a stand-in with the datasheet's timing, so they
check the sketch against the datasheet as read, not against silicon. (It also
drops a received byte when the sketch writes a serial control register; the
tests keep it, as the chip does.)

`studio/app/tests/characterise-fast.test.mts` is the analysis on its own: the
"board" is a circuit integrated step by step with as-built values, sampled at
the firmware's rate and resolution with noise, a pin whose resistance differs
high and low, and converter offsets either way. Every number reported must
have the truth inside its ±, and every refusal must be a true bound.
