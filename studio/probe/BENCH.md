# First run on a real board

Everything in the probe bridge, the fast capture included, has been tested
against a simulated chip, a stand-in serial port and boards the Studio's
solver or a few equations made up. Nothing has been tried on hardware. This is
the procedure for the first real run: what to do, what a pass looks like, and
what to write down. It takes about three quarters of an hour.

You need: an Arduino Uno or Nano (the probe), a USB cable, a multimeter, a
breadboard, jumper wires, and these parts: a red LED, a 220 Ω resistor, two
10 kΩ resistors, a 10 µF electrolytic capacitor, a 10 Ω resistor. If you have
one, an inductor of 22 mH or more (a small relay's coil will do).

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

After listening, the self-test asks the probe for a fast capture of A0. It
drives nothing. The lines it adds:

- **The probe has a fast capture**: the firmware answered the question. If it
  says the firmware has none, the board is running an older sketch.
- **Fast capture: 512 samples of A0 arrived whole**: 32 lines of data, in
  order, with the right sum.
- **Fast capture rate by the probe's timer**: should be 71,429 samples/s
  against the 71,428 it states. This is the first time the sample spacing is
  measured on a real chip: note the number.
- **A0 is steady at capture speed**, and **A0 reads … in the capture against
  the stream**: the converter run eight times faster than in the stream. The
  datasheet allows 4.5 counts there. Note both numbers: they say how good the
  10 bits really are at this speed.

If **Reference** fails, the output names the `BANDGAP_MV` value to put in the
sketch. Change it, upload, run the self-test again. Note both the first and the
second result.

Then the loopback, which is the only step here in which the probe drives a
pin. Take everything off D8 and A2, join them with one jumper, and run:

```sh
node studio/probe/selftest.js --loopback A2=D8
```

The probe holds D8 low, captures A2, and takes D8 high just before sample 16.

- **A2 is at 0 V while D8 is low**, **A2 is at the probe's supply once D8 is
  high**: the pin is driven and released as asked.
- **The edge shows at sample 16**: the sample the firmware says follows the
  edge by about 2 µs. If it shows at sample 17 the Studio's timing of an ESR is
  one sample out: stop there and report it. The line under it gives samples
  15, 16 and 17 in counts; copy it.

Remove the jumper afterwards.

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

## 5. Fast capture: ESR and inductance

Here the probe drives the circuit itself, so build it on its own: nothing
else connected to these nets, and no other board powered.

1. **D8 → 220 Ω → 10 µF → GND** (the capacitor's minus leg on GND). Clip
   **A2** between the resistor and the capacitor. D8 is the probe's own lead.
2. Draw it in the Studio: an Arduino Uno, a resistor (220) from the Uno's D8
   to a capacitor (10µF), the capacitor's other pin to a `GND` part, and the
   Uno's A2 on the node between the resistor and the capacitor. The Uno in the
   drawing stands for the probe itself, so the Probe tab starts with **A2** and
   **D8** on the right nets.
3. Under **Measure parts**, **C1 ESR** should say it is ready and how small an
   ESR will show (about 0.7 Ω). Press **Fast capture** and read what it says
   the probe will drive. It will say the Uno's D8 must be an input: here that
   Uno is the probe, and nothing else is on the net. Then **Drive D8 and
   capture**.
4. Note the ESR and its ±, the capacitance and its ±, and whether the plot
   looks like a rise, a small step down, and a fall. Open "How it was read" and
   note the size of the jump in counts. A general-purpose 10 µF electrolytic
   is often a few ohms at these speeds; a low-ESR one may read "too small to
   read: under …", which is a correct answer.
5. **The check.** Put the 10 Ω resistor in series with the capacitor (between
   the node and the capacitor's plus leg; A2 stays on the node) and capture
   again. The ESR must read **10 Ω higher**, within the two results' ±. This is
   what tells you the jump is being read correctly, and it tests the 25 Ω the
   Studio assumes for the probe's pin: if the rise is 9 Ω or 11 Ω, note it.
6. Compare the capacitance with step 4 of the last section (same capacitor,
   read from slow edges) and with your meter.
7. Inductor, if you have one: **D7 → inductor → 220 Ω → GND**, with **A1**
   between the inductor and the resistor. The resistor must be on the ground
   side: the Studio refuses the other way round, and says why. Draw it the
   same way (the Uno's D7 to the inductor, its A1 on the node) and capture.
   It is listed as "L1 inductance". Note the inductance and its ±, the loop
   resistance in "How it was read", and the part's marked value. For a relay
   coil, measure its resistance with the meter and compare it with the loop
   resistance minus 220 Ω minus about 25 Ω.

## 6. The relay (Firefox, then Safari)

```sh
node studio/probe/relay.js
```

In each browser: Probe tab → **Use relay**. Note whether it connects, and any
prompt or console error if it does not. With the capacitor circuit of step 5
still built, make one fast capture through the relay: the request goes from
the page through the relay to the port, which nothing but a pseudo-terminal
has carried so far. What to expect, and what has and has not been tried
without a board, is in `README.md` under "Which browsers reach the relay":
Firefox should ask once and connect; Safari should connect from a Studio
served over http and be refused from the hosted (https) one, with the Probe
tab saying so. Safari itself has never been tried. On the hosted Studio a
Caddy front allows the relay only once the current `deploy/Caddyfile` is
deployed.

## What to write down

| Step | Result |
|---|---|
| Board and USB chip (Uno R3, Nano clone with CH340, …) | |
| 2. Self-test output, first run (paste it) | |
| 2. `BANDGAP_MV` used after calibrating, and the second run's Reference line | |
| 2. Fast capture rate by the probe's timer (samples/s) | |
| 2. A0 at capture speed: counts it moved, and mV against the stream | |
| 2. Loopback: the sample the edge shows at, and the "Sample 15 … 16 … 17" line | |
| 3. Port picker and permission prompt: anything unclear | |
| 3. A1 on the 10k/10k divider: board, solver, match or not | |
| 4. LED: reported forward voltage and ±, the "Read … at …" line, the meter's reading | |
| 4. R2 / R3: reported ratio and ±, the meter's two resistances | |
| 4. Capacitor: reported value, edges used, the meter's value if any | |
| 5. ESR of the 10 µF: value and ±, the jump in counts, the capacitance and ± | |
| 5. The same with 10 Ω added in series: value and ± (should be 10 Ω higher) | |
| 5. What the plot looked like; anything odd before or after the jump | |
| 5. Inductor: marked value, reported value and ±, loop resistance, the meter's coil resistance | |
| 6. Firefox: connected or not, and what it said; did a fast capture go through | |
| 6. Safari: connected or not, and what it said; did a fast capture go through | |
| Anything that looked wrong or was hard to follow | |

These answer the questions still open in `tasks/todo.md` under P13: ADC
accuracy, the reference calibration, USB latency, the WebSerial permission
flow, the relay in other browsers, and whether real readings are good enough
for Measure parts. For the fast capture they answer what only hardware can:
the real sample spacing, the sample the edge lands on, how good the converter
is at 1 MHz, the pin's resistance, and how a real electrolytic and a real
coil differ from the ideal ones the tests use.
