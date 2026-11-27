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
0.6 × supply). The lead map is stored in the browser per project; nothing the
probe does changes the saved design.

**Record** captures frames; **Download CSV** saves them with one column per
lead, named by its net.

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

## Tests

```sh
npm test                                              # protocol, decoder, compare, controller, relay
npm run studio:build && node scripts/studio-p13-probe-bridge-verify.js   # the panel in a real browser
```

`studio/app/tests/probe-firmware.test.mts` compiles `zap_frame.h` for the host
and checks it against the Studio's encoder byte for byte. With the AVR
toolchain present (`scripts/studio-p12-vendor-avr.sh`) it also compiles the
sketch and runs it on a simulated ATmega328P, checking that what the sketch
transmits decodes to the voltages and levels on its pins.
