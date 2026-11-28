# Fabrication export

The Export dialog (Project menu, Export…) builds fabrication files from the
board on the PCB tab. This page says what each file holds, which footprints the
Studio knows, what the autorouter does and does not do, how the files were
checked, and what is not covered.

One rule runs through all of it: a file is offered only if a program that is
not the Studio has read it back and agreed with the board. A board that is not
ready is refused with the reason. Nothing here should be ordered without
looking at it first; see [Before you order](#before-you-order).

## What is offered

| Export | State | Holds |
| --- | --- | --- |
| Gerber + drill (zip) | offered | Six RS-274X layers, two Excellon drill files, a README |
| Pick & place (CSV) | offered | One row per part with a footprint |
| STL | offered | The board and part bodies as closed meshes |
| STEP | offered | The same solids as exact B-rep (AP214) |
| IPC-2581 | not offered | Nothing is built; see [Not covered](#not-covered) |

Every file uses one frame: **millimetres, origin at the lower-left corner of
the board outline seen from the top, X to the right, Y up.** Bottom-side files
are drawn as seen from the top (not mirrored).

### Gerber + drill package

`<project>-gerbers.zip` (stored, not compressed) holds:

| File | Layer |
| --- | --- |
| `<project>-F_Cu.gtl` | Top copper: tracks, every pad, vias |
| `<project>-B_Cu.gbl` | Bottom copper: tracks, through-hole pads, vias |
| `<project>-F_Mask.gts` | Top soldermask openings: each pad grown 0.05 mm a side |
| `<project>-B_Mask.gbs` | Bottom soldermask openings: through-hole pads |
| `<project>-F_Silkscreen.gto` | Top silkscreen: part outlines, pin-1 dots, designators |
| `<project>-Edge_Cuts.gm1` | Board outline, a 0.1 mm line centred on the edge |
| `<project>-PTH.drl` | Plated holes: through-hole pads and vias |
| `<project>-NPTH.drl` | Non-plated holes: the four 3.2 mm mounting holes |
| `README.txt` | Board size, counts, track widths, the routing and check result, generic headers |

Gerber details: RS-274X with X2 file attributes (`TF.FileFunction`,
`TF.FilePolarity`, `TF.SameCoordinates`), format 4.6, absolute coordinates,
standard circle and rectangle apertures only, straight strokes only, no arcs,
no regions, no aperture macros. Vias are covered by soldermask. Drill files are
Excellon with explicit decimal points; plating is stated by the X2 file
function, by each tool's `TA.AperFunction` and by a `;TYPE=` comment, because
readers differ in which they honour.

The Gerber download is **refused** while any connection is unrouted, the
clearance check fails, or a pin is wired to two nets. The dialog shows the
checklist row that says why.

### Pick & place

`<project>-pick-and-place.csv`, columns
`Ref, Value, Package, X(mm), Y(mm), Rotation(deg), Side, Mount, Note`.

- X and Y are the centre of the part's pad pattern.
- Rotation is counter-clockwise seen from the top; 0 is the footprint as drawn
  in the table below (pad 1 at the left).
- Every part is on the top side.
- **All parts with a footprint are listed, through-hole included**, with
  `Mount` = `SMD` or `THT`. A placement machine wants only the SMD rows.
- `Note` says `generic pin header` for a part that has no real footprint.

### STL and STEP

Both hold the same solids: the 1.6 mm board with its four mounting holes, and
one body per part standing on the top face, as a box or an upright cylinder of
the package's nominal size.

- STL is binary, with round faces cut into 48 flat sides.
- STEP is AP214 with exact planes, cylinders and circles, one
  `MANIFOLD_SOLID_BREP` per solid, named `board` and by designator.

Bodies are envelopes for checking fit, not vendor models. Pads, copper, pad
holes, vias and leads are not modelled. If parts overlap on the PCB their
bodies touch or intersect in these files too.

## The board

The PCB tab, the 3D tab and every export read one model
(`studio/app/src/canvas/pcb.ts`), so what is exported is what is shown.

- **Placement.** A part is placed automatically, in rows, the first time it
  appears. Dragging it stores its centre (`design.pcb[id] = { x, y }`, mm,
  0.5 mm grid); a double-click turns it a quarter turn (`rot`, degrees
  counter-clockwise, stored beside x and y). The schematic's own rotation is not
  applied to the board.
- **Outline.** A rectangle 6 mm beyond the outermost courtyard, with a 3.2 mm
  mounting hole 3.5 mm in from each corner. The outline cannot be edited.
- **Designators** are the ones used everywhere else in the Studio (R1, C1, D1,
  U1, V1).
- **Net labels are not parts.** A ground symbol or a named rail (5V, VCC) gets
  no footprint. Nets that touch ground symbols become one net; nets that touch
  rails of the same name become one net.
- **A supply** becomes a two-pin header so the board can be powered. With one
  wired pin, its second pad goes to the ground net.
- **A part with no pin on any net** has unknown pins and is left off the board.

The pre-export checklist says each of these for the board in hand: which parts
are labels, which have a generic header, which were left off.

## Footprints

A footprint is chosen from the part's Footprint field first, then from its
type. Pad 1 is square on through-hole parts.

| Part | Footprint field | Pattern | Pads | Drill |
| --- | --- | --- | --- | --- |
| Resistor | `0402` | chip | 0.54 × 0.64 at ±0.51 | – |
| | `0603` | chip | 0.80 × 0.95 at ±0.825 | – |
| | `0805` | chip | 1.025 × 1.40 at ±0.9125 | – |
| | `1206` | chip | 1.125 × 1.75 at ±1.4625 | – |
| Capacitor | `0402` | chip | 0.56 × 0.62 at ±0.48 | – |
| | `0603` | chip | 0.90 × 0.95 at ±0.775 | – |
| | `0805` | chip | 1.00 × 1.45 at ±0.95 | – |
| | `1206` | chip | 1.15 × 1.80 at ±1.475 | – |
| Inductor | `0402` | chip | 0.59 × 0.64 at ±0.485 | – |
| | `0603` | chip | 0.875 × 0.95 at ±0.7875 | – |
| | `0805` | chip | 0.875 × 1.20 at ±1.0625 | – |
| | `1206` | chip | 1.05 × 1.90 at ±1.575 | – |
| LED, diode | `0402` | chip | 0.59 × 0.64 at ±0.485 | – |
| | `0603` | chip | 0.875 × 0.95 at ±0.7875 | – |
| | `0805` | chip | 0.975 × 1.40 at ±0.9375 | – |
| | `1206` | chip | 1.25 × 1.75 at ±1.40 | – |
| Resistor, inductor | `THT` or empty | axial, 10.16 mm pitch | 1.6 | 0.8 |
| Diode | `THT` or empty | axial DO-41, 10.16 mm pitch | 2.2 | 1.1 |
| LED | `THT` or empty | 5 mm, 2.54 mm pitch | 1.8 | 0.9 |
| | contains `3mm` | 3 mm, 2.54 mm pitch | 1.8 | 0.9 |
| Capacitor | `THT` or empty | radial, 2.54 mm pitch | 1.6 | 0.8 |
| | contains `5mm` or `P5` | radial electrolytic, 5.0 mm pitch | 2.0 | 1.0 |
| Button, switch | `THT` or empty | 6 × 6 mm tactile, pins on 6.5 × 4.5 mm | 2.0 | 1.1 |
| Potentiometer | `THT` or empty | trimmer, 3 pins at 2.54 mm | 1.44 | 0.8 |
| | `Panel` | 16 mm pot, 3 pins at 5.0 mm | 3.0 | 1.2 |
| Supply | any | 1×2 pin header, 2.54 mm | 1.7 | 1.0 |
| Anything else | any | **generic** 1×N pin header, 2.54 mm | 1.7 | 1.0 |

All dimensions are millimetres. The chip patterns are the IPC-7351 nominal
("N") density patterns as published in the KiCad footprint library
(`R_0603_1608Metric` and its siblings, generated from the IPC-7351 equations
with IPC-SM-782 body sizes); the through-hole patterns are that library's
`R_Axial_DIN0207_…_P10.16mm`, `D_DO-41_…_P10.16mm`, `LED_D5.0mm`,
`LED_D3.0mm`, `C_Disc_D5.0mm_W2.5mm_P2.50mm` (drawn here at 2.54 mm),
`CP_Radial_D10.0mm_P5.00mm`, `SW_PUSH_6mm`, `Potentiometer_Bourns_3296W`,
`Potentiometer_Alps_RK163` and `PinHeader_1xNN_P2.54mm`. The numbers are in
`studio/app/src/canvas/footprints.ts`. Chip pads are plain rectangles; KiCad
rounds their corners.

Pin to pad: on a diode or LED pad 1 is the cathode. On the tactile switch, pins
1 and 3 are one terminal and pins 2 and 4 the other, as the schematic symbol
draws them.

### Generic headers

A module (Arduino Uno, ESP32 dev board), a sensor, an IC, or any part whose
Footprint field names a package that is not in the table gets a **single row of
pins at 2.54 mm**, one pin per pin of the part: the pins the symbol declares,
then the others the nets use, in natural order.

**The real part will not drop into these holes.** Dev-board header positions
differ by vendor and the Studio does not guess them. Wire the part to the
header, or fit a socket and jumper leads. The checklist, the README in the zip
and the `Note` column of the pick & place file all name these parts.

## The autorouter

Copper is routed automatically each time the design changes
(`studio/app/src/canvas/pcbroute.ts`). It is not stored and it cannot be edited
by hand.

- Two layers, a 0.25 mm grid, tracks in eight directions, vias 0.8 mm pad /
  0.4 mm hole (larger if the fab's minimum drill is larger).
- Track width is the net's width rule or its own width, otherwise 0.25 mm;
  clearance is the net's clearance rule, otherwise 0.2 mm. Neither goes under
  the minimums set in Design rules.
- Copper keeps 0.5 mm from the board edge and 0.3 mm from the mounting holes.
  No via is placed in or against a pad.
- Each net's pads are joined shortest connection first. The same design always
  routes the same way.
- A connection it cannot make is **left unrouted and reported**: dashed on the
  PCB tab, counted in the status and the checklist, and it blocks the Gerbers.

Limits to know:

- There is no rip-up and retry. An early track can box in a later one; moving
  parts apart usually fixes it. On 3,000 random test boards about 6 % of
  connections were left unrouted (half of those boards had parts thrown at
  random positions, some on top of each other).
- No copper pours, no ground plane, no length or impedance matching, no
  differential pairs. Every net is routed the same way.
- The search has a budget (4 million steps per board, 400,000 per connection).
  Past it the remaining connections are reported as unrouted.
- A board over about 75,000 mm² is routed on a 0.5 mm grid, where small chip
  pads (0402 to 0805) can be out of reach. Those connections are reported as
  unrouted.
- The stackup presets for 4 and 6 layers are not used: routing is always on
  top and bottom.

### The clearance check

After routing, a separate check (`studio/app/src/canvas/pcbcheck.ts`) measures
the finished copper from its shapes alone, with exact distances between
circles, rectangles and round-ended strokes. It shares no code path with the
router's grid. It reports, by pad name and distance:

- copper of two nets closer than their clearance, on either layer,
- copper closer than 0.5 mm to the edge or 0.3 mm to a mounting hole,
- two drilled holes less than 0.25 mm apart,
- a net whose pads are not actually joined by touching copper where the router
  says they are,
- a track or hole under the fab minimum.

Its result is the "Clearance check" row of the checklist and the status line of
the PCB tab. It also catches placement mistakes the router has no part in, such
as two parts dragged onto each other.

## How it was verified

Run it again with:

```
node scripts/studio-p18-fab-verify.mjs          # files read back by independent tools
npm run studio:build && node scripts/studio-p18-fab-export-verify.js   # the browser
npm test                                         # unit tests, no Python needed
```

The first script needs Python packages (its header says how to install them)
and says so and stops after the zip check when they are missing.

It builds the files for five test boards
(`studio/app/tests/fab-fixtures.mts`): `blink` (3 parts), `mixed` (14 parts,
one of every footprint family, 25 connections), `crossed` (two 12-pin headers
wired in reverse), `caged` (a resistor fenced in by header pins; 2 connections
cannot be routed) and `overlapped` (pads 0.1 mm apart). The Gerbers of the last
two are refused, as they should be. Result on 27 November 2026: 6 of 6 zip
checks and 123 of 123 reader checks passed.

| Tool | What it checked | Result |
| --- | --- | --- |
| `unzip -t`, `unzip -Z1` | The zip opens, every CRC holds, nine entries | 3 packages, no errors |
| gerbonara 1.6.3 | All 18 Gerber and 6 Excellon files parse; units and X2 file function of each; every flash has the model's shape, size and position; stroke counts and total track length; mask openings; silkscreen inside the outline; outline is the closed rectangle; holes at the model's positions and sizes, plated or not | `mixed`: 47 top and 37 bottom flashes, 96 and 43 strokes, 291.058 and 239.641 mm of track, 37 plated and 4 non-plated holes, all as the model |
| shapely 2.2.0 on gerbonara's parse | Rebuilt the copper with no knowledge of nets, joined layers at the plated holes, and extracted the netlist: no piece of copper carries two nets, none floats, every net is one piece. Then measured the smallest gap between nets and the distance to the edge | `blink` 4 nets, gap 0.295 mm; `mixed` 13 nets, gap 0.255 mm; `crossed` 12 nets, gap 0.250 mm (rule 0.2 mm). Smallest annular ring 0.2 mm. Copper at least 5.6 mm inside the edge |
| pygerber 2.4.3 | A second Gerber parser accepts all six layers of each package and reports the same extents | agreed |
| Python `csv` | The pick & place file parses; each part at the model's centre, inside the board | 3, 14, 2, 6 and 2 parts |
| trimesh 5.2.2 | The STL is watertight and consistently wound; one closed, outward-facing body per solid; each body has its analytic (faceted) volume | worst relative error 2.1 × 10⁻⁶ (STL stores 32-bit floats); `mixed`: 15 bodies, 1,452 triangles, 6,630.391 mm³ |
| numpy-stl 4.1.4 | A second STL reader: triangle count, closed, same volume | agreed |
| OpenCASCADE 8.0 (cadquery-ocp) | The STEP file loads; one valid closed solid per body; each solid's volume against the exact formula | worst relative error 1.2 × 10⁻¹⁴; `mixed` board 5,446.4302 mm³ |

The faceted STL board is 0.003 % larger than the exact one (5,446.577 against
5,446.430 mm³ for `mixed`) because a 48-sided hole is slightly smaller than a
round one.

The unit tests add: the router against the check on those boards and on 40
seeded random ones; the check against deliberately broken copper (a deleted
track, a track pulled off its pad, a track laid across another net, copper
nudged 0.05 mm inside the rule, off the board, onto a mounting hole); every
builder's bytes. A separate run of 3,000 random boards (50,875 connections)
found no fault in any routed track or via.

The browser harness (56 checks) confirms that the PCB tab draws the model's
copper, that panning and zooming do not route again, that the downloads are the
exporters' bytes, and that an unrouted or failing board is refused with the
reason.

### Not verified

- No board has been made from these files, and no fabricator's own checker
  (for example a JLCPCB or OSH Park upload) has been run on them.
- No Gerber viewer was used by a person to look at the result apart from
  pygerber's rendering during development.
- The footprints were copied from published patterns and compared by number in
  the tests; no real part has been soldered to one.
- STEP was read by OpenCASCADE only. No other CAD kernel was tried.
- Whether a given placement machine accepts the pick & place columns as they
  are was not tested.

## Not covered

- **IPC-2581.** Nothing is built. The rule for it is that the file must
  validate against the IPC-2581 Consortium's schema before it is offered, and
  that work has not been done. The consortium's own host refused the schema
  download; a copy of `IPC-2581C.xsd` is in the `diodeinc/pcb` repository on
  GitHub and would be the place to start.
- Solder paste layers, bottom silkscreen, a fabrication drawing, a drill map.
- Parts on the bottom side.
- Board shapes other than the rectangle, cut-outs, slots, panels.
- Manual track editing, copper pours, 4- and 6-layer routing.
- Footprints beyond the table: SOIC, QFN, SOT-23, connectors, module outlines.
- Text on the silkscreen other than designators; designators print capitals,
  digits and `- + _` only.

## Before you order

1. Open the Export dialog and read the checklist. Every row is derived from
   the board; none is a default.
2. If a part has a generic header, decide how the real part will reach it.
3. Open the Gerbers in a viewer (for example the fabricator's own preview) and
   look at both copper layers, the drill hits and the outline.
4. Compare the board size in `README.txt` with what you expect, and choose
   thickness, copper weight and finish with the fabricator; the files do not
   set them.
