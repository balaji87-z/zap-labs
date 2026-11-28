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

## 1. Flash the probe

Open `zap_probe/zap_probe.ino` in the Arduino IDE, pick **Arduino Uno** or
**Arduino Nano** and the port, and upload. The sketch needs no libraries and
uses about 4 KB of flash.

## 2. Wire it

1. Connect the probe's **GND** to the ground of the board under test. Do this first.
2. Clip **A0–A5** to nodes whose voltage you want, and **D2–D13** to nodes you only need as HIGH or LOW.

Every lead is a high-impedance input. Limits that matter:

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
- **Use relay** (Firefox, Safari): see below.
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

**Download dataset** saves the recording's measurements as JSON
(`zaplabs-characterisation/1`): the probe and its reference, each measured
part with its design value and part number, the V-I points, ratio or time
constant, the uncertainty, and the assumptions behind it.

### The part library

**Save to part library** keeps a recording's LED, diode and capacitor
measurements by kind of part, in this browser. A part is recognised by its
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
- Not measured: inductance and a capacitor's ESR. Both show only in the first
  fraction of a millisecond after an edge, and the probe sends one reading
  every 10 ms. They need a fast-capture mode in the firmware, which should
  wait until the probe has been run on real hardware.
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

The browser must be allowed to reach it:

- The studio host's Content-Security-Policy allows `ws://127.0.0.1:8787`
  (`server/index.js`). A reverse proxy that sets its own policy must allow it too.
- Chromium browsers ask the user before a site may connect to this machine.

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

## Checking a real probe

`node studio/probe/selftest.js` listens to the probe for a few seconds without
a browser and reports, check by check, whether the firmware answers, the frame
rate holds, bytes are lost, and leads clipped to known voltages read what they
should (`--expect A0=3.3 --expect D7=high`). Given the supply as measured by a
multimeter (`--vcc 4.93`) it reports the reference error and the `BANDGAP_MV`
value that corrects it. `BENCH.md` is the full first-run procedure.

## Tests

```sh
npm test                                              # protocol, decoder, compare, controller, relay, self-test, measuring parts, part library
npm run studio:build && node scripts/studio-p13-probe-bridge-verify.js   # the panel in a real browser
node scripts/studio-p13-characterise-verify.js                           # Measure parts, the part library and Settings in a real browser
```

`studio/app/tests/probe-firmware.test.mts` compiles `zap_frame.h` for the host
and checks it against the Studio's encoder byte for byte. With the AVR
toolchain present (`scripts/studio-p12-vendor-avr.sh`) it also compiles the
sketch and runs it on a simulated ATmega328P, checking that what the sketch
transmits decodes to the voltages and levels on its pins.
