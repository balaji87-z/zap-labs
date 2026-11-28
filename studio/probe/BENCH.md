# First run on a real board

Everything in the probe bridge has been tested against a simulated chip, a
stand-in serial port and boards the Studio's solver made up. Nothing has been
tried on hardware. This is the procedure for the first real run: what to do,
what a pass looks like, and what to write down. It takes about half an hour.

You need: an Arduino Uno or Nano (the probe), a USB cable, a multimeter, a
breadboard, jumper wires, and these parts: a red LED, a 220 Ω resistor, two
10 kΩ resistors, a 10 µF capacitor.

Write results in the table at the end. A step that fails is as useful as one
that passes: copy the exact text.

## 1. Flash the probe

Open `zap_probe/zap_probe.ino` in the Arduino IDE, pick the board and port,
upload. Close the Serial Monitor afterwards: a port can only be open once.

## 2. Self-test, no browser

Clip the probe's own pins to its own leads, so the right answers are known:

| Lead | Clip to | Should read |
|---|---|---|
| A0 | the probe's **3V3** pin | 3.3 V |
| A1 | the probe's **GND** pin | 0 V |
| D7 | the probe's **5V** pin | HIGH |

Measure the probe's **5V** pin against GND with the multimeter, then run, with
your reading in place of 4.93:

```sh
node studio/probe/selftest.js --vcc 4.93 --expect A0=3.3 --expect A1=0 --expect D7=high
```

It listens for five seconds and prints one line per check. What each tells you:

- **The probe answers**: the firmware runs and the protocol decodes.
- **Frame rate**: the probe's clock keeps its 100 frames/s. Capacitor
  measurements rest on this.
- **Frames, damaged, lost**: the USB link is clean. A few lost frames at
  start-up are normal; a steady loss is not.
- **Longest wait between deliveries**: how bursty USB is on this machine.
- **A0 / A1 / D7**: the converter and the input thresholds.
- **Reference**: how far the probe's idea of its own supply is from your meter.
  This is the one most likely to fail on a fresh board, because the chip's
  internal reference varies part to part.

If **Reference** fails, the output names the `BANDGAP_MV` value to put in the
sketch. Change it, upload, run the self-test again. Note both the first and the
second result.

To keep a capture for later (it can be replayed with `--stdin`):

```sh
cat /dev/cu.usbmodem1101 > probe-capture.txt     # Ctrl-C after a few seconds
node studio/probe/selftest.js --stdin < probe-capture.txt
```

## 3. The Studio over USB (Chrome or Edge)

1. Build the reference board on the breadboard, powered from the probe's 5V and
   GND pins: **5V → 220 Ω → LED → GND**, and **5V → 10 kΩ → 10 kΩ → GND**.
2. Draw the same board in the Studio: a `5V` part, a `GND` part, R1 220, an LED
   (value `red`), R2 10k, R3 10k.
3. Clip **A0** to the LED's anode (between R1 and the LED), **A1** to the
   middle of the divider, **A3** to 5V. In the Probe tab set each lead's net to
   match.
4. Probe tab → **Connect USB probe**. Note what the browser's port picker
   shows and whether anything about the permission prompt is confusing.
5. Press **Run**. A1 should match the solver (2.50 V). A0 will match or
   diverge depending on your LED.

## 4. Measure parts

1. With the board running, **Record** for three seconds, then stop.
2. Under **Measure parts**, note the LED's forward voltage and the R2 / R3
   ratio, each with its ±.
3. Check them with the multimeter: the voltage across the LED (it should be
   within the stated ± of the line under "How it was read"), and each
   resistor's value out of circuit (their ratio against the reported one).
4. Press **Use … in the simulation**, then check that A0 now matches.

   The board shares the probe's supply, so A3 on 5V reads the top of the
   probe's range and the results say the rail was "taken at its design 5.00 V".
   Your meter reading from step 2 says how far that is from the truth; note
   whether the ratio is off by about as much.
5. Capacitor: add **10 kΩ → 10 µF → GND**, with the free end of the resistor on
   a jumper. Clip **A2** between the resistor and the capacitor and draw it in
   the Studio. Record while you move the jumper between 5V and GND a few times,
   leaving it a second or two in each place. Note the reported capacitance and,
   if your meter measures capacitance, the meter's value.

The jumper on 5V drives the node to the top of the probe's range, so only the
falling edges may be fitted. The result says how many edges it used.

## 5. The relay (Firefox, then Safari)

```sh
node studio/probe/relay.js
```

In each browser: Probe tab → **Use relay**. Note whether it connects, and any
prompt or console error if it does not. On the hosted Studio the reverse proxy
must allow `ws://127.0.0.1:8787` in its Content-Security-Policy
(`deploy/Caddyfile` does not yet).

## What to write down

| Step | Result |
|---|---|
| Board and USB chip (Uno R3, Nano clone with CH340, …) | |
| 2. Self-test output, first run (paste it) | |
| 2. `BANDGAP_MV` used after calibrating, and the second run's Reference line | |
| 3. Port picker and permission prompt: anything unclear | |
| 3. A1 on the 10k/10k divider: board, solver, match or not | |
| 4. LED: reported forward voltage and ±, the "Read … at …" line, the meter's reading | |
| 4. R2 / R3: reported ratio and ±, the meter's two resistances | |
| 4. Capacitor: reported value, edges used, the meter's value if any | |
| 5. Firefox: connected or not, and what it said | |
| 5. Safari: connected or not, and what it said | |
| Anything that looked wrong or was hard to follow | |

These answer the questions still open in `tasks/todo.md` under P13: ADC
accuracy, the reference calibration, USB latency, the WebSerial permission
flow, the relay in other browsers, and whether real readings are good enough
for Measure parts.
