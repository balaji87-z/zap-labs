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
| Gerber + drill (zip) | offered | Six RS-274X layers (seven when a part is on the bottom; two more, the inner copper layers, on a four-layer board), two Excellon drill files, a README |
| Pick & place (CSV) | offered | One row per part with a footprint, with its side |
| STL | offered | The board in its outline and part bodies, above and below it, as closed meshes |
| STEP | offered | The same solids as exact B-rep (AP214) |
| IPC-2581 (XML) | offered | One revision C file: the Gerbers' copper, holes, mask and silkscreen, with parts, packages, nets, a BOM that carries the design's part numbers, and the stack-up of a two-layer or a four-layer board |

Every file uses one frame: **millimetres, origin at the lower-left corner of
the board outline seen from the top, X to the right, Y up.** For a board that
is not a rectangle that corner is the lower-left corner of the box round the
outline, which need not be on the board. Bottom-side files
are drawn as seen from the top (not mirrored), parts on the bottom included:
see [Parts on the bottom side](#parts-on-the-bottom-side). A board has two
copper layers or four; see [Copper layers](#copper-layers).

### Gerber + drill package

`<project>-gerbers.zip` (stored, not compressed) holds:

| File | Layer |
| --- | --- |
| `<project>-F_Cu.gtl` | Top copper: tracks, every pad, vias |
| `<project>-In1_Cu.g2` | **Four-layer boards only.** Inner copper layer 1, the one next under the top: tracks on that layer, the land of every through-hole pad and via, and the pour or plane on it when the board has one. No surface-mount pad |
| `<project>-In2_Cu.g3` | **Four-layer boards only.** Inner copper layer 2, the one next above the bottom: the same |
| `<project>-B_Cu.gbl` | Bottom copper: tracks, through-hole pads, the pads of surface-mount parts on the bottom, vias, and the ground pour when the board has one on this layer |
| `<project>-F_Mask.gts` | Top soldermask openings: each pad on the top layer grown 0.05 mm a side |
| `<project>-B_Mask.gbs` | Bottom soldermask openings: through-hole pads and the pads of surface-mount parts on the bottom |
| `<project>-F_Silkscreen.gto` | Top silkscreen: outlines, pin-1 dots and designators of the parts on the top |
| `<project>-B_Silkscreen.gbo` | Bottom silkscreen: the same for the parts on the bottom. **Only in the package when a part is on the bottom** |
| `<project>-Edge_Cuts.gm1` | Board outline, a 0.1 mm line centred on the edge: one closed loop, straight edges as strokes and round ones as true arcs |
| `<project>-PTH.drl` | Plated holes: through-hole pads and vias |
| `<project>-NPTH.drl` | Non-plated holes: the mounting holes, four of 3.2 mm unless the design lists its own. With no mounting hole the file is still there, and holds none |
| `README.txt` | Board size (the box round the outline, and the shape when one was set), the number of copper layers, counts, track widths, the routing and check result, generic headers, and what the board is specified as: 1.6 mm, 2 layers, 1 oz copper; or, for a four-layer board, the four layers in order from the top with each file, the stack-up sheet by sheet with its source, and 1.6 mm, 4 layers, 1 oz copper on the outer layers and 0.5 oz on the inner ones |

Gerber details: RS-274X with X2 file attributes (`TF.FileFunction`,
`TF.FilePolarity`, `TF.SameCoordinates`), format 4.6, absolute coordinates,
standard circle and rectangle apertures only, no aperture macros. Every stroke
is straight but for the outline of a board with a round edge or rounded
corners: its arcs are true arcs (`G02` clockwise, `G03` counter-clockwise, in
`G75` mode, the centre given from the arc's start by `I` and `J`), not runs
of short lines. A rectangle with square corners, set or automatic, is drawn
with four strokes and the file holds no `G75`. A pad with rounded corners (the fine-pitch packages have
them) is flashed as the two rectangles and four circles that together are
exactly its shape: six flashes on the copper layer and six on the mask, not
one. A ground pour, or a supply plane, is the only thing drawn as regions
(`G36`/`G37`, one closed rectangle each); a board without one has none. Vias are covered by soldermask. The bottom
silkscreen's file function is `Legend,Bot`; like the other bottom layers it is
drawn as seen from the top, so its lettering is mirrored in the file and reads
the right way round on the board turned over. A board with every part on the
top gets the nine files it always got, byte for byte. There are no solder
paste layers, for either side. Drill files are
Excellon with explicit decimal points; plating is stated by the X2 file
function, by each tool's `TA.AperFunction` and by a `;TYPE=` comment, because
readers differ in which they honour.

**The copper files number the layers from the top.** On a two-layer board the
top is `Copper,L1,Top` and the bottom `Copper,L2,Bot`. On a four-layer board
the top is `Copper,L1,Top`, the inner files `Copper,L2,Inr` and
`Copper,L3,Inr`, and **the bottom becomes `Copper,L4,Bot`**; the drill files'
function says the span, `Plated,1,4,PTH` and `NonPlated,1,4,NPTH`, and are
otherwise as they were. The inner files are named as KiCad names them
(`In1_Cu.g2`, `In2_Cu.g3`), are drawn as seen from the top like every layer,
and come between the top and the bottom copper in the package. A two-layer
package has no inner file.

The Gerber download is **refused** while any connection is unrouted, the
clearance check fails, or a pin is wired to two nets. The dialog shows the
checklist row that says why. The IPC-2581 file carries the same copper and is
refused by the same rows, in the same words.

### Pick & place

`<project>-pick-and-place.csv`, columns
`Ref, Value, Package, X(mm), Y(mm), Rotation(deg), Side, Mount, Note`.

- X and Y are the centre of the part's pad pattern.
- X and Y are in the one frame, seen from the top, for both sides: a bottom
  part's X is not negated.
- `Side` is `top` or `bottom`.
- Rotation is **the orientation a KiCad position file gives the footprint**,
  counter-clockwise seen from the top. For a top part 0 is the footprint as
  drawn in the table below (pad 1 at the left). For a bottom part 0 is that
  footprint flipped top to bottom, as KiCad flips one (pad 1 still at the
  left, seen from the top), which is half a turn from the PCB tab's own
  `rot`: a bottom part stored with `rot` 90 is listed at 270. Conventions for
  bottom parts differ between tools and assembly houses; this is the one
  `pcbc` writes from the IPC-2581 file, and the two files agree row for row.
- **All parts with a footprint are listed, through-hole included**, with
  `Mount` = `SMD` or `THT`. A placement machine wants only the SMD rows.
- `Note` says `generic pin header` for a part that has no real footprint.

### STL and STEP

Both hold the same solids: the 1.6 mm board in its outline with its mounting
holes, and one body per part, as a box or an upright cylinder of the package's nominal
size. A part on the top stands on the top face (z from 1.6 mm up); a part on
the bottom hangs from the bottom face (z from 0 down to minus its height). A
dev-board pattern is only its header rows and has no body.

- STL is binary, with round faces cut into flat sides: a hole or a round body
  into 48, and each arc of a shaped outline into an even number of sides, at
  least 48 to a full turn and enough that **no side lies more than 0.01 mm
  inside its arc** (112 for a 48 mm circle, 12 for a 3 mm corner). Where an
  arc bulges into the board the flat sides lie that much outside it instead.
- STEP is AP214 with exact planes, cylinders and circles, one
  `MANIFOLD_SOLID_BREP` per solid, named `board` and by designator. An arc of
  the outline is a true arc there: one cylindrical face between two arcs of
  circle. Nothing in the STEP file is faceted.
- A mounting hole needs 0.25 mm of board between it and the edge or the next
  hole. While one has less, neither file is built and the checklist says
  which rule is broken; the copper check reports the hole.

Bodies are envelopes for checking fit, not vendor models. Pads, copper, pad
holes, vias and leads are not modelled. If parts overlap on the PCB their
bodies touch or intersect in these files too.

### IPC-2581

`<project>-ipc2581.xml` is one IPC-2581 **revision C** document
(`studio/app/src/canvas/ipc2581.ts`), function mode `ASSEMBLY`, in the frame
of the Gerbers. It is built from the same board and the same routed copper as
the Gerber package, and describes the same copper shape for shape.

| In the file | Holds |
| --- | --- |
| `Content` | The step, the seven layers (eight when a part is on the bottom) and the BOM it refers to; a dictionary of the circles, rectangles and rounded rectangles (`RectRound`) the pads, vias, mask openings and pin-1 dots use |
| `LogisticHeader`, `HistoryRecord` | Who sent it (see neutral values below); the time of the download, the project's name and revision, and "ZapLabs Studio" as the software, certification status `SELFTEST` |
| `Bom` | One item per group of parts with the same type, name, value, package, part number and manufacturer; each part's designator, package and `populate="true"`; the value, the package and "generic pin header" where that applies |
| `Avl` | The part number and manufacturer of each BOM item that has a part number in the design. Left out when no part has one |
| Layers | `F_Cu` and `B_Cu` (conductor), `Core` (dielectric), `F_Mask` and `B_Mask` (soldermask), `F_Silkscreen`, `B_Silkscreen` when a part is on the bottom, `Drill` (spanning `F_Cu` to `B_Cu`). **A four-layer board** has, between `F_Cu` and `B_Cu` and in this order, `Prepreg_1` (`DIELPREG`), `In1_Cu` (conductor, side `INTERNAL`), `Core`, `In2_Cu` and `Prepreg_2` |
| `Stackup` | Two layers: 0.035 mm of copper (1 oz) on each side of a 1.53 mm core, 1.6 mm overall. Four layers: seven sheets from the top down, 0.035 copper, 0.2104 prepreg, 0.0152 copper, 1.0788 core, 0.0152 copper, 0.2104 prepreg, 0.035 copper, which add up to the same 1.6 mm; see [Copper layers](#copper-layers) |
| `Step` `board` | The outline as the step's `Profile`, which is where the standard puts it (there is no separate outline layer): one polygon, counter-clockwise, a straight edge as a `PolyStepSegment` and an arc as the standard's `PolyStepCurve` with its centre and direction; a `PadStackDef` per kind of pad and via; a `Package` per footprint with its pins; a `Component` per part; a `LogicalNet` per net; the features of each layer |

What is on each layer:

- **Copper.** Every pad on the layers it is on (a surface-mount pad on its
  part's side only; a through-hole pad on every copper layer, the inner ones
  of a four-layer board included), with its net, its part and its pad number
  (and the schematic's pin name as the pin's title). Every track as a
  polyline with round ends at its own width, on its net, on its layer. Tracks
  drawn or locked by hand are ordinary copper here, as they are in the
  Gerbers. Vias as pads on every copper layer. A ground pour or a supply
  plane as filled rectangles on its net, one per rectangle of the model, on
  the layer the model has it on: exactly the regions of that layer's Gerber.
  A `PadStackDef` lists a land for each copper layer the pad or via is on:
  two for a hole through a two-layer board, four through a four-layer one,
  one for a surface-mount pad.
- **Drill.** Through-hole pads as `PLATED` holes and vias as `VIA` holes, each
  with its net and the padstack it belongs to; the mounting holes as
  `NONPLATED`.
- **Soldermask.** One opening per pad on each outer layer the pad is on,
  0.05 mm larger a side. Vias have none.
  The layers are written `POSITIVE` with the openings as their features, and
  the reader used below takes them that way.
- **Silkscreen.** The strokes and dots of the Gerber legend, grouped by part,
  each side on its own layer.
- **Parts.** A component's position is the centre of its pad pattern, its
  rotation is counter-clockwise seen from the top, and `mountType` is `SMT` or
  `THMT`. A part on the top is on `F_Cu`. A part on the bottom is on `B_Cu`
  (in the `Component` and in its BOM `RefDes`) with `mirror="true"` in its
  `Xform`, and its surface-mount pads use a padstack of their own
  (`SMD_BOTTOM_…`) with a land on `B_Cu` and an opening on `B_Mask`. A reader
  turns the package by the rotation first and mirrors it left to right
  second, so the rotation written for a bottom part is the PCB tab's `rot`
  taken the other way (`rot` 90 is written 270); see
  [Parts on the bottom side](#parts-on-the-bottom-side). A package's pins are at the footprint's
  own positions; its outline is the part body as the 3D exports have it (a
  rectangle or a circle), or the box round the pads for a dev-board pattern,
  which has no body.

**What the file specifies.** The Studio designs two kinds of board, both
1.6 mm thick, and the file says which; order the same:

| Stated | Value | Where it comes from |
| --- | --- | --- |
| Board thickness | 1.6 mm (`Stackup` `overallThickness`) | `BOARD_THICKNESS` in `studio/app/src/canvas/pcb.ts` |
| Copper layers | 2, or 4 | `design.fab.layers`; see [Copper layers](#copper-layers) |
| Copper weight | 1 oz finished on both layers, written as a thickness of 0.035 mm on `F_Cu` and `B_Cu` | `COPPER_THICKNESS` in the same file. An ounce of copper over a square foot is 28.35 g / (929.03 cm² × 8.96 g/cm³) = 34.1 µm thick; fabricators quote it as 35 µm (JLCPCB's copper weight guide: "1oz copper = copper thickness of 35 µm") |
| Core | 1.53 mm on two layers | What is left of the 1.6 mm once both copper layers are taken off |
| Inner copper, four layers | 0.5 oz, written as 0.0152 mm on `In1_Cu` and `In2_Cu` | `INNER_COPPER_THICKNESS`: the published figure of the build named under [Copper layers](#copper-layers) |
| Prepreg, four layers | 0.2104 mm between each outer layer and the inner layer next to it | `PREPREG_THICKNESS`, the same source |
| Core, four layers | 1.0788 mm | What is left of the 1.6 mm once the four copper layers and the two prepregs are taken off. The source publishes 1.065 mm |

The README in the Gerber zip and the note in the Export dialog state the same
thickness, layer count and copper weights. The laminate, the surface finish,
the colours, every tolerance and every dielectric constant are not stated
anywhere. **A stack-up is the fabricator's to confirm**: these are nominal
figures, a starting point for the order, not a specification a fabricator
has agreed to (the file says `PROPOSED`).

**Part numbers.** A part's part number and manufacturer are the two fields of
that name in the Inspector, the ones the BOM's CSV lists. The file carries
them the way the schema lays out: a `BomItem` is keyed by the Studio's own
name for it (`OEMDesignNumberRef`), and the approved-vendor list (`Avl`) gives
that key one `AvlMpn` (the part number) and one `AvlVendor`, which points at
an `Enterprise` in the `LogisticHeader` named after the manufacturer.

- A part with no part number has no entry in the list. Nothing is made up.
- Two parts of one value and package with different part numbers, or with
  different manufacturers, are two BOM items.
- A part number with no manufacturer points at the `UNKNOWN` enterprise.
- A manufacturer with no part number cannot be in the list, which is keyed by
  part number; it is written on the BOM item as text (`Textual` "Manufacturer").
  The reader used below does not show that text.
- A part number with two or more colons does not fit the schema's name type.
  It is not altered to fit: it is written on the item as text ("Part number")
  and has no entry in the list.
- Nothing is said about rank, choice or qualification of a part number, and no
  alternates are listed: the design holds one part number a part.

The pick & place file and the Gerbers do not carry part numbers and do not
change with them.

**Neutral values.** The schema requires these and the Studio has no basis for
them. Each carries the value that says nothing, and none should be read as a
specification:

| Field | Written | Why |
| --- | --- | --- |
| `tolPlus`, `tolMinus` on the stackup, its group and its layers | `0` | No thickness tolerance is known |
| `plusTol`, `minusTol` on every hole | `0` | No drill tolerance is known. The diameters are the nominal ones of the Gerber drill files |
| `Stackup` `whereMeasured`, `stackupStatus` | `OTHER`, `PROPOSED` | The 1.6 mm is nominal; nothing says where it is measured, and no fabricator has agreed to it |
| The sender's `Enterprise`, `Person` | id `UNKNOWN`, code `NONE`; name `UNKNOWN` | The Studio does not put an account or a company into a file. The role is `SENDER` |
| A manufacturer's `Enterprise` | id `MANUFACTURER_1`, `MANUFACTURER_2`, …; code `NONE` | The name is the design's. The schema also wants an id and a company code; the Studio has no code |
| `AvlVendor` of a part number with no manufacturer | `UNKNOWN` | The schema wants a vendor for every part number |
| `AvlHeader` `author`, `version` | `UNKNOWN`; the project's revision, or `1` before the first | No person is put into the file; the version must be a positive whole number |
| `Package` `type`, `pinOneOrientation` | `OTHER`, `OTHER` | The schema's lists do not map onto the Studio's footprints without guessing (a DIP is not known to be plastic or ceramic). `pinOne` names pad 1, and the pin positions say where it is |
| `Package` outline line width | `0` | The outline is a boundary, not a drawn line |
| `BomItem` `OEMDesignNumberRef`, `Component` `part`, `AvlItem` `OEMDesignNumber` | the value and the package, for example `10k R_0402_1005Metric`, numbered (`…_2`) where two items would share it | The schema wants a key for the item. This one is the Studio's, made of what it knows. **It is not a manufacturer's part number**: that is in the `Avl`, where the design has one. For an item with no part number, a reader may still list this key under that heading |
| `Certification` | `SELFTEST` | The file was checked by the tests below, not certified by the IPC-2581 Consortium |

Not in the file, because the Studio does not know them or does not have them:
laminate, surface finish, soldermask and silkscreen colour, impedance, any
`Spec`, alternate or supplier part numbers, part heights, solder paste for
either side, and test points.

Names: an IPC-2581 name may hold one colon and may not be empty, and nets,
packages and designators must be unique. A further colon in a name becomes
`_`, and the second of two nets (or designators) with one name gets `_2`, so
two nets called the same stay two nets. The Studio's own designators and the
usual net names pass through unchanged.

## The board

The PCB tab, the 3D tab and every export read one model
(`studio/app/src/canvas/pcb.ts`), so what is exported is what is shown.

- **Placement.** A part is placed automatically, in rows, the first time it
  appears. Dragging it stores its centre (`design.pcb[id] = { x, y }`, mm,
  0.5 mm grid); a double-click turns it a quarter turn (`rot`, degrees
  counter-clockwise, stored beside x and y). The schematic's own rotation is not
  applied to the board. A part is on the top unless it is turned over; see
  [Parts on the bottom side](#parts-on-the-bottom-side).
- **Outline.** Unless one is set: a rectangle 6 mm beyond the outermost
  courtyard, with a 3.2 mm mounting hole 3.5 mm in from each corner, which
  grows and shrinks with the parts. It can be set instead to a rectangle of
  a chosen size, a circle or a polygon, with rounded corners if wanted, and
  the holes can be placed by hand; see
  [The outline and the mounting holes](#the-outline-and-the-mounting-holes).
- **Designators** are the ones used everywhere else in the Studio (R1, C1, D1,
  U1, V1).
- **Net labels are not parts.** A ground symbol or a named rail (5V, VCC) gets
  no footprint. Nets that touch ground symbols become one net; nets that touch
  rails of the same name become one net.
- **A supply** becomes a two-pin header so the board can be powered. With one
  wired pin, its second pad goes to the ground net.
- **A part with no real pattern and no pin on any net** has unknown pins and
  is left off the board. A part with a real pattern is placed whether or not
  it is wired.

The pre-export checklist says each of these for the board in hand: which parts
are labels, which have a generic header, which were left off, which are on the
bottom, and, when the outline was set, what it is and which parts it leaves
over its edge.

### The outline and the mounting holes

The board's edge and its mounting holes are the user's to set. Both are stored
in the design, in board millimetres (x to the right, y down, the frame of
`design.pcb`):

```
design.fab.outline = { "kind": "rect", "x": .., "y": .., "w": .., "h": .., "r": .. }   top-left corner, size, corner radius (optional)
                   | { "kind": "circle", "cx": .., "cy": .., "d": .. }
                   | { "kind": "polygon", "pts": [{ "x": .., "y": .. }, …], "r": .. }  corners in order, either way round; radius optional
design.fab.holes   = [{ "x": .., "y": .., "d": .. }, …]                               non-plated mounting holes
```

**No stored outline is the automatic rectangle, exactly as before**: the same
box, the same four holes, and every file of every board that stores none is
byte for byte what it was (pinned by SHA-256 for 36 test boards).

- **Rectangle**: 2 to 500 mm each way; a corner radius from 0 to half the
  shorter side.
- **Circle**: 2 to 500 mm across.
- **Polygon**: 3 to 64 corners joined by straight sides of at least 0.5 mm,
  in a box of 2 to 500 mm each way, enclosing at least 1 mm². It must be
  simple: no two sides may cross or touch, and it may not fold back on
  itself. A corner radius rounds **every** corner with an arc tangent to both
  sides. A corner that points out is rounded off; a corner that points into
  the board (the inside corner of an L) is filled in by an arc that bulges
  into the board. The radius must fit: the two arcs at the ends of a side may
  not need more than the side's length, and the corner an arc cuts off may
  hold nothing else of the outline.
- **An outline that breaks one of these rules is refused, with the reason,
  and is never altered to fit.** On the PCB tab the change is not stored and
  the reason is announced ("Not stored: the outline crosses itself: the side
  from corner 5 to corner 1 meets the side from corner 2 to corner 3"). If a
  design already holds such an outline (edited by hand, or made by another
  version), the board is derived with the automatic rectangle, the PCB tab
  and the checklist say "The stored outline is not used" with the reason, and
  **every fabrication download is refused** until the outline is set again or
  Automatic is chosen. Anything under the key that is not one of the three
  shapes with numbers is refused the same way.
- **Internal cut-outs and slots are not offered**: the outline is one loop.

**One description, read by everything.** The board model carries the true
edge as `board.shape`: one closed loop of straight edges and circular arcs,
clockwise as drawn (`studio/app/src/canvas/outline.ts`). Beside it
`board.outline` is the box round that loop, which is the frame of every
export. A circle is two half circles; a rounded rectangle four edges and four
quarter circles.

| Reader | What it does with the edge |
| --- | --- |
| Router | Tracks, vias and the grid nodes it uses stay 0.5 mm inside the true edge; see [The autorouter](#the-autorouter) |
| Ground pour | Clipped to the true edge less 0.5 mm, on its 0.25 mm raster |
| Copper check | Measures every pad, track, via and pour rectangle against each line and each arc, with its own code; see [The clearance check](#the-clearance-check) |
| A piece being drawn by hand | Measured with the check's code, in the check's words |
| Gerber, IPC-2581, STL, STEP | The loop itself: strokes and arcs, segments and curve steps, flat sides within 0.01 mm, planes and cylinders |
| PCB tab, 3D tab | Drawn as the loop; the 3D tab as the prism the STL holds |

**Mounting holes.** `design.fab.holes` is the whole list when the design has
one, used as it stands: an empty list is a board with no mounting hole. A
hole is 0.5 to 20 mm across, at most 64 of them; an entry that is not three
numbers in that range is dropped. With no list:

- the automatic rectangle keeps its four corner holes;
- a set rectangle gets four 3.2 mm holes at its corners, 3.5 mm in, and
  where the corners are rounded by more than 3.5 mm, pulled in along the
  diagonal until each is as far from its corner's arc as it would be from a
  straight edge (3.94 mm in from both edges for 5 mm corners). A rectangle
  under 11.2 mm either way has no room for four and gets none;
- a circle or a polygon gets none: no place is the obvious one.

Holes stay non-plated (`NPTH.drl`, `NONPLATED` in IPC-2581). Moving, adding,
resizing or deleting one on the PCB tab turns the holes into a list of the
user's own; from then on they stay where they are when the outline is
resized, and move with it only when the whole outline is moved.

**A set outline does not grow with the parts, and nothing is mended
silently.**

- **Parts stay where they are.** The first time an outline is set on the PCB
  tab, the place of every part that had none stored is stored, so nothing
  moves.
- **A part added later, with no stored place, is put on the board where there
  is room**: the first spot, row by row from the top left on the 0.5 mm grid,
  where its courtyard is 1 mm inside the edge, 1 mm from every hole and 4 mm
  from every other courtyard (2 mm, then 1 mm, where 4 does not fit). **Where
  there is no room it is put in a row below the board and named**: "C3 found
  no room on the board and was put beside it".
- **A part that reaches the edge or lies beyond it is named** on the PCB tab
  and in the checklist: "D2 lies across the board edge", "U1 is outside the
  board". It is measured on pads and body; a courtyard's 0.25 mm margin may
  hang over. The part is not moved and the outline is not grown. By itself
  this is a warning: a connector may hang over an edge on purpose.
- **Copper outside the keep-in fails the copper check**, by name and
  distance, and the check refuses the Gerbers and IPC-2581 as it does for any
  other fault: "D2 pad 2 lies outside the board edge; copper must stay 0.5 mm
  inside". A pad there is not routed to; its connection is reported open.
  The same holds for stored copper, and for a pour, which is clipped and so
  never there.
- **A mounting hole nearer than 0.25 mm to the edge, across it or off the
  board fails the check too**, as does one that close to another hole, and
  the STL and STEP files are refused until it is moved.

**On the PCB tab.** "Board" on the toolbar is a mode, like "Route by hand":
its button shows pressed, parts do not move in it, and its panel sits clear
of the board (the view is fitted between the toolbar and the panel, and
again only if the board grows out of sight).

- **Shape:** four buttons, Automatic, Rectangle, Circle, Polygon; the one in
  use shows pressed. A new shape starts from the box the board had: the box
  itself, the circle through its corners (so everything stays inside), or
  its four corners.
- **Size as numbers:** width, height and corner radius for a rectangle, the
  diameter for a circle, the corner radius for a polygon, and the diameter
  of the picked hole, each a text field in millimetres stored on Enter or on
  leaving the field. A width keeps the left edge, a height the top edge.
- **Handles:** the middle of the outline (moves all of it, and the user's
  holes with it), the four corners and four edges of a rectangle, the rim of
  a circle, each corner of a polygon, each hole. A handle is dragged with
  the mouse and comes to rest on the 0.5 mm grid; while it is dragged the
  outline it would give is drawn dashed, red with the reason when it could
  not be stored.
- **Corners of a polygon:** a press on the mark in the middle of a side adds
  a corner there; the picked corner is removed with Delete (three stay).
- **Holes:** "Add hole" (or H) puts a 3.2 mm hole in the middle of the board
  and picks it; it is moved like any handle, resized in its field, removed
  with Delete.
- **By keyboard:** every button and field is reached with Tab. On the board,
  N and Shift+N pick the next and the previous handle, the arrow keys move
  the picked one 0.5 mm (2.5 mm with Shift; an edge only along its own axis;
  the rim out with Right or Up and in with Left or Down), A adds a corner
  after the picked corner, H adds a hole, Delete removes the picked corner
  or hole, Escape lets go of the handle and then leaves the mode.
- **Announced:** each pick and each change is said in a live region
  ("Picked the right edge, at 50, 12 mm", "Outline: rectangle 56 by 28 mm,
  corners rounded to 4 mm", "Hole 5 removed: 4 mounting holes left"), a
  refusal with its reason, and the summary for a screen reader states the
  outline, the holes and any part over the edge.
- **One step of history a change.** Each stored change is one save through
  the path every PCB-tab edit takes, with the stored copper settled in the
  same change. One arrow key press is one step.
- **Automatic** asks first: it says that the outline and the holes that were
  set will be removed and the parts stay where they are, and does it on
  "Remove the outline and holes I set". One undo brings them back.

Limits to know:

- An inside corner of a polygon is exported sharp unless a corner radius is
  set. A router bit cannot cut a sharp inside corner; a fabricator leaves a
  radius there of about the bit's own, commonly near 1 mm. Nothing here
  checks a radius against a bit.
- The corner radius is one for the whole outline. A neck of board too thin
  to mill, or to survive, is not looked for: the polygon only has to be
  simple.
- A set outline places new parts row by row from the top left; it does not
  pack, turn or use the bottom side to make room.
- The handles and the typed sizes are on a 0.5 mm grid and to 0.001 mm; a
  polygon's corners cannot be typed as numbers.
- Parts cannot be dragged in Board mode, and the outline cannot be dragged
  in the other modes.

### Parts on the bottom side

Any part can be on the bottom of the board. It is stored beside the part's
place as `design.pcb[id].side = "bottom"`; no `side`, or any other value, is
the top.

**One frame.** The board model, the PCB tab and every file keep the one frame:
the board seen from above. Nothing is ever described "as seen from below".

- A bottom part is its footprint **mirrored left to right** (footprint x
  becomes −x) **and then turned** by `rot`.
- `rot` means for a bottom part what it means for a top part: degrees
  counter-clockwise **as seen from above**, through the board, in steps of 90.
  At `rot` 0 pad 1 of a bottom part is at the right in the top view; turn the
  board over about its vertical axis and it is at the left, where the
  footprint table draws it.
- The courtyard and the body are the same size on either side; only the
  handedness of the pads changes. A dev-board pattern's header rows are
  mirrored with it.
- A surface-mount pad is on the outer copper layer of its part's side, and has
  its soldermask opening there. A through-hole pad is on every copper layer
  (both, or all four) whichever side its part is on; the part's body is on its own side and is soldered on
  the other. One function, `padLayers()` in `studio/app/src/canvas/pcb.ts`,
  says which copper layers a pad is on, and the router, the check, the pour,
  stored copper and every exporter ask it.

Each export converts from that one definition:

| Export | A bottom part |
| --- | --- |
| Gerbers | Its surface-mount pads on `B_Cu` and `B_Mask` only, where the model has them; its print on `B_Silkscreen`, drawn as seen from the top, so the designator is lettered backwards in the file |
| Pick & place | `Side` = `bottom`, X and Y unchanged, rotation `(rot + 180) mod 360`: the orientation KiCad reports for a footprint flipped top to bottom |
| IPC-2581 | `layerRef="B_Cu"`, `mirror="true"`, rotation `(360 − rot) mod 360`: the reader turns first and mirrors second |
| STL, STEP | Its body from z = 0 down |

**What may overlap.**

- Two parts on the same side overlap where their courtyards cross, as before.
- Two parts on opposite sides **may share board**. They overlap only where
  one of them goes through it: a drilled pad of either part, with 0.25 mm
  round it (the courtyard's margin), may not lie in the other part's
  courtyard. So two surface-mount parts can sit back to back; a chip part can
  sit on the bottom under the body of an axial resistor on the top, between
  its leads; it cannot sit under one of the leads, which come out there.
- An overlap is a warning in the checklist, with each part's side when the
  board is two-sided. It does not refuse a download; what does is copper too
  close, which the clearance check measures layer by layer.
- The automatic placement gives each new part its own patch of board and never
  puts two parts back to back; that is done by dragging.
- Nothing knows how high a part is against what is on the other side of the
  board or beyond it. The Studio does not judge whether a board can be
  assembled: parts on both sides usually mean two soldering passes.

**On the PCB tab.** Press a part to pick it (N and Shift+N pick the next and
the one before from the keyboard; Escape lets go). The "Flip … to the bottom"
button, or F, turns the picked part over, and again to turn it back. Where two
parts are back to back a press picks the one on the top; N reaches the other.
The flip and whatever stored copper followed it are one step of history. A part on the
bottom is drawn as it lies seen from above: mirrored, its outline dashed, its
surface-mount pads hollow, dashed and in the bottom copper's colour, its
designator lettered backwards as the bottom silkscreen has it; the legend says
what the dashed outline means. What was picked and which side it is on, and
what a flip did, are announced ("R1 turned over: it is now on the bottom
side"), and the summary for a screen reader names the parts on the bottom.
In "Route by hand" parts do not move and F is not a key.

**On the 3D tab** a bottom part's body hangs below the board, where the board
hides it. When the board has one, "View from below" turns the board over
about its vertical axis, so the bottom face, its pads and its parts are the
ones in sight.

### Copper layers

A board has two copper layers, or four. Four is stored as
`design.fab.layers = 4`. No such key, or any other value, is two layers, and
a two-layer board is, in every file, byte for byte what it was before four
could be chosen (pinned by SHA-256 for 42 test boards).

**A layer is a number, and a number never changes its meaning.**

| Number | Layer | On two layers | On four layers |
| --- | --- | --- | --- |
| 0 | top | the first | the first |
| 2 | inner 1 | not there | the second: next under the top |
| 3 | inner 2 | not there | the third: next above the bottom |
| 1 | bottom | the second | the fourth |

From the top down the order is **0, 1** on two layers and **0, 2, 3, 1** on
four. Copper stored on layer 1 (`design.fab.tracks`) is on the bottom
whatever the count, and a bottom part's surface-mount pads are on layer 1 on
both: nothing stored is converted when the count changes. `board.layers`
lists a board's layers in that order, and one function, `copperLayer()` in
`studio/app/src/canvas/pcb.ts`, turns a number into the layer's place in the
board and its name everywhere:

| | top | inner 1 | inner 2 | bottom |
| --- | --- | --- | --- | --- |
| On the PCB tab, in the check and the checklist | top | inner 1 | inner 2 | bottom |
| Gerber file | `F_Cu.gtl` | `In1_Cu.g2` | `In2_Cu.g3` | `B_Cu.gbl` |
| X2 file function, four layers | `Copper,L1,Top` | `Copper,L2,Inr` | `Copper,L3,Inr` | `Copper,L4,Bot` |
| X2 file function, two layers | `Copper,L1,Top` | | | `Copper,L2,Bot` |
| IPC-2581 layer | `F_Cu` | `In1_Cu` | `In2_Cu` | `B_Cu` |
| Finished copper | 1 oz, 0.035 mm | 0.5 oz, 0.0152 mm | 0.5 oz, 0.0152 mm | 1 oz, 0.035 mm |

**Through holes only.** A via and a through-hole pad go through the whole
board and have their full land on every copper layer; a land on an inner
layer that nothing joins is still there. A surface-mount pad is on the outer
layer of its part's side and on no other. There are no blind vias, no buried
vias and no microvias, and none can be drawn by hand.

**The stack-up is a stated nominal.** A two-layer board is 1 oz copper on
each side of a core, 1.6 mm overall, as before. A four-layer board is
specified as one fabricator's published standard build of that thickness,
JLCPCB's `JLC04161H-7628`, taken from the page "Controlled Impedance PCB
Layer Stackup" (jlcpcb.com/impedance, the 4-layer table for 1.6 mm, 1 oz
outer and 0.5 oz inner copper; read on 28 November 2026). The page gives the
same seven figures as its "No requirement" stack-up for that thickness.

| From the top | Sheet | Published | Written in the files |
| --- | --- | --- | --- |
| 1 | Top copper (L1) | 0.035 mm | 0.035 mm |
| 2 | Prepreg, 7628 × 1 | 0.2104 mm | 0.2104 mm |
| 3 | Inner copper (L2) | 0.0152 mm | 0.0152 mm |
| 4 | Core | 1.065 mm ("1.1 mm H/HOZ with copper") | **1.0788 mm** |
| 5 | Inner copper (L3) | 0.0152 mm | 0.0152 mm |
| 6 | Prepreg, 7628 × 1 | 0.2104 mm | 0.2104 mm |
| 7 | Bottom copper (L4) | 0.035 mm | 0.035 mm |
| | Together | 1.5862 mm, sold as 1.6 mm | 1.6 mm |

- **One figure is not the published one, and this is why.** The published
  sheets add up to 1.5862 mm and the build is sold as 1.6 mm (soldermask and
  plating are not in the table). Every file the Studio writes states the
  board as 1.6 mm, and an IPC-2581 stack-up has to add up to its overall
  thickness, so the core is written as what is left of 1.6 mm once the
  copper and the prepreg are taken off: 1.0788 mm, 0.0138 mm more than
  published. The README in the Gerber zip prints both figures.
- **A stack-up is the fabricator's to confirm.** These are one fabricator's
  nominal figures on one day. Another fabricator's standard four-layer board
  differs, and this one's may change. The numbers are in the files so that
  the order has a starting point; none was agreed by anyone.
- Nothing is derived from the stack-up. The Studio computes no impedance,
  writes no dielectric constant, and its track widths are the design rules',
  whatever the layer.
- The constants are beside the two-layer ones in `pcb.ts`
  (`INNER_COPPER_THICKNESS`, `PREPREG_THICKNESS`, `FOUR_LAYER_CORE_PUBLISHED`,
  `FOUR_LAYER_BUILD`), with the source in the comment, and `stackupOf()`
  returns the sheets from the top down for the README, the IPC-2581 file and
  the tests.

**What four layers change, reader by reader.**

| Reader | On a four-layer board |
| --- | --- |
| Router | Routes on the two outer layers first, then opens the inner two for what is left; see [The autorouter](#the-autorouter) |
| Pours | The ground pour goes on the inner layer under the top unless other layers are chosen, a supply net can have a plane on an inner layer, and a plane makes the connections it reaches; see [The ground pour](#the-ground-pour) |
| Copper check | Measures every layer; see [The clearance check](#the-clearance-check) |
| Stored copper | A drawn or locked track may be on any of the four layers; a part turned over carries its own copper to the layer as far from the bottom as it was from the top (inner 1 to inner 2) |
| Gerbers | Two more copper files, the bottom numbered L4, the README's list of layers and stack-up |
| IPC-2581 | Four conductor layers, two prepregs and the core, a stack-up of seven sheets, lands on every layer a hole goes through |
| Pick & place, STL, STEP | Nothing. They are the same bytes as for the same board on two layers |
| 3D tab | Nothing: it draws no copper |

**On the PCB tab.**

- **Choosing.** In Board mode the panel has "Two layers" and "Four layers";
  the one in use shows pressed. Each change is one saved step and is
  announced ("The board has four copper layers now, from the top down: top,
  inner 1, inner 2, bottom. Vias and through-hole pads go through all
  four.").
- **Telling the layers apart.** Each layer has its own colour. The inner two
  also have a line pattern each, so that they are told apart, and from the
  outer layers, without colour: inner 1 is drawn in long dashes and inner 2
  in dots, tracks and keys alike, and a pour on inner 1 is hatched with
  diagonal lines and one on inner 2 with dots. The top and the bottom are
  solid, as they were; those two are still told from each other by colour
  alone.
- **Showing and hiding.** The keys in the legend at the bottom left are
  buttons, one a layer, in the order of the layers, on two-layer boards too.
  A press, or Space or Enter when it has the focus, hides that layer's
  tracks and its pour, and the next press shows them again; a hidden key is
  struck through. Pads and vias stay, since they are on more than one
  layer. Hiding is a way of looking, not a change to the board: nothing is
  saved, and what was done is announced ("The inner 1 copper layer is
  hidden: 3 of 4 layers shown. …"). The summary for a screen reader lists
  the layers and which are not shown.
- **Routing by hand** picks its layer among the four: see
  [Routing by hand](#routing-by-hand).
- **Pours and a plane.** On four layers the Board panel says which layers
  carry the ground pour (inner 1, inner 2, bottom; any of them, or none) and
  has a list of the board's nets for a supply plane.
- **Going back to two layers.** With nothing stored on an inner layer it is
  one step. With a hand-drawn or locked track there, the panel first says
  what will happen and asks: the track is **not deleted**. It stays in the
  design exactly as stored, is drawn dashed in red, is in no file, and the
  copper check reports it ("1 hand-drawn piece of copper is on an inner
  layer, and the board has two layers: it is in no file. …"), which refuses
  the Gerbers and IPC-2581, as for copper whose net is gone. It ends when
  the board has four layers again (the track is copper again, as it was) or
  when "Delete stray tracks" removes it. Meanwhile the autorouter makes the
  connection again on two layers where it can. A ground pour chosen for an
  inner layer and a supply plane are not made on two layers, the checklist
  says so, and the choice is kept for when the board has four again.

Limits to know:

- Two or four. Six layers and more, and odd counts, are not offered.
- The inner layers cannot be given other copper weights, and the 1.6 mm is
  fixed; a 0.8 or 1.0 mm four-layer board is not offered.
- The top and the bottom copper are told apart by colour alone on the PCB
  tab, as before this step; only the inner layers gained a pattern.
- A layer cannot be locked against editing or dimmed; it is shown or hidden.
- The Layers panel beside the schematic (its 2, 4 and 6 layer presets) is
  about the drawing layers of the canvas and does not set the board's copper
  layers; the Board control on the PCB tab does.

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
| LED | `THT`, `LED-5MM` or empty | 5 mm, 2.54 mm pitch | 1.8 | 0.9 |
| | `LED-3MM`, or contains `3mm` | 3 mm, 2.54 mm pitch | 1.8 | 0.9 |
| Capacitor | `THT` or empty | radial, 2.54 mm pitch | 1.6 | 0.8 |
| | contains `5mm` or `P5` (`RADIAL-5MM`) | radial electrolytic, 5.0 mm pitch | 2.0 | 1.0 |
| Button, switch | `THT`, `BTN-6MM`, `SW_PUSH_6mm` or empty | 6 × 6 mm tactile, pins on 6.5 × 4.5 mm | 2.0 | 1.1 |
| Potentiometer | `THT` or empty | trimmer, 3 pins at 2.54 mm | 1.44 | 0.8 |
| | `Panel` | 16 mm pot, 3 pins at 5.0 mm | 3.0 | 1.2 |
| Supply | any | 1×2 pin header, 2.54 mm | 1.7 | 1.0 |
| An IC | a package name, see [IC packages](#ic-packages) | DIP, SOIC, SOT-23, TO-220, TO-92 | | |
| | a library file name, see [Fine-pitch packages](#fine-pitch-packages) | TQFP, LQFP, QFN, TSSOP, SSOP, MSOP | 0.2 to 0.55 wide | – |
| A dev board | a board name, see [Dev boards](#dev-boards) | Arduino Uno R3, Arduino Nano, ESP32-DevKitC V4, the 30-pin DOIT ESP32 DEVKIT V1 | 1.6 or 1.7 | 1.0 |
| A breakout board | a board name, see [Breakout boards](#breakout-boards) | Adafruit BMP280, Adafruit 1.3 inch SSD1306 OLED, EastRising 0.91 inch OLED | 1.7 | 1.0 |
| DHT11, DHT22, buzzer | a part name, see [Sensors and the buzzer](#sensors-and-the-buzzer) | 4 pins in a row at 2.54 mm; 2 pins 7.6 mm apart | 1.5; 2.0 | 0.8; 1.0 |
| Anything else | any | **generic** 1×N pin header, 2.54 mm | 1.7 | 1.0 |

All dimensions are millimetres. The chip patterns are the IPC-7351 nominal
("N") density patterns as published in the KiCad footprint library
(`R_0603_1608Metric` and its siblings, generated from the IPC-7351 equations
with IPC-SM-782 body sizes); the through-hole patterns are that library's
`R_Axial_DIN0207_…_P10.16mm`, `D_DO-41_…_P10.16mm`, `LED_D5.0mm`,
`LED_D3.0mm`, `C_Disc_D5.0mm_W2.5mm_P2.50mm` (drawn here at 2.54 mm),
`CP_Radial_D10.0mm_P5.00mm`, `SW_PUSH_6mm`, `Potentiometer_Bourns_3296W`,
`Potentiometer_Alps_RK163` and `PinHeader_1xNN_P2.54mm`. The numbers are in
`studio/app/src/canvas/footprints.ts`.

Pin to pad: on a diode or LED pad 1 is the cathode. On the tactile switch, pins
1 and 3 are one terminal and pins 2 and 4 the other, as the schematic symbol
draws them.

### IC packages

Type the package into the part's Footprint field. Patterns are the KiCad
footprint library's, drawn as that library draws them: seen from above, pad 1
at the top left, numbers running down the left side and back up the right.
That is also rotation 0 in the pick & place file.

| Footprint field | Library file | Pads | Drill |
| --- | --- | --- | --- |
| `DIP-4`, `-6`, `-8`, `-10`, `-12`, `-14`, `-16`, `-18`, `-20`, `-22`, `-24`, `-28` | `DIP-NN_W7.62mm`: rows 7.62 mm apart (300 mil), 2.54 mm pitch | 1.6 round, pad 1 square | 0.8 |
| `DIP-24 wide`, `DIP-28 wide`, `DIP-32`, `DIP-40`, `DIP-48` | `DIP-NN_W15.24mm`: rows 15.24 mm apart (600 mil) | 1.6 round, pad 1 square | 0.8 |
| `SOIC-8`, `SOIC-14`, `SOIC-16` | `SOIC-NN_3.9x…mm_P1.27mm`: narrow 3.9 mm body, 1.27 mm pitch | 1.95 × 0.6 at ±2.475, 0.67 apart | – |
| `SOT-23` | `SOT-23`: pads 1 and 2 on the left, 3 on the right | 1.475 × 0.6 at ±0.9375 | – |
| `SOT-23-5`, `SOT-23-6` | `SOT-23-5`, `SOT-23-6`: 0.95 mm pitch | 1.325 × 0.6 at ±1.1375, 0.35 apart | – |
| `TO-220` | `TO-220-3_Vertical`: 3 leads at 2.54 mm, upright | 1.905 round, pad 1 1.905 × 2.0 | 1.1 |
| `TO-92` | `TO-92_Inline_Wide`: 3 leads **spread to 2.54 mm**, in a line | 1.5 round, pad 1 square | 0.8 |

- Other spellings that mean the same are read: `DIP8`, `PDIP-8`,
  `DIP-28_W15.24mm`, `DIP-24-600mil`, `SO-8`, `SOT23-5`, `TO-220-3`, and the
  library's full names. A name that means another package is not: `SOIC-16W`,
  `SOP-8`, `SOT-223`, `TO-220-5` get a generic header.
- Up to 28 pins a DIP is the 300 mil one unless the field says `wide`,
  `600mil` or `W15.24mm`. Above 28 pins only the 600 mil pattern exists here.
  DIP-24 and DIP-28 parts are sold in both widths: check the datasheet.
- `TO-92` is the pattern with the leads bent out to 2.54 mm. The straight
  1.27 mm pattern is not offered: its pads are 0.22 mm apart with a 0.15 mm
  ring.
- For TO-220 the part's centre (and its pick & place position) is the centre
  of the body, 0.95 mm behind the row of leads.

**Pins go to pads by number, and only by number.** A pin named `1`, `Pin1` or
`pin 1` lands on pad 1. The Studio has no pinout for any IC, and the same
package carries different pinouts (a 2N3904 and a BC547 are both TO-92 and are
not wired alike), so a pin called `VCC` or `OUT` is never placed by guessing.
If any wired pin of the part has a name instead of a number, the whole part
keeps the generic header and the reason names the pins. Number the pins from
the datasheet's package drawing to get the real pattern. Pins that are not
wired are simply unconnected pads, and a part whose Footprint field names a
package or a board is placed even before any of its pins is wired.

### Fine-pitch packages

Quad flat packs, QFNs and the small-outline packages finer than 1.27 mm.
Each pattern is **one file of the KiCad footprint library**
(`Package_QFP.pretty`, `Package_DFN_QFN.pretty`, `Package_SO.pretty`), found
by that file's name and drawn as the library draws it: seen from above, pad 1
at the top of the left side, numbers running counter-clockwise. Pins go to
pads by number only, as for every IC.

| Family | Files | Pin counts | Pitch (mm) | Pads (mm) |
| --- | --- | --- | --- | --- |
| `TQFP`, `LQFP` | 15 | 32, 44, 48, 64, 100 | 0.8, 0.5; one file at 0.4 | 1.475 to 1.6 long, 0.55 to 0.2 wide |
| `QFN` with one exposed pad | 72 | 16, 20, 24, 28, 32, 40, 44, 48, 56 | 0.8, 0.65, 0.5, 0.4 | 0.6 to 1.1 long, 0.35 to 0.2 wide, and the exposed pad |
| `TSSOP` | 14 | 8, 14, 16, 20, 24, 28 | 0.65, 0.5 | 1.1 to 1.55 long, 0.4 or 0.3 wide |
| `SSOP` | 9 | 16, 20, 24, 28 | 0.65, 0.635 | 1.0 to 1.9 long, 0.4 wide |
| `MSOP` | 1 | 8 | 0.65 | 1.625 × 0.4 |

That is 111 files: 7 at 0.8 mm pitch, 34 at 0.65 or 0.635 mm, 57 at 0.5 mm
and 13 at 0.4 mm. The list, with each file's numbers, is `FINE_ROWS` in
`studio/app/src/canvas/footprints.ts`. The file names KiCad's own symbols give
seven common parts (checked by the script below):

| Part | Footprint field |
| --- | --- |
| ATmega328P in TQFP (-AU) | `TQFP-32_7x7mm_P0.8mm` |
| ATmega328P in QFN (-MU) | `QFN-32-1EP_5x5mm_P0.5mm_EP3.1x3.1mm` |
| ATmega32U4 in QFN (-MU) | `QFN-44-1EP_7x7mm_P0.5mm_EP5.2x5.2mm` |
| STM32F103C8T6 | `LQFP-48_7x7mm_P0.5mm` (or `LQFP48`) |
| RP2040 | `QFN-56-1EP_7x7mm_P0.4mm_EP3.2x3.2mm` |
| FT232RL | `SSOP-28_5.3x10.2mm_P0.65mm` |
| CP2102N, 24 pins | `QFN-24-1EP_4x4mm_P0.5mm_EP2.6x2.6mm` |

A part number's suffix decides the package, and a QFN's exposed pad differs
from part to part: take the name from the data sheet of the part in hand.

**Names.** The library's file name always works, in any case. A shorter name
is taken **only when exactly one file of the library fits it**:

- `LQFP48`, `TQFP-44`, `LQFP-100`, `MSOP-8`: the library has one such file.
- A body size, a pitch or an exposed pad narrows a name down:
  `TQFP-32 7x7`, `TQFP-32 P0.8`, `TSSOP-14 0.65mm`, `QFN-40 6x6`,
  `QFN-32 5x5 EP3.1`.
- A name that fits several files is **not resolved**. The part keeps the
  generic header and the reason lists what the name could mean: `TQFP-32` is
  5 × 5 mm at 0.5 mm pitch or 7 × 7 mm at 0.8 mm; `QFN-32` is 4 × 4, 5 × 5 or
  7 × 7 mm with exposed pads of several sizes; `QFN-32 5x5` still leaves six
  exposed pads from 3.1 to 3.7 mm. The Studio does not pick one.
- `TSSOP-14` and `TSSOP-16` are also not resolved, although the Studio has one
  file of each: the library has a second at 0.4 mm pitch, which is left out
  (below). `TSSOP-14 0.65mm` or the full name says which.

**Left out, by name.** 28 files of these families and pin counts are in the
library and not in the Studio; naming one gives the generic header and the
reason:

- 10 whose pads are 0.15 mm apart, under the 0.2 mm the Studio keeps between
  copper: `LQFP-64` and `TQFP-64` 7 × 7 mm at 0.4 mm pitch, `MSOP-10`,
  `SSOP-16_5.3x6.2mm`, the four TSSOPs at 0.4 mm pitch, and one QFN-28 and one
  QFN-40 at 0.4 mm pitch with 0.25 mm pads.
- 18 QFNs that are not a ring of identical pads round a square body with one
  exposed pad: rectangular bodies (3 × 4, 4 × 5 mm and so on), files whose
  corner pads are cut at an angle, one with pulled-back pads, one with
  fourteen pads on two sides and ten on the other two (the ESP32's own
  QFN-48, at 0.35 mm pitch), and `QFN-28_4x4mm_P0.5mm`, which has no exposed
  pad.

Not offered at all: the library's `_ThermalVias` variants (the same lands with
vias drilled in the exposed pad), TQFP, LQFP, TSSOP and MSOP **with** an
exposed pad, QFN-64 and larger, DFN, other pin counts, BGA.

**The exposed pad** is the pad after the last pin, as in the library: pad 33
of a QFN-32, pad 57 of the RP2040. Wire a pin named by that number, or `EP`
(`EPAD`, `Exposed pad`, `Thermal pad`), to the net it belongs on, which for
most parts is ground: the data sheet says. The name is the package's, not one
chip's, so it is the one pin name of an IC the Studio reads.

- Not wired, it is still copper under the chip, on no net.
- It lies inside the ring of pins, so the router can reach it in two ways
  only: **from a pin of the ring on the same net**, by a short track inwards
  (a pin in the middle of a side; beside a corner the next side's first pad
  is too close), or, where the ring stands far enough from the pad
  (1.4 mm on the RP2040's QFN-56), **through a via between the two**.
- Where neither is there, the connection is left unrouted and reported, like
  any other. Draw it by hand: [Routing by hand](#routing-by-hand) starts on
  the pad, and a layer change there puts a via in the pad.
- The router itself never puts a via in a pad, this one included, and the
  Studio places no thermal vias.

**Solder paste.** These packages are assembled by printing paste through a
stencil, and a stencil is cut from a paste layer. **The Studio exports no
paste layer**, in the Gerbers or in IPC-2581, so a stencil cannot be ordered
from its files as they are. The library's files do hold one: an opening over
each pin pad, of the pad's own size, and the exposed pad's paste cut into
windows (nine 0.83 mm squares on the 3.1 mm pad of the QFN-32, four 1.29 mm
squares on the RP2040's 3.2 mm pad: 65 % of the pad in both). A paste layer
made by copying the copper would be right for the pins and put half as much
paste again on the exposed pad. Soldering by hand needs no layer: an iron for
the gull-wing packages, paste from a syringe and hot air for a QFN.

**What the router does with them**, measured the way the SOIC and SOT-23
patterns were: the package alone above a pin header, every pad led to the
header pin that keeps the nets from crossing, at all four quarter turns, at
the default 0.25 mm track and 0.2 mm clearance. All 111 files, 444 boards, on
28 November 2026; the copper check passed on every one:

| Pitch | Files | Boards with every pad out | Pads out |
| --- | --- | --- | --- |
| 0.8 mm | 7 | 28 of 28 | 1,184 of 1,184 |
| 0.65 and 0.635 mm | 34 | 136 of 136 | 3,096 of 3,096 |
| 0.5 mm | 57 | 220 of 228 | 8,292 of 8,320 |
| 0.4 mm | 13 | 0 of 52 | 0 of 2,512 |

- The eight boards short at 0.5 mm are the two 100-pin packages: 97 and 96 of
  their 100 pads reach the header. A hundred nets round one header is more
  than two layers carry; what is left is reported.
- Before P23 the router reached a pad only through the grid nodes round its
  centre, and at 0.5 mm pitch got 8 of the 48 pads of an LQFP-48 out and 8 of
  32 of the QFN-32 (the corner pads), 10 of 14 of a TSSOP-14. What changed is
  under [The autorouter](#the-autorouter).
- **At 0.4 mm pitch a 0.25 mm track fits between no two pads**: the pads
  beside it are 0.3 mm from the middle of its own, which leaves 0.175 mm
  where the rule asks 0.2 mm. No router can do that, and this one leaves
  every such pad unrouted, draws nothing, and the checklist says why and what
  fits: "U1 pad 49 has 0.2 mm to the pads beside it: a 0.25 mm track cannot
  leave it and stay 0.2 mm clear of them. In Design rules give its net a
  width of 0.18 mm or less, and a minimum track that allows it". The Gerbers
  and IPC-2581 are refused with that sentence.
- With the minimum track set to a fabricator's 0.127 mm and a width rule for
  the nets, the RP2040's QFN-56 gets 56 of 56 pads to the header at 0.127 mm
  and 46 of 56 at 0.15 mm (0.4 mm is not a multiple of the 0.25 mm grid, so
  the tracks cannot all run straight out). The design rules are the user's:
  the Studio does not narrow a track by itself.

Body heights are each family's usual maximum (TQFP and TSSOP 1.2, LQFP 1.6,
SSOP 2.0, MSOP 1.1, QFN 0.9 mm); they are not in the footprint files and only
shape the 3D envelopes.

### Dev boards

A board pattern is the rows of holes the board's headers go into. Name the
exact board in the Footprint field.

| Footprint field | Matches | Pattern |
| --- | --- | --- |
| `Arduino_UNO_R3_Shield` (also `Arduino_UNO_R3`, `Uno R3`, `Uno shield`), or Part number `A000066` | Arduino Uno R3 and boards with its header layout | The four shield headers, 32 pins, **seen from above a shield sitting on the Uno**: USB end to the left, digital pins along the top, power and analog along the bottom, the two rows 48.26 mm apart. The digital header beside AREF is 4.064 mm (0.160 in) from the D0 to D7 header, off the 2.54 mm grid of the others. |
| `Arduino_Nano` | Arduino Nano (the classic ATmega328 board) | 2×15 pins, rows 15.24 mm apart, the Nano plugged in from above, component side up. Pad 1 is D1/TX at the top left, so the USB socket is at the bottom. |
| `ESP32-DevKitC-V4` (also `ESP32-DevKitC`, `DevKitC V4`) | **Espressif ESP32-DevKitC V4 only** | 2×19 pins, rows 25.4 mm apart, the board plugged in from above. Pad 1 is 3V3 at the top left, at the antenna end. |
| `ESP32-DEVKIT-V1-30` (also `DOIT ESP32 DEVKIT V1 30pin`) | **The DOIT ESP32 DEVKIT V1 with 30 pins only** | 2×15 pins, rows 25.4 mm apart, the board plugged in from above. Pad 1 is EN at the top left, at the antenna end; the USB socket is at the bottom. |

Pads are 1.6 mm (Arduino) or 1.7 mm (DevKitC, DOIT) round with a 1.0 mm drill,
pad 1 square.

**ESP32 boards.** Two have a pattern: Espressif's own ESP32-DevKitC V4 (38
pins) and the 30-pin DOIT ESP32 DEVKIT V1. Neither fits the other, and neither
fits NodeMCU-32S, the ESP32-S3 and -C3 DevKits or most unbranded boards, which
have other pin counts, row spacings or pin orders. **"ESP32 DEVKIT V1" is sold
with 30 pins and with 36**, so that name without the pin count picks nothing,
and neither does the part called "ESP32 Dev Board" in the Studio's library,
which is listed as an ESP32-DEVKIT-V1 with a 38-pin Footprint. Count the pins
and measure the rows of the board in hand, then set the Footprint field.

**Where the DOIT pattern comes from.** It is the one pattern here that is not
taken from the maker or from a curated library, because there is no such
source: DOIT publishes no footprint, and the board is in neither KiCad's
`Module` library nor Espressif's. It rests on **two footprints drawn
independently of each other**, `esp32_devkit_v1_doit` in
`github.com/tyme2tb/doit-esp32-devkit-v1` and `ESP32_30pin` in
`github.com/syauqibilfaqih/ESP32-DevKit-V1-DOIT` (from the KiCad forum), each
with a symbol. They number the pads differently and agree on every hole
(2×15 at 2.54 mm, rows 25.4 mm apart, exactly) and on the name at every hole.
Those names are the ones printed along the two edges of the board in the
photograph in the first repository (`pinoutDOIT32devkitv1.png`), which was
read by eye. Both footprints drill 0.76 to 0.8 mm, too small for a 0.64 mm
square header pin; the Studio keeps their positions and uses the pin-header
pad, as for the DevKitC. A third footprint under the same board name,
`github.com/davidkleymann/doit-esp32-devkit-kicad`, has 36 pads: it is the
other board.

**The Uno pattern is a shield's view.** KiCad's `Module:Arduino_UNO_R3` holds
the same holes seen from the Uno's underside (it is meant for a board the Uno
is plugged onto face down). The Studio's pattern is that file mirrored top to
bottom, which is why its id says `_Shield`; it agrees with Arduino's pinout
diagram and with SparkFun's shield footprint. The Uno's four mounting holes are
not drilled.

**Pin names.** A pin reaches a pad by the name the vendor prints for it:

| Board | Names |
| --- | --- |
| Uno R3 | `D0`–`D13` (`RX`, `TX` for D0, D1), `A0`–`A5` (also `D14`–`D19`), `5V`, `3V3`, `VIN`, `GND`, `AREF`, `IOREF`, `RESET`, `SDA`, `SCL`, `NC`. `SDA` and `SCL` are the two pins beside AREF; on the board they are the same nets as A4 and A5. |
| Nano | `D0`–`D13`, `A0`–`A7`, `5V`, `3V3`, `VIN`, `GND`, `AREF`, `RESET` |
| ESP32-DevKitC V4 | `GPIO0`–`GPIO39` as the board has them (also `IO4`), `3V3`, `5V`, `GND`, `EN`, `VP`, `VN`, `TX`, `RX`, `CMD`, `CLK` |
| DOIT ESP32 DEVKIT V1, 30 pins | As printed: `D2`, `D4`, `D5`, `D12`–`D15`, `D18`, `D19`, `D21`–`D23`, `D25`–`D27`, `D32`–`D35`, `VP`, `VN`, `TX0`, `RX0`, `TX2`, `RX2`, `EN`, `VIN`, `3V3`, `GND`. Also by GPIO number (`GPIO4`, `IO4`; `GPIO16` and `GPIO17` are RX2 and TX2, `GPIO1` and `GPIO3` TX0 and RX0, `GPIO36` and `GPIO39` VP and VN) |

- `GND` lands on the first ground pin of the board. The board joins its ground
  pins itself; the others stay unconnected pads unless a pin is named `GND2` or
  `GND3` (`RESET2` for the Nano's second reset pin).
- A name the board does not print keeps the whole part on the generic header,
  with the reason: `VCC` (which rail?), a bare number such as `13`, and on the
  DevKitC `SDA`/`SCL` (chosen in software there) and `D0`–`D3` (the board
  prints those on its flash pins, GPIO7 to GPIO10). On the DOIT board `SDA`
  and `SCL` are refused for the same reason, and so are `5V` (the pin is
  `VIN`), `D16` and `D17` (it prints `RX2` and `TX2`) and the flash pins,
  which it does not bring out. The "ESP32 sensor node"
  template uses `SDA` and `VCC`, so it stays generic until those pins are
  renamed.
- A board pattern has no body: nothing is drawn or exported for it in 3D, and
  the board between its header rows is free. Only a part placed on a header
  row is reported as overlapping. The Studio does not know how high a plugged-in
  Nano or DevKitC sits: check the height of anything placed under one.
- On the PCB tab, drag a board pattern by one of its pads.

### Breakout boards

A sensor or a display on a small board with one row of header pins. The same
chip is sold on boards with different pin orders, so a pattern is for **one
named board of one maker**, chosen by the Footprint field only. The pattern
is the row of holes; pad 1 is at the left with the board's printed side up.

| Footprint field | Board | Taken from | Pattern | Pin names |
| --- | --- | --- | --- | --- |
| `Adafruit_BMP280` | Adafruit BMP280 breakout (product 2651) and its STEMMA QT successor, which keeps the header | Adafruit's own board files, `github.com/adafruit/Adafruit-BMP280-Breakout-PCB` (`Adafruit BMP280.brd`, `Adafruit BMP280 STEMMA QT.brd`) | 1×7 at 2.54 mm along the bottom edge of the board: the board lies above the row | `VIN`, `3Vo`, `GND`, `SCK`, `SDO`, `SDI`, `CS`. `SCL` is `SCK`, `SDA` is `SDI`, `ADR` is `SDO`, as Adafruit's nets name them; `3V3` is `3Vo` |
| `Adafruit_SSD1306` (also `Adafruit_SSD1306_No_Mounting_Holes`) | Adafruit 1.3 inch 128×64 SSD1306 OLED (product 938) | KiCad `Display:Adafruit_SSD1306`; names from Adafruit's own board file, `github.com/adafruit/Adafruit-1.3inch-128x64-Mono-OLED-PCB` (`Adafruit_1.3_128x64_OLED_Original.brd`) | 1×8 at 2.54 mm along the top edge, seen from the display side: the board lies below the row | `Data`, `Clk`, `DC` (or `SA0`), `Rst`, `CS`, `3v3`, `Vin`, `GND`. `SDA` and `MOSI` are `Data`; `SCL`, `SCK` and `SCLK` are `Clk` |
| `ER_OLEDM0.91_1x-I2C` | EastRising ER-OLEDM0.91-1x-I2C, a 0.91 inch 128×32 SSD1306 module | KiCad `Display:ER_OLEDM0.91_1x-I2C` and the symbol of that name | 1×4 at 2.54 mm at one end of a 12 × 38 mm board, which lies below the row | `GND`, `VCC`, `SCL`, `SDA`, in that order |

Pads are the 1.7 mm, 1.0 mm drill pads of the pin-header pattern, pad 1
square. Adafruit's own pads are 1.778 mm with the same drill.

- **The board in hand has to be that board.** A BMP280 board from another
  maker often has six pins, or these in another order; an OLED with four pins is not
  Adafruit's. Compare the printing on the board with the table.
- A name the board does not print keeps the part on the generic header with
  the reason: `VCC` on Adafruit's BMP280 (it has `VIN` and `3Vo`), `CSB`
  (it prints `CS`), `VIN` on the EastRising module.
- The board that stands on the row is not modelled: nothing is drawn or
  exported for it in 3D, its mounting holes are not drilled, and a part
  placed under it is not reported. Leave room on the side the table names.
- **The unbranded 0.96 inch four-pin OLED has no pattern.** Those modules are
  sold with GND first and with VCC first, and no maker's drawing of one was
  found to take a pattern from. It keeps the generic header.
- The Studio's catalog parts "BMP280" and "0.96\" I2C OLED" name a chip, not
  a board, so they keep the generic header until the Footprint field names
  the board; see [The part catalog](#the-part-catalog).

### Sensors and the buzzer

| Footprint field | Matches | Library file | Pads | Drill |
| --- | --- | --- | --- | --- |
| `DHT11` (also `Aosong_DHT11_5.5x12.0_P2.54mm`), or Part number `DHT11` | Aosong DHT11, **the bare four-pin sensor** | `Sensor:Aosong_DHT11_5.5x12.0_P2.54mm`: 4 pins in a row at 2.54 mm under a 12 × 5.5 mm body | 1.5 round, pad 1 square | 0.8 |
| `DHT22` or `AM2302` (also `ASAIR_AM2302_P2.54mm_Vertical`), or Part number `DHT22`, `AM2302`, `DHT22/AM2302` | Aosong DHT22 (AM2302), the bare four-pin sensor, standing up | `Sensor:ASAIR_AM2302_P2.54mm_Vertical`: the same four pins; the 15.4 × 7.8 mm body reaches 2.5 mm to one side of the row and 5.3 mm to the other | 1.5 round, pad 1 square | 0.8 |
| `Buzzer_12x9.5RM7.6` | A 12 mm buzzer 9.5 mm tall **with its pins 7.6 mm apart** | `Buzzer_Beeper:Buzzer_12x9.5RM7.6` | 2.0 round, pad 1 square | 1.0 |

- DHT pins by name: `VCC` or `VDD` is pad 1, `DATA` (or `SDA`) pad 2, `NC` pad
  3, `GND` pad 4; `1` to `4` and `Pin1` to `Pin4` also work. That is the order
  of Aosong's data sheets. Pad 3 is drilled and carries no net unless the
  design wires `NC`. Any other pin name keeps the part on the generic header.
- A DHT11 or DHT22 **on a three-pin carrier board** is a different part with a
  different pin order. Do not give it these patterns.
- A part only *named* DHT11 or DHT22, with no Footprint and no part number,
  keeps the generic header, as a dev board does.
- Buzzer pins: `Positive` or `+` is pad 1, the square one; `Negative` or `-`
  is pad 2. KiCad's pattern prints "+" beside pad 1. Pins with other names
  keep the generic header: a polarised part is never placed by wiring order.
- For the DHT22 the part's centre is the centre of its body, 1.4 mm from the
  row of pins.

### The part catalog

What each part of the Studio's own catalog gets when it is dropped from the
Library. A dropped part keeps the catalog's Footprint text and part number.

| Catalog part | Footprint, part number | On the PCB |
| --- | --- | --- |
| Arduino Uno | `DIP-28`, `A000066` | Uno R3 shield headers, by the part number. Its pins must be the board's names (`D13`, `A0`, `5V`); wiring the symbol's `VCC` pin puts it back on the generic header |
| DHT11, DHT22 | `TO-92`, `DHT11`, `DHT22/AM2302` | the sensor's own pattern, by the part number |
| LED | `LED-5MM` | 5 mm LED |
| Resistor | `AXIAL-0.4` | axial, 10.16 mm (0.4 in) pitch |
| Capacitor | `RADIAL-5MM` | radial electrolytic with the leads **5.0 mm apart** (a 10 mm can). The catalog's text could also mean a 5 mm can, whose leads are closer: check the part |
| Push Button | `BTN-6MM` | 6 × 6 mm tactile switch |
| 5V Supply, 3.3V Supply | `RAIL` | 1×2 pin header for the supply |
| GND | `RAIL` | no part: a net label |
| ESP32 Dev Board | `DIP-38`, `ESP32-DEVKIT-V1` | **generic** 1×N header. Boards are sold as "ESP32 DEVKIT V1" with 30 pins and with 36, and the row itself says 38, so the part number picks nothing. If the board in hand is the 30-pin DOIT one, set Footprint to `ESP32-DEVKIT-V1-30` and name the pins as the board prints them; the catalog's `SCL` and `SDA` are not pins of that board (wire `D22` and `D21`). See [Dev boards](#dev-boards) |
| BMP280 | `LGA-8`, `BMP280` | **generic** 1×N header. The chip is a 2.0 × 2.5 mm LGA; the catalog's six pins are a breakout board's, and breakouts differ by maker. If the board is Adafruit's (seven pins), set Footprint to `Adafruit_BMP280` and rename `VCC` to `VIN` and `CSB` to `CS`. See [Breakout boards](#breakout-boards) |
| 0.96" I2C OLED | `OLED-28`, `SSD1306` | **generic** 1×4 header. These modules are sold with GND first and with VCC first, and the unbranded ones have no pattern. `Adafruit_SSD1306` and `ER_OLEDM0.91_1x-I2C` are two other boards |
| Buzzer | `BZ-12MM` | **generic** 1×2 header. 12 mm buzzers are made with pins 7.6 mm and 5.0 mm apart; measure the part and set Footprint to `Buzzer_12x9.5RM7.6` if it is the first |
| Potentiometer | `POT-6MM` | **generic** 1×3 header. The text names neither of the Studio's two patterns; clear the Footprint field for the 3296W trimmer or set it to `Panel` |

The reason each of these three carries now names the patterns there are. The
catalog's seed (`server/hardware-schema.sql`) is unchanged.

**On the BMP280 and OLED headers the pin order is the Studio's, not the
module's.** The header has the pins in the order of the Studio's symbol (OLED:
GND, VCC, SCL, SDA; BMP280: VCC, GND, SCL, SDA, then CSB and SDO if wired).
Check that order against the module in hand before soldering it in: a module
with VCC and GND the other way round will be powered backwards.

### Pad shapes

Pads are circles and rectangles, and a rectangle may have rounded corners;
the copper check, the Gerber apertures and the independent Gerber reader are
exact for all three.

- **The fine-pitch packages keep the library's rounded corners**: a radius of
  a quarter of the pad's width (0.05 to 0.1375 mm), none on the few files the
  library draws square and none on an exposed pad. This is not for looks. The
  last pad of one side of a QFN and the first of the next meet corner to
  corner: on the QFN-32 5 × 5 mm they are 0.229 mm apart as the library draws
  them and would be 0.177 mm apart with square corners, under the 0.2 mm
  clearance, so the board would fail its own check with nothing routed. 16
  of the 111 files are in that position.
- Such a pad is rounded everywhere: on the PCB tab, in the copper check (the
  gap is measured to the arc), in the router, in the Gerbers (two rectangles
  and four circles a pad, and the same for its mask opening with 0.05 mm more
  radius) and in IPC-2581 (`RectRound`).
- **The older patterns are unchanged.** For them a KiCad rounded rectangle
  (chip pads, SOIC, SOT-23, pad 1 of a DIP) is still the plain rectangle of
  the same width and height. Its sides, which are what face the next pad, do
  not move; only the corners are square, and none of those patterns has pads
  that meet at a corner.
- A KiCad oval (TO-220 leads 2 and 3) becomes the circle of its smaller
  extent, which lies inside the oval: 1.905 × 2.0 becomes 1.905 round.
- No pad is wider or taller than the library's.
- The ESP32-DevKitC is the one pattern that does not use its source's pads.
  Espressif's file has 2.0 × 1.2 mm ovals with a 0.8 mm drill; the Studio keeps
  Espressif's positions and uses the 1.7 mm, 1.0 mm drill pad of the 2.54 mm
  pin-header pattern, because header pins or a socket strip are what is
  soldered there.

### How the patterns were checked

```
node scripts/studio-p19-footprints-verify.mjs      # needs the network; --verbose lists every pad
```

The script downloads the library files, reads pad number, position, size,
shape and drill out of them with its own parser, and compares every pad of
every IC, board, sensor and buzzer pattern with the Studio's definition.
Nothing it downloads is stored in this repository, and `npm test` does not run
it. `--cache DIR` keeps the downloads (about 225 files, 9 MB) for the next
run. Result on 27 November 2026, before the fine-pitch packages: 847 of 847
checks. Result on 28 November 2026, with them: **5,747 of 5,747 checks
passed.**

| Source | What was compared | Result |
| --- | --- | --- |
| KiCad footprint library, 25 files | Every pad of the 17 DIP, 3 SOIC, 3 SOT-23, TO-220 and TO-92 patterns: number, position to 0.000001 mm, shape, size, drill. Body outline against the library's fabrication layer. Smallest gap between two pads | all agree; smallest gaps 0.35 mm (SOT-23-5/6), 0.635 mm (TO-220), 0.67 mm (SOIC) |
| KiCad `Module:Arduino_UNO_R3` | 32 pads, mirrored top to bottom, to 0.005 mm (the file rounds the offset header to 0.01 mm). Unmirrored, 18 pads are on the wrong side | agree |
| SparkFun `UNO_R3_SHIELD` (Eagle) | The 32 Uno pads matched by pin name to a footprint drawn for a shield, turned but never mirrored, to 0.000001 mm | agree, including the 4.064 mm offset |
| KiCad `Module:Arduino_Nano` | 30 pads | agree |
| Espressif `ESP32-DevKitC` footprint, KiCad `PinHeader_1x19` | 38 positions to 0.005 mm (Espressif's file has two pads 0.004 mm off the grid); pad and drill against the pin-header pattern | agree |
| Espressif's ESP32-DevKitC V4 dimension drawing (DXF) | Row spacing 25.40 mm and pitch 2.54 mm are dimensions on the drawing | agree |
| KiCad symbols `Arduino_UNO_R3`, `Arduino_Nano_v3.x`; Espressif's `ESP32-DevKitC` symbol; the J2 and J3 tables of Espressif's V4 user guide | Every pad's name: 32, 30, 38 and 38 pads | agree |
| KiCad `Sensor:Aosong_DHT11_5.5x12.0_P2.54mm`, `Sensor:ASAIR_AM2302_P2.54mm_Vertical` | 4 pads each, body outline, pad gap. The library draws the DHT11 as a column; the Studio's row is that file turned a quarter, not mirrored | agree; gap 1.04 mm |
| KiCad symbols `Sensor:DHT11`, `Sensor:AM2302` | Pin names of pads 1, 2 and 4 (and 3 for the DHT11). The AM2302 symbol ties pin 3 to GND where Aosong's sheet says not connected; the Studio leaves it unconnected | agree |
| KiCad `Buzzer_Beeper:Buzzer_12x9.5RM7.6`, symbol `Device:Buzzer` | 2 pads, body, pad gap; the "+" on the silkscreen is beside pad 1 and the symbol's pin 1 is "+" | agree |
| KiCad `Buzzer_TDK_PS1240P02BT_D12.2mm_H6.5mm` | Its pins are 5.0 mm apart, so a 12 mm diameter alone names no pattern | as stated |
| KiCad `LED_THT:LED_D5.0mm`, `Button_Switch_THT:SW_PUSH_6mm` | What the catalog's `LED-5MM` and `BTN-6MM` select: every pad's position, size and drill, and which switch pins share a terminal. The switch's pad 1 is square here and round in the library | agree |
| File lists of KiCad `Module.pretty` and `Espressif.pretty` | Neither has a footprint for the ESP32-DEVKIT-V1 | none |
| KiCad `Package_QFP`, `Package_DFN_QFN` and `Package_SO`, 111 files | Every pad of every fine-pitch pattern: number, position to 0.000001 mm, size, corner radius (the file's ratio times the pad's smaller side), surface-mount. The exposed pad: its number, size, and that the library draws it square. That the file is what the Studio draws, a plain ring of identical pads, judged from the file alone. Body outline against the fabrication layer. The smallest gap between two pads, corners rounded, against the same measure of the library's pads | all agree. Smallest gap 0.2 mm on 42 files, 0.214 to 0.235 mm on 23, 0.25 mm or more on 46 |
| The same three libraries, the 28 files left out | Each is downloaded and judged for the reason the Studio gives | 10 are plain rings with pads 0.15 mm apart; 18 are not plain rings |
| The file lists of the three libraries (102, 779 and 403 files) | Every file of the Studio's families and pin counts is one the Studio has, or one it leaves out by name, or a `_ThermalVias` variant, or a gull-wing package with an exposed pad; and every file the Studio names is still there | 138 files accounted for (17, 92 and 29); none missing |
| Short names, against those lists | Every family and pin count with one library file resolves to it; every one with more is refused with a reason | 31 family and pin-count names, and seven spelled-out cases |
| KiCad symbols of seven parts (ATmega328P-A and -M, ATmega32U4-M, STM32F103C8Tx, RP2040, FT232RL, CP2102N) | The Footprint each symbol names is one of the Studio's files; the RP2040's exposed pad is pin 57 (GND), the CP2102N's pin 25; a pin named `57` or `EP` lands on it | agree |
| Adafruit's board files for the BMP280 breakout and its STEMMA QT successor (Eagle) | 7 header pads: positions, order, drill; pad 1 at the left of the file's top view; each pad's name against the file's nets and, for the first board, the words on its silkscreen beside the header | agree on both boards. Adafruit's pads are 1.778 mm, the Studio's 1.7 mm, both drilled 1.0 mm |
| KiCad `Display:Adafruit_SSD1306` and `…_No_Mounting_Holes`; Adafruit's board file for the 1.3 inch OLED | 8 pads against the library file. Against Adafruit's file: positions and order; that the display and the header are on the file's top side and the header 3.07 mm from the top edge, so both drawings are the display side with the header on top; each pad's name against the nets and the silkscreen | agree |
| KiCad `Display:ER_OLEDM0.91_1x-I2C` and the symbol of that name | 4 pads; pins 1 to 4 are GND, VCC, SCL, SDA | agree |
| Two footprints of the 30-pin DOIT board with their symbols (`tyme2tb/doit-esp32-devkit-v1`, `syauqibilfaqih/ESP32-DevKit-V1-DOIT`), at fixed commits | Each of the 30 holes of each footprint is within 0.05 mm of a Studio pad, matched by place from the top left hole; the name each symbol gives that hole is one the Studio gives that pad; the two footprints agree with each other hole by hole and name by name; rows 25.4 mm apart; pads as KiCad `PinHeader_1x15` | agree: the holes coincide exactly. Their drills are 0.76 and 0.8 mm |
| `davidkleymann/doit-esp32-devkit-kicad`, "DOIT Esp32 DevKit v1" | It has 36 pads, so that name without a pin count names two boards | as stated; the Studio picks nothing for it |

Also done:

- Arduino's pinout diagrams for the Uno Rev3 and the Nano and Espressif's
  pin-layout diagram for the DevKitC V4 were read by eye to confirm which way
  up each pattern is. Only the Uno's handedness is checked by the script.
- Aosong's "DHT11 User Manual" and its DHT22 data sheet are PDFs and were
  read by eye: both give pin 1 VDD, 2 DATA, 3 not connected, 4 GND.
- The photograph of the 30-pin DOIT board with its pin names
  (`pinoutDOIT32devkitv1.png` in `tyme2tb/doit-esp32-devkit-v1`) was read by
  eye: seen from above with the USB socket at the bottom, the left edge reads
  EN, VP, VN, D34, D35, D32, D33, D25, D26, D27, D14, D12, D13, GND, VIN from
  the top and the right edge D23, D22, TX0, RX0, D21, D19, D18, D5, TX2, RX2,
  D4, D2, D15, GND, 3V3. That is the Studio's pattern. The script does not
  read the picture.
- Five boards that use the fine-pitch packages and the new boards
  (`megaQfp`, `megaQfn`, `stm32Lqfp`, `breakouts`, `rp2040Thin`) route
  completely and pass the clearance check in the unit tests, and `megaQfn`
  and the two `rp2040` boards in the browser. All six P23 boards are in the
  standing lists of the independent readers; see
  [How it was verified](#how-it-was-verified).
- The four test boards that use the IC and board patterns (`soicTimer`,
  `dipTimer`, `unoShield`, `carrier` in `studio/app/tests/fab-fixtures.mts`)
  route completely and pass the clearance check, in the unit tests and in the
  browser. Their exported files were also put through the independent readers
  of `scripts/studio-p18-fab-verify.mjs` once, by hand: 140 of 140 reader
  checks and 8 of 8 zip checks passed; smallest gap between nets 0.227 mm
  (rule 0.2 mm). Those four are not in that script's standing list.
- `catalogKit`, a board of catalog parts as the Library drops them (Uno,
  DHT22, DHT11, LED, resistor, button, capacitor, and a buzzer with its
  Footprint set to `Buzzer_12x9.5RM7.6`), routes all 15 connections and passes
  the clearance check in the unit tests. Its exported files were put through
  the same independent readers once, by hand: 35 of 35 reader checks and 2 of
  2 zip checks passed; 52 plated holes at the model's positions; smallest gap
  between nets 0.250 mm. It has not been run in the browser.
- A unit test reads the catalog's seed (`server/hardware-schema.sql`) and
  checks all 15 rows against the table in
  [The part catalog](#the-part-catalog), and another builds every template's
  board: the "Arduino shield skeleton" template has the Uno's shield headers
  (32 pads), and with an LED and a button added it routes and passes the check.
- 600 random boards mixing these patterns with chip parts (10,204
  connections): 93.5 % of connections routed, no fault in any routed track or
  via, no auto-placed board failing the check.

What the router does with them:

- SOIC at 1.27 mm pitch routes on the 0.25 mm grid. With each pad led to a
  header pin 8 to 16 mm away, SOIC-8, -14, -16 and the three-lead SOT-23 got
  every pad out at all four quarter turns (192 of 192 boards).
- SOT-23-5 and SOT-23-6 (0.35 mm between pads) route too: all 96 boards of
  the same test, at all four quarter turns. The clearance check passed on all
  288 boards.
- The fine-pitch packages: every pad out down to 0.5 mm pitch except on the
  two 100-pin packages, none at 0.4 mm at the default track. The table is
  under [Fine-pitch packages](#fine-pitch-packages).
- A whole bus between two large parts placed side by side can still be left
  partly unrouted on a crowded board: rip-up is bounded. What is left is
  reported and blocks the Gerbers; see [The autorouter](#the-autorouter).

Not verified:

- Body heights (DIP 3.8, SOIC 1.75, SOT-23 1.1, SOT-23-5/6 1.45, TO-220 19,
  TO-92 7, DHT11 15.5, DHT22 25.1 mm, and the fine-pitch families' 0.9 to
  2.0 mm) are typical heights, not taken from any file. They only shape the
  3D envelopes.
- No real IC, Uno, Nano, DevKitC, DOIT board, breakout, DHT sensor or buzzer
  has been put into a board made from these patterns. In particular no
  fine-pitch part has been soldered to one, with or without a stencil.
- The DOIT pattern rests on two hobbyists' footprints and a photograph, not
  on the maker's drawing. Boards sold as "ESP32 DEVKIT V1" come from many
  factories; that every 30-pin one has its rows 25.4 mm apart was not
  checked. Measure the board.
- Adafruit's two board revisions were compared with the pattern; a clone of
  either that prints the same names was not looked at. Whether Adafruit's
  0.96 inch OLED, which has the same eight names, has the same row was read
  in its board file (it has) but that board has no pattern of its own.
- The EastRising module's pin order is KiCad's symbol's; the maker's data
  sheet would not download (HTTP 403) and was not read.
- The escape test is one arrangement: a package alone, a header 18 mm away.
  A real board with parts round the package will route fewer pads than the
  table says, and what it does not route it reports.
- Which face of a DHT22 looks which way was not checked against a part: the
  body's offset from the pin row is the library's.
- Uno clones and the Uno R4 are assumed to keep the R3 header positions; only
  the R3 was checked. Boards older than the R3 have no SCL, SDA, IOREF and NC
  sockets, so pins fitted in those four holes have nowhere to go.

### Generic headers

A part still gets a **single row of pins at 2.54 mm**, one pin per pin of the
part (the pins the symbol declares, then the others the nets use, in natural
order), when:

- its Footprint field is empty or names something not in the tables above (a
  display or a breakout module other than the three boards named);
- it names a fine-pitch package by a name that fits more than one file of the
  library (`TQFP-32`, `QFN-32`), or a file the Studio leaves out;
- it is a dev board, a DHT sensor or a buzzer and neither the Footprint field
  nor the part number names one of the patterns above. The part's name alone
  ("Arduino Uno", "ESP32 Dev Board", "DHT22") picks nothing, because parts of
  one name differ by vendor;
- it names an IC package but has a pin with a name instead of a number;
- it names a board, a breakout, a DHT sensor or the buzzer but has a pin that
  part does not have.

**The order of the pins on a generic header is the Studio's, not the part's.**
It says nothing about the order on a module's own header. Where the part is
wired to the header with leads that does not matter; where a module is meant
to plug in or be soldered on, check every pin first.

Each such part carries the reason on the board model (`BoardPart.reason`), for
example “pin “VCC” is not on the headers of the Arduino Uno R3: use D0 to D13,
…”. The Export checklist names the part and does not show that reason yet.

**The real part will not drop into these holes.** Wire the part to the header,
or fit a socket and jumper leads. The checklist, the README in the zip and the
`Note` column of the pick & place file all name these parts.

## The autorouter

Copper is routed automatically each time the design changes
(`studio/app/src/canvas/pcbroute.ts`). What it routes is not stored. Tracks
drawn or locked by hand are stored, and it routes the rest around them; see
[Routing by hand](#routing-by-hand). The same search also lays a single
connection between two given points, which is how stored copper is brought
back to a pad that has moved.

- The board's copper layers (two, or four), a 0.25 mm grid, tracks in eight
  directions, vias 0.8 mm pad / 0.4 mm hole (larger if the fab's minimum
  drill is larger). Every layer is a signal layer, and a via goes through
  the whole board: it takes its place, and keeps its clearance, on every
  layer.
- **Four layers are used in two steps.** The board is first routed on its
  two outer layers alone, rip-up included: that is, track for track, the
  copper the same board gets on two layers. Only when connections are then
  still open are the inner layers opened; the open connections are tried
  again on all four, and rip-up runs once more with them. Two things follow.
  **A four-layer board is never left with more open connections than the
  same board on two layers.** And the inner layers carry tracks only where
  the outer two did not suffice, so a board that two layers finish has
  nothing on its inner layers but the lands of its holes, and a plane there
  is not cut up by tracks that had no need to be there.
- **The grid is lined up with fine-pitch pads.** It starts at the corner of
  the outline (of the box round it, when it is not a rectangle), moved by
  less than one step each way so that its lines run
  down the middle of the board's surface-mount pads narrower than 0.5 mm
  (where pads disagree, the offset most of them share). A board with no such
  pad keeps the corner itself and routes exactly as it did before P23.
- **A track may leave a fine-pitch pad along the pad's own axis.** Between the
  pads of a 0.5 mm pitch package no grid node is far enough from the
  neighbours to centre a track on, yet a track down the middle of the pad
  clears them by 0.225 mm. When none of the nodes round a surface-mount pad's
  centre can be used, the track runs along the pad's long axis to up to 1 mm
  beyond its end and joins the grid there. That run is measured against the
  copper beside it every 0.05 mm, to the same rule as every other track.
  The search that lays stored copper again to a pad that has moved (see
  [Copper follows its part](#copper-follows-its-part)) is on the same grid
  and leaves a fine-pitch pad the same way.
- A track leaves a surface-mount pad on the layer of the side its part is on:
  the top for a top part, the bottom for a bottom part. Reaching another
  layer takes a via, which never stands in a pad of either side. A
  through-hole pad can be left on any layer, an inner one included. A
  fine-pitch pad of a bottom part is left along its axis on the bottom layer.
- Track width is the net's width rule or its own width, otherwise 0.25 mm;
  clearance is the net's clearance rule, otherwise 0.2 mm. Neither goes under
  the minimums set in Design rules.
- Copper keeps 0.5 mm from the board edge and 0.3 mm from the mounting holes.
  No via is placed in or against a pad.
- **The edge is the true one.** On a rectangle, automatic or set, that is
  four limits, as it always was. On any other outline the distance of every
  grid node inside the true edge is measured once, to its lines and its
  arcs, and a node outside the outline is never used. A track may stand on
  a node that is its half width and the 0.5 mm inside, **plus a margin for
  the step to the next node**: where the edge turns into the board (the
  inside corner of an L, or the arc that rounds one) the middle of a step
  can be nearer the edge than both its ends, by at most what half a grid
  diagonal adds, so the node must be clear by that much more (0.024 mm for a
  0.25 mm track on the 0.25 mm grid). A via needs its radius and the 0.5 mm.
  The short run from a pad to its first node, and the run out along a
  fine-pitch pad's axis, are measured whole against the edge. The router
  uses `outline.ts` for these distances; the copper check does not.
- Each net's pads are joined shortest connection first. The same design always
  routes the same way: nothing in it is random or timed.
- Each net keeps its own clearance. A net with a wider clearance rule pushes
  other copper back from itself; it does not make its neighbours keep that
  distance from each other.
- **Rip-up and retry.** A connection that finds no way after the first pass is
  searched for again with other nets' tracks and vias passable at a price (pads,
  holes and the board edge stay solid). The nets in its way are taken up, the
  connection is routed, and those nets are routed again around it. The result
  is kept if fewer connections are left unrouted, and at most four times a
  board when the count is the same but a different connection is now the open
  one; otherwise every track goes back exactly where it was. A retry never
  leaves more unrouted than it found.
- A connection it still cannot make is **left unrouted and reported**: dashed
  on the PCB tab, counted in the status and the checklist, and it blocks the
  Gerbers.

Limits to know:

- Rip-up is bounded: 40 attempts a board, and no more search steps than the
  first pass used (at least 150,000, at most 1.5 million). On a crowded board
  it can stop with connections still open; moving parts apart is then the fix.
- Three kinds of connection are never routed, and say so: a pad that lies on or
  against another net's pad (the placement is already a short), a pad fenced in
  by other pads so that no track fits between them at the net's clearance, and
  a track wider than its pad beside a net whose clearance it would break. The
  track is never narrowed to fit. Every pad of a 0.4 mm pitch package is of
  the third kind at the default 0.25 mm track; the checklist then names the
  pad, the gap and a width that fits (0.18 mm), and the width is set in Design
  rules.
- The grid can be lined up with one offset each way. Two fine-pitch packages
  whose pads fall on different offsets cannot both be on it: the pads that
  are off it need a step sideways beside their neighbours, and at 0.5 mm
  pitch some of those do not route. Measured with two packages each led to a
  header of its own: both on the 0.5 mm grid a dragged part sits on, two
  LQFP-48 route 96 of 96 pads and two QFN-32 64 of 64; with the second
  0.05 to 0.2 mm off that grid, 91 to 96 of 96 and 54 to 56 of 64. A part
  placed automatically is not on that grid; drag it once to put it there.
- Nets thrown at random across two or three fine-pitch packages do not all
  fit on two layers. On 60 such boards (packages of 0.5 to 0.8 mm pitch up
  to 64 pins, placed automatically, 596 connections) 553 were routed
  (92.8 %) and 31 boards were complete; the copper check passed on all 60.
  What is left is reported and blocks the Gerbers.
- An exposed pad is reached only from a pin on its own net or through a via
  beside it; see [Fine-pitch packages](#fine-pitch-packages).
- No length or impedance matching, no differential pairs. Every net is routed
  the same way.
- The search has a budget (4 million steps per board, 400,000 per connection).
  Past it the remaining connections are reported as unrouted; rip-up does not
  retry those.
- A board over about 75,000 mm² is routed on a 0.5 mm grid, where small chip
  pads (0402 to 0805) can be out of reach. Those connections are reported as
  unrouted.
- **What four layers do not fix.** A pad lying on another net's pad, and a
  track too wide to leave its own pad, are open on any number of layers:
  at 0.4 mm pitch a 0.25 mm track still fits between no two pads, and all
  2,512 pads of the thirteen such packages stay unrouted on four layers as
  on two. A dense package is short of room for vias at its own pads before
  it is short of layers: see
  [What four layers buy](#what-four-layers-buy).
- A four-layer board costs more to route when the outer layers leave
  connections open, because the rest is then searched on four layers; the
  search arrays are sized for four layers from the start. See
  [What four layers buy](#what-four-layers-buy) for both.
- The router does not know a plane is coming: it puts a track on an inner
  layer whenever the outer two could not make the connection, and the pour
  then fills what is left of that layer. It never moves a track off a plane
  layer to keep the plane whole.
- The Layers panel's presets for 2, 4 and 6 layers (beside the schematic)
  are not read here: the board's copper layers are chosen on the PCB tab
  (Board), as two or four.

### Routing by hand

"Route by hand" on the PCB tab's toolbar is a mode: its button shows pressed, a
banner says what the next click does, and the pointer is a crosshair. Parts do
not move in it; dragging still pans.

- **Draw a connection:** pick a pad, add points on the board (they sit on a
  0.25 mm grid), pick another pad of the same net. Changing layer on the way
  (the Layer button, or V) drops a via where the track stands. A track starts
  and ends on pads only; a pad of another net is refused with the reason.
- **On a four-layer board the layer is picked among four.** The toolbar has
  a button for each layer, in order from the top, the one being drawn on
  pressed, each with the layer's line pattern beside its name. From the
  keyboard V goes to the next layer down and Shift+V to the next one up
  (past the bottom comes the top), and 1 to 4 pick a layer counted from the
  top. While a track is being drawn any of these drops a via, which goes
  through all four layers; picking yet another layer at the same place
  re-aims that one via, and going back to the layer the track came from
  takes it away. A track may start or end on a through-hole pad on any
  layer, and on a surface-mount pad only on that pad's own outer layer; a
  via cannot stand in a surface-mount pad. Every pick is announced
  ("Drawing on the inner 1 layer, drawn in long dashes.", "Via at 22.75,
  5.04 mm, through all four layers; now on the inner 1 layer."), and
  drawing on a layer that was hidden shows it again.
- **Lock a net:** pick one of its routed tracks and press Lock (or L). The
  copper the autorouter gave the net is stored as it stands and stays put from
  then on. Unlock deletes everything stored for the net.
- **Delete:** pick a hand-drawn or locked track and press Delete track (or
  Delete). A hand-drawn connection goes as a whole, with its vias; a locked
  track goes alone.
- **By keyboard:** the board takes focus. Arrow keys move a cursor (Shift for
  2.5 mm), N goes to the next pad, Enter does what a click would do there, V
  changes layer (on four layers also Shift+V and 1 to 4, as above), Backspace takes the last point back, T picks the next track,
  Delete removes it, L locks its net, Escape cancels the track, then the mode.
  The banner carries the same list, and each step is announced.

Hand-drawn and locked copper is stored in the design as `design.fab.tracks`
and `design.fab.vias` (board millimetres; the net by its id; a track's
`layer` is the layer's number, 0 top, 1 bottom, 2 and 3 the inner ones, see
[Copper layers](#copper-layers)), so undo, redo,
version history and reload treat it like a moved part. It is **fixed**: the
autorouter routes the remaining connections around it, does not route again
what it already joins, and rip-up never takes it up. It goes through the same
copper check as everything else. A drawn track that is too close to other
copper, off the board, too thin, or that reaches no pad of its net is listed on
the PCB tab with the place ringed, fails the "Clearance check" row and blocks
the Gerbers with that reason, exactly as a fault in routed copper would.

**While a track is being drawn it is measured.** The piece between the last
point and the cursor, and every piece already placed, is measured against the
pads, the hand-drawn and locked copper of other nets, the board edge and the
mounting holes, with the same distances the check uses, to the rounded corner
of a pad that has one. A piece that would
fail is drawn red, the banner says why ("from here the track is 0.1 mm from R1
pad 2; the rule is 0.2 mm"), and it is announced once when it turns bad. When
it turns bad because of something the user did that has a note of its own, the
announcement does not replace that note: N to a pad says the pad and the
reason together ("R1 pad 1, D13. From here the track touches R1 pad 2."), and
a refused pad keeps its refusal. The
point can still be placed: the note for it repeats the reason, and Backspace
takes it back. The autorouter's own tracks are not measured, because they are
routed again round whatever is drawn. A via too near another hole, a track
that ends on no pad and a track under the minimum width are still found only
when the connection is stored.

#### Copper follows its part

Stored copper is attached to the pads it ends on. Each stored track carries
`ends`: for its first and its last point, the pad that end is on, as the
part's id and the pad's number (`{ "part": "r1", "pad": "1" }`), or `null` for
an end on no pad. A track stored before this existed has no `ends`; it is read
as attached wherever an end sits on the centre of a pad of its net, on a layer
that pad has, and the attachment is written down the next time anything is
changed on the PCB tab.

Whenever the copper is derived, an attached end that is no longer on its pad
is brought back to it. That covers a part dragged or turned on the PCB tab, a
footprint changed in the Inspector, and parts with no stored place shifting
because one was added. It is done one connection at a time (the tracks and
vias drawn as one connection, or a single locked track):

- **Both ends on one part**, and the part moved or turned as a whole: the
  connection moves and turns with it, unchanged, vias included. The same holds
  for two parts shifted by the same amount.
- **Both ends on one part that was turned over** to the other side: the
  connection goes with it as its mirror image, each track on the layer
  opposite the one it was on (on four layers: as far from the bottom as it
  was from the top, so inner 1 becomes inner 2), vias in their mirrored places. That is exactly
  the copper as it was, seen from the other side, so it meets the part's pads
  as before. To know a part was turned over, each attachment stores the side
  the part was on (`"side": "bottom"`; none for the top).
- **Otherwise the connection is laid again** between its two ends by the
  router's own search, round every pad, the holes, the edge and the other
  stored copper, at the width it was drawn with. It is tried first on the
  layers the connection used, leaving each pad on the layer it left it on
  before; if that finds nothing, on any layer. The result keeps the
  connection's ids, stays fixed, and is still deleted as one connection. The
  points drawn by hand in between are not kept. A connection to a
  surface-mount pad whose part was turned over is laid again this way too,
  starting on the pad's new layer; when its other end is a surface-mount pad
  on the old side it now needs a via.
- **If there is no legal path**, the end is stretched straight to the pad. The
  check then reports what the stretched track crosses, and the Gerbers are
  refused as for any other fault.

Copper with no end on a moved part does not move, even when the part is
dropped on top of it; the check reports the clash.

Deriving the copper never writes to the design. When a part is moved or
turned on the PCB tab, the tab stores the move and the re-shaped copper in one
change, so **one undo puts back both the part and the copper as it was
drawn**. A stretched connection is the exception: it is not stored stretched.
It stays in the design as it was drawn, is tried again every time the board is
derived (so it finds its way as soon as there is one) and is the drawn track
again if the part goes back. Every other edit on the PCB tab (drawing,
deleting, locking, the pour switch) also stores the copper as the board then
shows it.

The status line says what happened: "hand-drawn or locked copper followed its
pads: 1 connection re-routed", "moved whole", or "stretched (no clear path:
see the check)". After a move on the PCB tab it stays until the next change;
for copper that followed a change made elsewhere it stays for as long as the
stored copper differs from what is shown.

Limits to know:

- Following is decided by a track's two ends only. A track that merely passes
  through a pad, or ends beside its centre, is not attached to it.
- A connection that is laid again is the router's shortest legal path, not the
  shape that was drawn. Undo is the way back to the drawn shape.
- While a part is being dragged its copper stays where it was; it is
  re-shaped when the part is dropped.
- A locked track that branched off another track ends there on no pad, so
  that end is attached to nothing. When the track it branched from is laid
  again elsewhere, the branch stays where it was: the autorouter makes the
  missing connection again, and if the moved part now sits on the branch the
  check reports it. On the `turned` test board with its ground or supply net
  locked, each part on the net moved three ways (54 moves): every connection
  was made every time and none was stretched, the autorouter re-made a
  connection after 7 of the moves, and the check failed after 2, both times
  on a branch left under the moved part.
- The search for one connection is bounded (200,000 steps). Past that it
  counts as no path, and the connection is stretched.
- Copper stored before attachments existed, in a design whose parts were
  already moved away from it, is not attached to anything: it stays where it
  is, as before.
- If a pad's net changes, or its part or pad number is gone, the end stays
  where it is and the check judges it. The attachment is kept and holds again
  if the pad comes back.
- A track cannot be dragged or re-shaped by hand: delete it and draw it again.
  It cannot end on another track or a via, only on a pad.
- Its width is the net's width rule at the moment it is drawn, and a via is
  the router's size. Neither can be chosen per track.
- If the net a track was drawn on is deleted, the track is kept, drawn dashed,
  reported as a fault, and removed with the "Delete stray tracks" button.
  The same holds for a track on an inner layer of a board that has gone back
  to two layers; see [Copper layers](#copper-layers).
- A via drawn by hand goes through the whole board, like the router's.

### The ground pour

The "Ground pour" switch on the PCB tab fills the free bottom layer with
copper joined to the ground net (`studio/app/src/canvas/pcbpour.ts`). It is
**off unless switched on**, per board, and stored in the design as
`design.fab.pour`; a board that had no pour yesterday has none today. This
part describes a two-layer board, where nothing has changed; what is
different on four layers (the layer, a supply plane, and what a plane
connects) is under
[Pours and planes on a four-layer board](#pours-and-planes-on-a-four-layer-board).

- The ground net is the one net named GND, ground, VSS, 0V or earth (a ground
  symbol names its net GND). With none, or more than one, nothing is poured and
  the status and the checklist say why.
- The pour is laid over the finished routing and only adds copper. No
  connection the router made depends on it, and **on a two-layer board** a
  ground connection the router could not make stays reported as unrouted
  even where the pour happens to join the two pads.
- It is made of rectangles on a 0.25 mm raster. Every rectangle keeps the
  larger of the two nets' clearances from all other copper on the layer,
  0.5 mm from the board edge and 0.3 mm from the mounting holes, so its outline
  is stepped and it stands up to one raster cell further back than the rule
  asks.
- **It is clipped to the true edge.** On an outline that is not a plain
  rectangle a raster cell is copper only when all four of its corners are
  0.52 mm inside the edge: 0.505 mm as on a rectangle, and what half a
  cell's side adds, because beside a corner that points into the board the
  middle of a cell's side can be nearer the edge than its corners. Along a
  round edge the pour is therefore stepped, like round a pad, and is never
  nearer the edge than the rule: on each shaped test board its nearest point
  is between 0.5 and 0.8 mm from the edge.
- **Through-hole ground pads get thermal reliefs**: the pour stops 0.5 mm
  short of the pad except for four spokes 0.5 mm wide (fewer where another net
  is in the way). These boards are soldered by hand, and a pad sitting solid in
  a plane will not come up to temperature under an iron. Ground vias and
  ground tracks are not soldered and are joined solid.
- **Surface-mount pads of bottom parts are on the pour's layer.** The pour
  keeps the clearance from one that is on another net, like from any copper.
  A ground one is joined **by thermal spokes, the same as a through-hole
  pad**, not solid: under an iron it heats like the other pads, and in an
  oven the two ends of a small chip part heat alike, which is the usual
  reason given for relieving surface-mount pads in a plane (a pad sunk solid
  in copper lags its neighbour and the part can stand up on one end). The
  README and the checklist then count the pads on spokes and say how many of
  them are surface-mount. Between the pins of a fine-pitch package no spoke
  fits: the pour stops short of such a ground pin, which is joined by its
  track alone and is not counted. Surface-mount pads of top parts are not on
  the pour's layer; it runs under them.
- No strip of pour is narrower than the minimum track width, or 0.25 mm if
  that is larger; areas that meet over less count as separate.
- An area that reaches no ground pad, via or track would float. It is left
  out, and the README says how many were.
- A pour on the top layer, a pour for another net on a two-layer board, and
  a keep-out the user draws are not offered.

#### Pours and planes on a four-layer board

```
design.fab.pour  = true                              the ground pour, on its default layer
                 | { "layers": [2, 1] }              the ground pour on these layers (numbers as under Copper layers)
design.fab.plane = { "net": "<design net id>" }      a plane on that net, on an inner layer (four layers only)
                 | { "net": "…", "layer": 3 }        on that inner layer
```

- **The default layer is the inner one under the top** (inner 1). `pour:
  true` therefore means the bottom on a two-layer board and inner 1 on a
  four-layer one; switching a poured board to four layers moves its pour
  there, and the panel says so.
- **Other layers, and more than one.** The Board panel has a button for each
  layer below the top (inner 1, inner 2, bottom); the pour is on the ones
  pressed, each made and measured by itself. The top takes no pour: a `0`
  in the list is ignored.
- **A plane on a supply net.** The panel's "Supply plane" list names the
  board's nets other than ground. The chosen net gets a pour of its own on
  an inner layer: the one stated, otherwise the inner layer the ground pour
  leaves free (inner 2 by default). One net, one layer. It is refused, with
  the reason in the status and the checklist, when the board has two
  layers, when the net is no longer on the board, when it is the ground
  net, or when the ground pour is on that layer or on both inner layers.
- **The same copper, made the same way**: rectangles on the 0.25 mm raster,
  clipped to the edge, no strip under the minimum width, areas that reach
  nothing of their net left out. On an inner layer that means: the land of
  every through-hole pad and via **of another net** is cleared by the
  larger of the two nets' clearances; a through-hole pad **of the plane's
  net** is joined by thermal spokes, and a via of it solid; tracks on that
  layer are cleared like any copper. Surface-mount pads are not on an inner
  layer, so a plane runs under them whatever their net.

**What a plane connects.** On a two-layer board, nothing: the rule above
stands and those boards are unchanged. On a four-layer board a poured net
(the ground pour's, a supply plane's) is connected by its plane where the
plane reaches, and by tracks elsewhere. The order of work
(`studio/app/src/canvas/fab.ts`):

1. Every other net is routed.
2. The pours are laid on that copper, and the copper check is asked which
   pads of each poured net are now one piece of copper.
3. The router joins the pieces that are left, with tracks, as it joins pads.
4. The pours are laid again over the finished copper (a new via has to be
   cleared on the other plane), and the check is asked again.

- **What is reported as connected is the check's answer in step 4, read off
  the finished copper, and nothing else.** A connection of a poured net is
  open exactly when its pads are in different pieces of copper. The router's
  own belief, and what the first pour joined, decide nothing: if a via laid
  in step 3 cut a spoke of the other plane, that pad is in a piece of its
  own in step 4 and its connection is reported open.
- **How a pad reaches its plane.** A through-hole pad through its own plated
  hole: its land on the plane's layer is joined by the thermal spokes, and
  it needs no track. Anything joined to such a pad, to a via of the net or
  to a track of the net on the plane's layer is joined with it. The README
  and the checklist say how many connections a plane makes with no track
  ("11 of the connections are made by a plane, through a pad's own hole or
  a via, with no track").
- **A surface-mount pad still gets a track**, to the nearest pad or other
  copper of its net. The router does not drop a via beside a surface-mount
  pad into the plane by itself, and a via cannot be drawn by hand without a
  track that ends on a pad.
- **Copper counts as joined to a pour only where it laps it by half the
  minimum track width**, and two rectangles of a pour only along an edge at
  least that width long, as on two layers. A pad whose spokes were all cut
  by another net's copper is not joined, and gets a track. A plane cut in
  two by a row of other nets' holes is two pieces, and the router joins
  them like any two pieces if it can.
- **A plane never costs a connection.** Routing the poured nets last means
  routing them round everything else, and between the pins of a fine-pitch
  package that can leave a ground pin with no way out. Where step 4 has a
  connection open, the board is also routed the plain way (every net in its
  turn, the pours laid over the result, the check asked in the same way),
  and the result with fewer open connections is kept. On the `fourFine`
  test board the first way leaves two ground pins of the QFN-32 open and
  the second none, so the second is what the board gets; its ground is then
  joined by tracks and the planes add copper only.
- **Why this is safe to rely on, and what that rests on.** The piece of
  copper each pad is in is computed by the copper check
  (`padPieces` in `pcbcheck.ts`), from the shapes alone, by the same code
  that reports an open net; the check then holds the routing's claim to it
  again. Two readings that share no code with the check agree with it on
  the test boards: the Python reader extracts the netlist from the Gerbers,
  through all four layers joined at the plated holes, and finds every net
  one piece and, with the inner layers left out, the poured nets in several
  (see [How it was verified](#how-it-was-verified)); and a unit test draws
  each layer as a bitmap at 0.025 mm, with no knowledge of nets beyond
  which shapes are whose, and finds the same pads joined, with the plane
  and without it. It rests on software only: no four-layer board has been
  made.
- Not offered: more than one supply plane, a plane on the top layer, a
  plane split between two nets, a plane that is not relieved at
  through-hole pads, and a plane on a two-layer board.

### The clearance check

After routing, a separate check (`studio/app/src/canvas/pcbcheck.ts`) measures
the finished copper from its shapes alone, with exact distances between
circles, rectangles (to the arc of the corner where a pad has rounded ones)
and round-ended strokes. It shares no code path with the
router's grid. It reports, by pad name and distance:

- copper of two nets closer than their clearance, on any layer the board
  has; a pad is measured on the layers it is on, so a surface-mount pad of a
  bottom part meets bottom copper only, two surface-mount parts back to back
  are not a short, and **on a four-layer board a through-hole pad and a via
  are measured as their full land on each of the four layers**, against the
  tracks and the pour of that layer. A fault is named by its layer ("… on
  the inner 1 layer"). A track on an inner layer may pass under a
  surface-mount pad: the pad is not on that layer,
- copper closer than 0.5 mm to the edge or 0.3 mm to a mounting hole. **The
  edge is the loop of lines and arcs the model carries, and each piece of
  copper is measured against each of them as what it is**: a circle to a
  line or an arc, a stroke to a line (segment to segment) or to an arc (where
  the stroke's line cuts the arc's circle, where it comes nearest the centre,
  and the four ends), a rectangle by its four sides, less its corner radius.
  Whether the copper is on the board at all is decided by going round the
  loop and adding up the angles it turns through, seen from the copper. This
  is the check's own code. It uses neither the router's grid nor the
  measuring functions the router, the pour and the placement share
  (`outline.ts`); the unit tests hold the two against each other and both
  against distances worked out by hand. Copper nearer than the rule is
  reported with its distance, copper the edge cuts as "crosses the board
  edge", copper beyond it as "lies outside the board edge",
- two drilled holes less than 0.25 mm apart, and a mounting hole with less
  than 0.25 mm of board between it and the edge, across the edge or off the
  board,
- a net whose pads are not actually joined by touching copper where the router
  says they are. Copper is joined through the layers only where a via or a
  drilled pad stands: a track on inner 1 and a track on the bottom that
  cross are not joined. On a four-layer board with a pour this is also what
  decides which connections a plane makes: see
  [Pours and planes on a four-layer board](#pours-and-planes-on-a-four-layer-board),
- a track or hole under the fab minimum,
- pour copper too close to another net, the edge or a hole (it is measured
  rectangle by rectangle like any other copper), and any area of pour that is
  not joined to a pad, via or track of its net. Two rectangles count as one
  area only where they overlap or share an edge at least the minimum track
  width long, and a pour counts as joined to other copper only where it laps
  it by half that width, so a hairline neck or a corner touching a pad is
  reported as floating copper.

- copper stored in the design (hand-drawn or locked): measured like the
  router's and named as hand-drawn where it is at fault; also a stored track
  or via that reaches no pad of its net, stored copper whose net the board
  no longer has, and a stored track on an inner layer of a board that now
  has two layers,
- a pour or a track on a layer the board does not have.

The check has no rule of its own for the width of the copper ring round a
plated hole. The router's via is 0.2 mm of copper round a 0.4 mm hole on
every layer, the library's through-hole pads have 0.3 mm and more, and the
independent reader measures the smallest ring on every layer of every test
board (0.2 mm); a via stored by hand with a thinner ring is not caught
here.

The check does not know how the pour was made: it is handed rectangles. It
does not measure the width of a strip of pour; the generator keeps that, and
the independent readers below measure it on the Gerbers of the test boards.

Its result is the "Clearance check" row of the checklist and the status line of
the PCB tab. It also catches placement mistakes the router has no part in, such
as two parts dragged onto each other.

## How it was verified

Run it again with:

```
node scripts/studio-p18-fab-verify.mjs          # files read back by independent tools (--only name,name for some boards)
node scripts/studio-p22-ipc2581-verify.mjs      # the IPC-2581 file, the same way
npm run studio:build && node scripts/studio-p18-fab-export-verify.js   # the browser
npm test                                         # unit tests, no Python needed
```

The first script needs Python packages (its header says how to install them)
and says so and stops after the zip check when they are missing. The second
is described under [IPC-2581, read back](#ipc-2581-read-back).

It builds the files for twenty-one test boards
(`studio/app/tests/fab-fixtures.mts`): `blink` (3 parts), `mixed` (14 parts,
one of every footprint family, 25 connections), `crossed` (two 12-pin headers
wired in reverse), `caged` (a resistor fenced in by header pins; 2 connections
cannot be routed), `overlapped` (pads 0.1 mm apart), the five IC, dev-board and
catalog boards (`soicTimer`, `dipTimer`, `unoShield`, `carrier`, `catalogKit`), `boxed` (four
parts packed 0.5 mm apart, which routes fully only with rip-up), and six of
those again with the ground pour on (`blink`, `mixed` and the four IC and
dev-board boards), `byHand` (`blink` with one net drawn by hand through a
via), and three boards whose parts were moved after copper was drawn to them:
`followed` (`byHand` with the resistor moved and turned, its connection laid
again), `carried` (a header moved and turned with a hand-drawn loop between
two of its own pins) and `stretched` (a resistor dragged into a cage of header
pins where no track can reach it). The Gerbers of `caged`, `overlapped` and
`stretched` are refused, as they should be.
Result on 28 November 2026: 36 of 36 zip checks and 687 of 687 reader checks
passed.

P23 added six boards to the list: `megaQfp` (an ATmega328P in TQFP-32 with a
74HC595 in TSSOP-16), `megaQfn` (the same chip in QFN-32 with its exposed pad
on ground, and an MSOP-8), `stm32Lqfp` (an STM32F103 in LQFP-48 with an
FT232RL in SSOP-28), `breakouts` (the 30-pin DOIT board with the three
breakout boards on its I2C pins), `rp2040` (an RP2040 in QFN-56 at the
default track: refused) and `rp2040Thin` (the same at 0.15 mm). Result on
28 November 2026 for all twenty-seven: **46 of 46 zip checks and 872 of 872
reader checks passed.** What the readers found on the new boards:

- A rounded pad comes back as its six flashes, each of the model's size and
  place: `megaQfn` has 262 flashes on the top layer for 51 pads and 11 vias.
  Where the tables below count pads, on these boards they count flashes.
- shapely, from the Gerbers alone, measures 0.2286 mm between the corner pads
  of the QFN-32 on `megaQfn`: the rounded gap, not the 0.1768 mm of square
  corners. The smallest gap between nets is 0.2286 mm on `megaQfp` as well,
  0.2000 mm on `stm32Lqfp` and `rp2040Thin` (neighbouring pads of the LQFP-48
  and the QFN-56, which the library draws 0.2 mm apart) and 0.2500 mm on
  `breakouts`.
- Every net of each board is one piece of copper and no piece carries two,
  the exposed pad's ground among them.

P25 added seven boards with parts on the bottom:
`smdBelow` (`soicTimer` with the SOIC-8, a capacitor and the LED below, each
at another turn, the capacitor exactly under a resistor on the top),
`thtBelow` (`dipTimer` with the DIP-8, an axial resistor, the TO-220 and the
SOT-23 below), `twoSidedPour` (`mixed` with six parts below, chip and
through-hole, a chip capacitor under the body of an axial resistor, and the
ground pour on), `byHandBelow` (`blink` with the resistor below and both its
nets drawn by hand, one through a via to the top), `qfnBelow` (`megaQfn` with
the QFN-32 below at a quarter turn, a chip capacitor below beside it, and the
ground pour on: 32 rounded fine-pitch pads and the 3.1 mm exposed ground pad
on the pour's layer), `flippedAfter` (`byHand` with the resistor turned over
after its copper was drawn: the connection is laid again from the bottom
layer) and `carriedOver` (the header of `carried`
turned over: its loop goes with it, mirrored, to the bottom layer). The parts
below include every kind whose pads tell left from right: a SOT-23, a SOIC-8,
a DIP-8 and a QFN-32 with their pin 1, a polarised LED. Result on
28 November 2026 for all thirty-four: **60 of 60 zip checks and 1,198 of
1,198 reader checks passed.** The rows of the table below that name the
two-sided boards are about these seven; the other rows keep the numbers of
the boards they were measured on.

P26 added six boards whose outline and holes were set (`P26_FIXTURES`), each
with parts on both sides and the ground pour on: `shapedRect` (`twoSidedPour`
on a set rectangle of 76.5 × 38 mm, tighter than the automatic one, with
three holes of 2.2, 3.2 and 4.3 mm where the list puts them), `shapedRound`
(`smdBelow` on 50 × 26 mm with 5 mm corners and no list of holes: four
corner holes pulled in past the arcs), `shapedCircle` (`smdBelow` on a 48 mm
circle with two holes), `shapedEll` (`twoSidedPour` on an L, a 77 × 38 mm
rectangle with 18 × 11.5 mm cut out of one corner, an empty list of holes,
and one net drawn by hand so that it passes 0.505 mm under the edge beside
the inside corner), `shapedEllRound` (the same L and the same track with
every corner rounded to 3 mm, so the inside corner is an arc that bulges into
the board, and two holes) and `overEdge` (a rectangle too narrow for the
parts: D2 lies across its right edge; refused). The script gained two checks
for every board (the last two rows of the table below) and takes `--only
name,name` to run some of them. Result on 28 November 2026 for all forty:
**70 of 70 zip checks and 1,528 of 1,528 reader checks passed** (270 of them
on the six new boards). What the readers established on the five shaped
boards that export, from the files alone:

| Board | Outline file | Area and box (model) | Copper inside the edge (rule 0.5 mm) | Holes | Board volume: STEP, and STL |
| --- | --- | --- | --- | --- | --- |
| `shapedRect` | 4 strokes, a closed rectangle | 2,907.000 mm² in 76.5 × 38 (2,907.000) | 0.750 mm | 3, least 0.850 mm of board round one | 4,609.0147 mm³; 4,609.135 |
| `shapedRound` | one loop, 4 strokes and 4 arcs | 1,278.540 mm² in 50 × 26 (1,278.540) | 0.528 mm | 4, 1.900 mm | 1,994.1919 mm³; 1,994.075 |
| `shapedCircle` | one loop, 2 arcs | 1,809.557 mm² in 48 × 48 (1,809.557) | 0.521 mm | 2, 5.200 mm | 2,876.3417 mm³; 2,874.877 |
| `shapedEll` | one loop, 6 strokes | 2,719.000 mm² in 77 × 38 (2,719.000) | 0.505 mm (the hand-drawn track) | none, and an empty drill file | 4,350.4000 mm³; 4,350.400 |
| `shapedEllRound` | one loop, 6 strokes and 6 arcs | 2,711.274 mm² in 77 × 38 (2,711.274) | 0.505 mm | 2, 10.400 mm | 4,319.0888 mm³; 4,319.014 |

- **One closed loop.** The strokes and arcs of `Edge_Cuts.gm1` are chained
  end to end; every object is used once and the chain returns to its start.
  gerbonara reads each arc with its own centre and direction, and cuts it
  into chords within 0.00001 mm for shapely.
- **Area and box** are that polygon's, held to the model's area within
  0.01 mm² and to the box within 0.001 mm.
- **Copper inside the edge** is the least distance from any pad, track, via
  or pour rectangle, on either layer, to that polygon's boundary, with every
  piece inside it. On the boards with an automatic outline the same
  measurement replaces the box it used to be taken from, and gives the same
  numbers.
- **Volume.** OpenCASCADE's volume of the STEP board is the Gerber polygon's
  area, less the holes of `NPTH.drl`, times 1.6 mm, to 2 parts in 100,000.
  trimesh's volume of the STL board is within 0.2 % of it (flat sides).
  OpenCASCADE finds every solid valid and counts the cylindrical faces: 8 on
  `shapedRound` (4 arcs, 4 holes), 4 on `shapedCircle`, 10 on
  `shapedEllRound`, which has both kinds of arc.
- Every net of each board is one piece of copper, none carries two, the pour
  is one area with no thin strip; smallest gap between nets 0.206 to
  0.224 mm.
- **pygerber** reads all seven layers of each. On an outline with arcs its
  extent runs half a pen (0.05 mm) past gerbonara's: it puts the whole pen
  round an arc where it puts half round a stroke. The check allows exactly
  that, on that layer only.
- **An empty non-plated drill file** (`shapedEll`) is read by gerbonara as a
  drill file with no hole. Whether a fabricator's upload minds one was not
  tried; KiCad writes the same.

P27 added six boards with four copper layers (`P27_FIXTURES`): `fourCrossed`
(two 16-pin headers wired in reverse on a set rectangle close round them,
which two layers leave two connections short on and four finish with tracks
on both inner layers), `fourPlanes` (`mixed` with the ground pour on inner 1
and a VCC plane on inner 2: the planes make 11 of its 25 connections),
`fourFine` (`qfnBelow`, parts on both sides and a QFN-32 below, with the
ground pour on inner 1 and on the bottom as well), `fourByHand` (`blink` with
one net drawn by hand from a surface-mount pad on the top, through a via, on
inner 1 to a header pin), `fourEll` (the rounded L of `shapedEllRound`, parts
on both sides and a hand-drawn track, with both planes) and `fourBack`
(`fourByHand` set back to two layers: refused). Result on 28 November 2026
for all forty-six boards: **80 of 80 zip checks and 1,840 of 1,840 reader
checks passed** (312 of them on the six new boards; the forty earlier boards
keep their 1,528). What the readers established on the five four-layer
boards that export, from the files alone:

| Board | Copper files, numbered | Track on inner 1, inner 2 | Planes | With the inner layers left out | Smallest gap between nets; copper inside the edge |
| --- | --- | --- | --- | --- | --- |
| `fourCrossed` | L1 Top, L2 Inr, L3 Inr, L4 Bot | 9.691 mm in 5 segments; 40.999 mm in 7 | none | 2 nets come apart | 0.241 mm; 0.625 mm |
| `fourPlanes` | the same | none | inner 1: GND, 280 rectangles, 3,064.69 mm², 7 through-hole pads on four spokes each; inner 2: VCC, 280 rectangles, 3,062.50 mm², 6 pads | 2 nets come apart (GND and VCC) | 0.205 mm; 0.540 mm |
| `fourFine` | the same | none | inner 1: GND, 108 rectangles, 1,357.69 mm², 1 pad; bottom: GND, 147 rectangles, 1,282.94 mm², 6 pads, 5 of them surface-mount | none: the outer layers join every net | 0.205 mm; 0.630 mm |
| `fourByHand` | the same | 11.177 mm in 2 segments; none | none | 1 net comes apart (the hand-drawn one) | 0.295 mm; 4.640 mm |
| `fourEll` | the same | none | inner 1: GND, 275 rectangles, 2,369.81 mm²; inner 2: VCC, 258 rectangles, 2,376.38 mm² | 2 nets come apart | 0.205 mm; 0.505 mm |

- **The netlist goes through four layers.** shapely rebuilds the copper of
  each of the four files with no knowledge of nets, joins shapes that touch
  on one layer, joins the layers wherever a plated hole of the drill file
  stands, and then asks which pads are one piece: on every board no piece
  carries two nets, none floats, and every net of the design is one piece.
  A pour counts as joined to other copper only where it laps it by half the
  minimum track width, as on the two-layer boards.
- **The same extraction without the two inner files** must come apart
  exactly where the model has copper on them, and does: two nets on
  `fourCrossed` (the ones routed on the inner layers), the hand-drawn net on
  `fourByHand`, and GND and VCC on `fourPlanes` and `fourEll`, **which have
  no track on an inner layer at all: there the planes alone make the
  connections**, 11 of them on each board as the model counts. On `fourFine`
  nothing comes apart, as the model says: its ground is joined by tracks.
  This is the independent reading that the Studio's "connected by a plane"
  is copper.
- **Inner layers hold no surface-mount pad**: every flash of an inner file
  is centred on a plated hole of the drill file. **No blind or buried via**:
  every plated hole has a pad or via on each of the four layers, with at
  least 0.2 mm of copper round it on each.
- The X2 layer numbers run L1 to L4 from the top with no gap and only the
  first and the last are outer layers; the drill files' function says
  `1,4`. pygerber parses all eight layers (nine on a board with parts
  below) and agrees with gerbonara on their extents.
- Planes: the regions are closed rectangles that do not overlap, with the
  model's count and area, no strip narrower than the minimum, and in the
  ring round each through-hole pad of the plane's net only spokes (four a
  pad, at most 33 % of the ring).
- Pick & place, STL and STEP of these boards are checked as for any board;
  they are the bytes of the same board on two layers.

| Tool | What it checked | Result |
| --- | --- | --- |
| `unzip -t`, `unzip -Z1` | The zip opens, every CRC holds; nine entries, or ten with the bottom silkscreen when a part is on the bottom and only then | 18 packages, no errors; the seven two-sided packages have ten entries each |
| gerbonara 1.6.3 | All 108 Gerber and 36 Excellon files parse; units and X2 file function of each; every flash has the model's shape, size and position; stroke counts and total track length; mask openings; silkscreen inside the outline; outline is the closed rectangle; holes at the model's positions and sizes, plated or not | `mixed`: 47 top and 37 bottom flashes, 96 and 43 strokes, 290.911 and 239.641 mm of track, 37 plated and 4 non-plated holes, all as the model. With the pour on, the bottom layer also holds the model's regions and nothing else: 426 for `mixed` |
| shapely 2.2.0 on gerbonara's parse | Rebuilt the copper with no knowledge of nets, joined layers at the plated holes, and extracted the netlist: no piece of copper carries two nets, none floats, every net is one piece. Then measured the smallest gap between nets and the distance to the edge | `blink` 4 nets, gap 0.295 mm; `mixed` 13 nets, gap 0.255 mm; `crossed` 12 nets, gap 0.241 mm; `soicTimer` 0.244 mm; `dipTimer` 0.227 mm; `unoShield` 0.312 mm; `carrier` 0.265 mm; `catalogKit` 37 nets and unused pads, 0.250 mm (rule 0.2 mm); `boxed` 0.434 mm between the pair that must keep 0.4 mm; `byHand` 4 nets, the hand-drawn one a single piece through its via, gap 0.295 mm; `followed` 4 nets, the connection that was laid again a single piece through its via, gap 0.295 mm; `carried` 3 nets, gap 0.266 mm. Smallest annular ring 0.2 mm. Copper at least 4.6 mm inside the edge on the boards without a pour |
| shapely, on the poured boards | The pour's regions are closed rectangles that do not overlap and have the model's area. Joined into areas, the pour is counted as connected to other copper only where it laps it by half the minimum track width, and the netlist is extracted again: no short, no open, no floating area. Opening the pour by a square just under the minimum track width removes nothing, so it has no thinner strip. In the ring 0.25 mm outside each through-hole ground pad the pour is only spokes | `blink` 80 regions, 495.06 mm², gap to other nets 0.209 mm; `mixed` 426, 2,876.88 mm², 0.206 mm; `soicTimer` 151, 0.229 mm; `dipTimer` 332, 0.206 mm; `unoShield` 471, 0.205 mm; `carrier` 637, 0.206 mm (rule 0.2 mm). 19 ground pads, 2 to 4 spokes each, the pour filling at most 33 % of the ring. Pour at least 0.54 mm inside the edge |
| pygerber 2.4.3 | A second Gerber parser accepts all six layers of each package (seven of a two-sided one) and reports the same extents. Its tokenizer reads the pour's regions: `.AperFunction` Conductor and `.N` with the net's name are set before the first region and deleted after the last, before any track or pad | agreed; attributes as stated on all six poured boards, and on `twoSidedPour` and `qfnBelow` |
| gerbonara and shapely, on the seven boards with parts below | Each surface-mount pad is flashed on the copper and the mask of its own side and on no other; the bottom silkscreen parses with file function `Legend,Bot` and holds the strokes and pin-1 dots of the bottom parts and no others; no file is there when no part is below. The lettering: each character of each bottom designator is cut out of the bottom file and compared, as a shape, with the same character as the **top** file letters it. Read with left and right swapped, as someone holding the board bottom up reads it, it must be the top's character stroke for stroke; read as the file stands it must not be | `smdBelow`: 12 bottom and 8 top surface-mount pads, each on its side only; 3 designators, the characters `1`, `2`, `C` compared and all of them the top's when read from below, all backwards as the file stands. `thtBelow`: `1`, `2`, `3`, `R`, `U` (`U` is its own mirror image and says nothing). Gap between nets 0.246 mm (`smdBelow`), 0.227 (`thtBelow`), 0.206 (`twoSidedPour`), 0.255 (`byHandBelow`), 0.205 (`qfnBelow`), 0.246 (`flippedAfter`), 0.306 (`carriedOver`). `qfnBelow`: 35 bottom and 14 top surface-mount pads, each on its side only, a rounded one as its six flashes |
| shapely, on `twoSidedPour` and `qfnBelow` | The pour as on the other poured boards, and in the ring round each ground pad on the bottom layer, surface-mount ones included, only spokes | `twoSidedPour`: 496 regions, 2,889.69 mm², one area; 9 ground pads, 2 of them surface-mount, 3 to 4 spokes each, at most 33 % of the ring. `qfnBelow`: 147 regions, 1,282.94 mm², three areas; 6 ground pads on the layer, 5 of them surface-mount, 0 to 4 spokes each and at most 29 % of the ring: the exposed pad and the capacitor's pad are on spokes, the QFN's three ground pins have none, because the pour does not reach in between the pins |
| Python `csv` | The pick & place file parses; each part at the model's centre, inside the board, with the model's side and rotation | 3 to 14 parts a board; 1 to 6 marked bottom on the seven two-sided boards |
| trimesh 5.2.2 | The STL is watertight and consistently wound; one closed, outward-facing body per solid; each body has its analytic (faceted) volume | worst relative error 2.1 × 10⁻⁶ (STL stores 32-bit floats); `mixed`: 15 bodies, 1,452 triangles, 6,630.391 mm³ |
| numpy-stl 4.1.4 | A second STL reader: triangle count, closed, same volume | agreed |
| trimesh and OpenCASCADE, on the seven boards with parts below | Each body's extent in z: the bodies of bottom parts lie wholly below the board (nothing above z = 0), the others wholly above it, and the lowest point of the file is the tallest bottom part's height | `thtBelow`: 4 bodies below, down to z = −19 mm (the TO-220), 5 above; `twoSidedPour`: 6 below, 8 above |
| OpenCASCADE 8.0 (cadquery-ocp) | The STEP file loads; one valid closed solid per body; each solid's volume against the exact formula | worst relative error 1.2 × 10⁻¹⁴; `mixed` board 5,446.4302 mm³ |
| gerbonara and shapely, on the outline of every board | The outline file is one closed loop (four strokes for a rectangle; strokes and arcs otherwise, as many of each as the model has); on a set outline its area and box are the model's; every mounting hole is inside it with 0.25 mm of board round it; copper is measured to it | all 35 exported boards; the five shaped ones in the table above |
| trimesh and OpenCASCADE against the Gerbers, on every exported board | The board's volume in the STL and in the STEP file against the area inside the Gerber outline, less the holes of the non-plated drill file, times the thickness: three files that must describe one board | STEP within 2 × 10⁻⁵ on all 35 (`blink` 969.3230 mm³ both ways); STL within 0.2 % |

The faceted STL board is 0.003 % larger than the exact one (5,446.577 against
5,446.430 mm³ for `mixed`) because a 48-sided hole is slightly smaller than a
round one.

The unit tests add: the router against the check on those boards and on 40
seeded random ones, and on the same 40 with 35 % of their parts turned
over; the check against deliberately broken copper (a deleted
track, a track pulled off its pad, a track laid across another net, copper
nudged 0.05 mm inside the rule, off the board, onto a mounting hole); rip-up
on boards one pass cannot finish, on a board where a retry is taken back (the
copper must be exactly what one pass gave), and its bounds; the pour's
clearances, thermal reliefs and removed islands measured shape by shape, and
the check against hand-made pour copper that is too close, off the board, on a
mounting hole, floating, or joined only by a neck or a corner; 20 random
boards with a ground net and the pour on; hand-drawn copper kept by the router
and routed around, a drawn track that breaks a rule reported by name and
refusing the Gerbers, drawn copper that reaches no pad or whose net is gone,
every net of four boards locked and found to be the same board, rip-up leaving
locked copper alone; every builder's bytes. For copper that follows its part
(`pcbfollow.test.mts`): which ends are read as attached and which are not; a
part moved, turned through each quarter turn, given another footprint, and a
row of auto-placed parts shifted, each with the copper ending on the pad's new
centre and the check passing; a connection with both ends on one part carried
through every quarter turn, with and without a via, point for point; copper
not attached to the moved part left where it was and the clash reported; a
connection with no legal path stretched, reported, kept in the design as
drawn, re-routed as soon as there is a way and whole again when the part goes
back; a connection that needs more pieces than it had; copper whose net is
gone; a locked net, with every part on it moved three ways and each track
that was laid again measured on its own; old copper with no attachments; that
the same design gives
the same copper as an object and as a JSON copy; that the stored result
derives exactly what was shown; and the wording of a piece being drawn against
what the check says once it is stored. For the two steps together
(`pcb-p23.test.mts`): a locked track on a pad of a TSSOP-20 at 0.5 mm pitch,
the package then moved half a grid step off the grid at three places and two
turns, is laid again each time along the pad's axis, by the same points the
autorouter uses on that board, where a track to any of the four nodes round
the pad's centre would pass a neighbouring pad at under 0.15 mm; and a piece
drawn 0.205 mm from the rounded corner of a QFN-32 pad is clear, where a
square corner would be 0.179 mm from it.

For outlines and holes (`outline.test.mts`, `outlineedit.test.mts`,
`pcboutline.test.mts`, `faboutline.test.mts`): each kind of outline read
back as stored, and each way an outline can fail to be a board refused with
its own reason (too small, too large, a radius that does not fit, a bow tie,
a corner touching a side, a fold, a short side, a slot too narrow for its
rounding); the loop of each shape closed, clockwise, with its exact area and
box; inside, outside and the distance to the edge against a brute-force
reading of the loop cut into thousands of points, at 1,500 random points a
shape, and at the places a ray test trips over (corners, the level of a
corner, the middle of a circle); a segment and a rectangle measured whole;
the flat sides within 0.01 mm. The model: no outline is the automatic
rectangle; a set rectangle of the automatic size with the places stored is
the same board track for track; default holes and the pull-in; a refused
outline falls back and says why; a part across and a part outside named, to
0.01 mm either side of touching; parts with no place put on a rectangle, a
rounded rectangle, a circle and an L clear of edge, holes and each other,
and beside the board when there is no room. **The check against the true
edge**: a circle, a stroke and a rectangle of copper against lines, a convex
arc and an arc that bulges into the board, each to a distance worked out by
hand; 2,000 random pieces of copper a shape on which the check's code and
`outline.ts` agree to 10⁻⁹ mm; on each shape a track laid exactly at the
rule (clear), 0.05 mm nearer (reported with 0.45 mm), on the edge and beyond
it, with the piece being drawn told the same words; a mounting hole at
0.25 mm (clear), 0.2 mm, across the edge and off the board. The router and
the pour: every track, via and pour rectangle of the five boards at least
0.5 mm inside the true edge as `outline.ts` measures it, the pour's nearest
point within 0.3 mm of the rule, the hand-drawn track kept as drawn and
failing by name when drawn 0.01 mm nearer; a rectangle given as a polygon
routed as completely as the same rectangle. The files, each read by a small
reader written in the test: the Gerber outline's strokes and arcs with
centres, directions and area; the drill files and the README; the IPC-2581
profile against the Gerber's edge by edge and against the schema; the STL
slab closed (every edge used once each way), at its faceted volume, within
0.01 mm of the arcs; a hand-made quarter disc with a hole and a square with
a bite out of it; the STEP shell edge by edge with its cylinder and circle
counts and Euler's number; the checklist rows. And that **each of the 36
boards that store no outline exports, by SHA-256, what it exported before**:
the 29 all-top boards as pinned before P25, the seven two-sided ones as the
code before this step produced them (`fab-digests-two-sided.json`).

For four layers (`pcblayers.test.mts`): what each layer number means on two
layers and on four, row by row of the table under
[Copper layers](#copper-layers), and that only 4 is four; the stack-up's
seven sheets against the published figures, their sum, and the core; that
four layers change nothing of the board but its layers. The router: on 23
boards that two layers finish the four-layer copper is the two-layer copper
track for track with nothing on the inner layers; `fourCrossed` finished
with the inner layers where two layers leave two open, every inner track
ending in a via or a drilled pad, the same result twice; a surface-mount pad
met on its own layer only; a 100-pin package getting 99 pads out; a 0.4 mm
package none; 40 random boards and two large packed ones on both counts,
never more open on four. The check: an inner track taken away (the net is
reported in two pieces) and moved to the other inner layer (still joined,
through its vias); a track across another net's through-hole pad on an inner
layer and 0.1 mm from a via there, each reported by that layer's name; a
track under a surface-mount pad on each layer, a fault on the pad's own
layer only; a pour and a track on a layer the board lacks. Pours and planes:
how the settings are read, which layers and nets are poured for each
combination and the reason for each refusal; every rectangle of a plane
against every pad, via and track of other nets on its layer (never under the
clearance), every through-hole pad of its net on spokes, the plane under
surface-mount pads. **Connections made by a plane**: on `fourPlanes` and
`fourEll` each poured net is one piece of copper by the check and by a
bitmap of the four layers drawn at 0.025 mm in the test (a pixel is copper
only when it lies inside a shape of the net by half its diagonal, pixels
join their four neighbours, layers join at vias and drilled pads), the two
agree pad for pad, and with the plane taken away both find the net in the
same pieces and the check reports it open; the count of plane-made
connections; that a board with a plane has fewer tracks and never more open
connections than without, on twelve random boards with a ground net, where
the open ground connections are exactly the pieces of copper beyond the
first; that `fourFine` keeps the routing that leaves nothing open; that a
two-layer pour makes no connection and changes no track. Stored copper: a
track on layer 2 or 3 is kept and layer 4 is not; a connection drawn through
a via onto an inner layer; the board back on two layers (the track unchanged
in the design, in no file, reported, the copper files refused and the 3D
ones not; four layers again or the track deleted and the board passes); a
connection on inner 1 laid again on inner 1 when its part moves, and carried
mirrored to inner 2 when its part is turned over. The files, each read by a
small reader written in the test: the package's eleven names in order, each
copper file's X2 function, flashes and strokes, the drill files' span, no
surface-mount pad and the plane's regions on the inner files; the README's
layer list and stack-up word for word; the IPC-2581 layers, stack-up,
padstack lands and layer features, and each exported board against the
schema; pick & place, STL and STEP equal to the two-layer board's; the
checklist rows and the dialog's notes. And that **each of the 42 two-layer
boards exports, by SHA-256, what it exported before**: the 36 as pinned
earlier, the six with a set outline as the code before this step produced
them (`fab-digests-outlines.json`); the six four-layer boards are pinned as
this step exports them (`fab-digests-four-layers.json`).

The independent readers were also turned on bad files once by hand, to see
that they notice: a pour region laid across another net's pad (reported as a
short), one 0.1 mm from it (reported as a 0.1 mm gap against the 0.2 mm rule)
and a lone region (reported as floating copper). That run is not part of the
script.

For parts on the bottom (`pcbsides.test.mts`): every pad of a SOT-23, a
SOIC-8, a DIP-8 and a TO-220 on the bottom at each quarter turn against the
definition, and that its three first pads run the other way round than on the
top; that only `"bottom"` is the bottom and that a side with no stored place
leaves the automatic placement as it was; `padLayers()` for each kind of pad;
the overlap rule case by case, to 0.01 mm either side of the margin, and a
dev-board pattern's mirrored rows; the bottom designator's strokes against the
top's mirrored; that every track on the seven boards meets a pad on a layer the
pad has, that no via stands in a pad of either side, and that two parts back
to back on four nets are routed and pass, and fail when put on one side; the
check against a track laid over a bottom pad on the bottom layer (reported,
"on the bottom layer") and on the top (not), and against a track moved to
the wrong layer (the net is reported open); the pour's distance to each
bottom pad of another net, its spokes on the two surface-mount ground pads
cell by cell, and what the README and the checklist say; stored copper on a
part turned over (laid again from the new layer; carried mirrored, with its
vias, on the opposite layer; put back exactly when the part is turned back);
each exporter's bytes read back by small readers written in the test (Gerber
flashes per layer, the bottom silkscreen, the README, pick & place rotation
read the way KiCad places a flipped footprint, IPC-2581 components with a
reader that turns first and mirrors second, the padstacks, the schema); the
solids; and that the Gerber zip, the pick & place file, the STL, the STEP
file, the IPC-2581 file and the checklist of each of the 29 boards that have
no bottom part are, by SHA-256, what the code before this step produced.
On `qfnBelow`: each of the QFN-32's 33 pads against the same pad of the part
on the top, mirrored, with its rounded corners, on the bottom layer only;
every track that ends on one of its fine-pitch pads on the bottom layer and
along the pad's long axis; six flashes a rounded pad on the bottom copper and
mask and none on the top ones; the mirrored component, its `RectRound` pads
and its bottom padstacks in the IPC-2581 file; the pour's distance to every
pad of another net, a spoke reaching the exposed pad, none reaching the three
fine-pitch ground pins, and the count of 3 pads on spokes, 2 of them
surface-mount, in the model and in the README.

The browser harness (357 checks; 52 of them are P27's, on four layers,
described in the last paragraph; 68 are P26's, on the Board control,
described in the next paragraph; 54 are P25's, on parts turned over,
described at the end of this paragraph; 22 are P23's, on `megaQfn` and the
two `rp2040` boards: rounded pads on the PCB tab, the exposed pad on ground,
six flashes a rounded pad in the downloaded Gerber, `RectRound` in the
downloaded IPC-2581, and the refusal of the RP2040 at the default track with
the width that fits) confirms that the PCB tab draws the model's
copper, that panning and zooming do not route again, that the downloads are the
exporters' bytes (the IPC-2581 file among them, on a plain board, a poured one
and a hand-routed one), that an unrouted or failing board is refused with the
reason, for the Gerbers and for IPC-2581 alike,
that a board that needs rip-up is routed the same way in the worker, and that
the ground pour switch works by mouse and keyboard, is saved in the design,
can be undone, and puts on screen and in the downloaded Gerber the rectangles
the model poured. For routing by hand it draws a connection with the mouse
(pad, point, layer change with its via, pad), finds it in the saved design,
in the re-routed board, after a reload and in the downloaded Gerber; then,
with the keyboard alone, picks and deletes a track, undoes and redoes that,
locks a net, and draws a track across another net's pad, which the PCB tab
lists and rings and the Export dialog refuses until it is deleted. For copper
that follows its part it drags a resistor that has a hand-drawn connection,
then turns it: each time the one saved design holds the new place and the
re-shaped copper, equal to what the model derives; the board draws it, passes
the check and says so; one undo restores part and copper, and redo brings both
back. It drags and turns a header with a loop between two of its own pins and
finds the loop moved and turned with it point for point. It drags a resistor
into a cage and finds the connection stretched, the check failing by name and
the stored copper unchanged. And while drawing, with the mouse and with the
arrow keys, it finds a piece that would fail the check marked, named in the
banner and announced before the point is placed. For parts on the bottom it
picks a resistor with the mouse and turns it over with the Flip button, then
picks the LED with N and turns it over and back with F: each flip is one saved
design holding the side and the copper re-shaped to follow, equal to what the
model derives; the pick, its side and what the flip did are read from the
live region; the part is drawn mirrored, with the dashed outline, the hollow
dashed pads and the backwards designator, where a top part's outline is
solid; the Gerber zip, the pick & place file, the STL, the STEP file and the
IPC-2581 file downloaded for the two-sided board are the exporters' bytes,
with ten files in the zip; one undo takes a flip and its copper back, redo
brings both again; F does nothing with no part picked (and says so) or while
routing by hand. It turns a header over and finds the loop between its own
pins mirrored point for point on the bottom layer. On the 3D tab it finds the
bottom body drawn under the board, switches "View from below" on from the
keyboard, and finds the bottom pads and that body in sight.

For the outline and the holes (part 10) it opens a board whose parts have no
stored place, enters Board mode and chooses Rectangle: one saved design holds
the rectangle the board had and the place of every part, and no part, hole
or track has moved. It types a width, a height and a corner radius and finds
each stored, drawn (four arcs in the outline's path) and announced, the
corner holes pulled in past the arcs, and a radius that does not fit refused
with the reason and the field put back. It drags a corner with the mouse
(the draft is drawn dashed with its size while nothing is saved, the drop is
one save on the 0.5 mm grid, one undo takes it back and redo brings it
again), then with the keyboard alone lets go, walks to the right edge with
N, moves it with the arrow keys and is told that an edge moves along its own
axis only. It adds a hole with H, moves it, types its diameter, is refused a
40 mm one, deletes it, and drags another hole with the mouse. It downloads
the rounded board's Gerbers (the exporter's bytes; `G75` and four `G02` arcs
in the outline; the README's size line with the shape; the dragged hole in
the drill file), IPC-2581 (four curve steps), STL and STEP (cylindrical
faces). It chooses Circle, types and drags the diameter, moves the whole
outline with its holes, finds the round board on the 3D tab as a 124-sided
prism, then types a diameter too small for the parts: no part moves, the PCB
tab and the checklist name the part outside, the copper files and the 3D
files are refused, and one undo brings the larger circle back. It chooses
Polygon, adds a corner by a press on a side and by A, drags it into a notch,
removes one with Delete, drags a corner across the far side (the draft turns
red, the banner says the outline would cross itself, and the drop is refused
with the reason and nothing saved) and rounds the corners, finding the arc
in the notch turned the other way. Automatic asks first, "Keep them" keeps
everything, and confirming from the keyboard removes outline and holes in
one save that one undo takes back. A second board whose stored outline
crosses itself opens on the automatic rectangle with the reason on the PCB
tab and every fabrication download refused, until Rectangle replaces it.

For four layers (part 11) it opens a two-layer board, finds a key for each
of the two layers in the legend, and chooses Four layers in the Board
panel: one saved design holds `layers: 4` and nothing else, the change is
announced, the copper is the two-layer copper, the legend has four keys in
order, and the inner two have a dash pattern each (read from the computed
style) and say so in their labels. It switches the ground pour on (it goes
on inner 1, hatched, and the status says so), adds the bottom by its
button, hides inner 1 with the mouse and the bottom with the keyboard (their
tracks and pours go, nothing is saved, each is announced) and shows them
again. In Route by hand it finds a button for each layer, walks them with
V, Shift+V and 3, finds a hidden layer shown again when it is picked, is
refused a layer change on a surface-mount pad, then draws a connection from
that pad on the top, through a via dropped by the inner 1 button and
re-aimed with 4 and 2, on inner 1 to a header pin: one saved design holds a
top track, a via and a track on layer 2 attached to the pin; the board
draws the model's polyline dashed in the inner layer's colour and passes
the check; T reaches the track and names its layer. The Export checklist
states the four layers, the inner track and both pours; the Gerber zip is
the exporter's bytes with eleven entries, the inner files numbered L2 and
L3 and the bottom L4, the pour on inner 1 and none on inner 2, the README's
layer list and stack-up; the IPC-2581 file is the exporter's with four
conductor layers and a stack-up of seven; pick & place and the STL are the
two-layer board's bytes. One undo takes the drawn connection back and redo
brings it again. Two layers is asked about first and says what will happen
to the inner track; "Stay on four layers" changes nothing; confirmed, one
save drops the count and keeps every track, the board draws the inner track
as stray copper, the check, the panel and the toolbar say so, the copper
files are refused, and Four layers makes it copper again. On a second board
it chooses VCC as the supply plane and finds it made on inner 2, hatched in
its own way, named in the status and the checklist and in the downloaded
Gerbers, the planes making 11 of the 25 connections with fewer tracks drawn
and nothing dashed, and the plane taken away again by "none".

### IPC-2581, read back

```
node scripts/studio-p22-ipc2581-verify.mjs [--keep] [--tools DIR] [--offline]
```

The script builds the IPC-2581 file for the first eighteen boards above (not
the three whose parts were moved after routing), for
`turned` (`mixed` with ten of its parts turned, at all three quarter turns)
and for `sourced` (three LEDs off an Uno: five of its seven parts have a part
number, four of those a manufacturer, one has a manufacturer alone and one has
neither), and hands each to readers that share no code with the Studio. It fetches the
revision C schema and Diode Inc's `pcbc` 0.4.105 (MIT) at run time into
`/tmp/ipc2581` from `github.com/diodeinc/pcb` and checks their SHA-256; neither
is stored here, and `npm test` needs neither. Where a tool is missing and
cannot be fetched it lists what was not checked and exits 0. Result on
28 November 2026: **958 of 958 checks passed**: 370 on the files (the schema,
pcbc's reading of them, the faults put in on purpose) and 588 on the Gerbers
pcbc made from them. 18 boards were exported; `caged` and `overlapped` were
refused with the Gerbers' reason.

With the six P23 boards, on 28 November 2026: **1,209 of 1,209 checks
passed** (466 on the files, 743 on pcbc's Gerbers). 23 boards were exported
and three refused, `rp2040` among them, with the sentence about the track
width. The numbers in the table are those of the first eighteen.

With the seven boards with parts on the bottom (P25), on 28 November 2026:
**1,643 of 1,643 checks passed** (645 on the files, 998 on pcbc's Gerbers).
30 boards were exported and the same three refused. What the table says of
bottom parts was read on those seven. pcbc draws a pad with rounded corners
as an outline, a region, and the pour is regions too: on the bottom layer of
`qfnBelow` the readers take the 147 rectangles as the pour and the 32 other
regions as the QFN's pads, and pygerber's tokenizer finds the pour's regions
marked `Conductor` with the net and the others marked as pads.

With the six boards whose outline was set (P26), on 28 November 2026:
**1,965 of 1,965 checks passed** (757 on the files, 1,208 on pcbc's
Gerbers). 35 boards were exported and four refused, `overEdge` among them
with the Gerbers' reason. What was found about the outline:

- **pcbc reads the curved profile.** It takes each `PolyStepCurve` with its
  centre and direction and writes it into its own outline Gerber as a true
  arc (`G03`: it keeps the counter-clockwise loop). It neither flattens the
  curves nor rejects them. gerbonara and shapely then read pcbc's outline
  exactly as they read the Studio's: one closed loop with the model's count
  of strokes and arcs (4 and 4, 0 and 2, 6 and 0, 6 and 6), the model's area
  within 0.01 mm² and its box, every piece of copper inside it by the same
  0.505 to 0.750 mm, every hole with board round it.
- `pcbc ipc2581 info` reports the box round the outline as the board's size
  (48 × 48 mm for the circle). It reports no area and no shape.
- **pcbc writes no non-plated drill file for a board with no mounting hole**
  (`shapedEll`); the Studio's own package keeps an empty one. The script
  expects each.
- pygerber's extents run half a pen past gerbonara's on pcbc's arcs too.
- **pcbc's design-rule check does not see copper beyond the edge.** Built
  although the Studio refuses it, `overEdge` passes the `standard` kit with
  no finding: its board-edge rule measures how far the edge is from copper,
  and D2's second pad, wholly outside the board and 1.3 mm from the edge,
  is far enough. The Studio's check and the shapely reading both judge which
  side of the edge copper is on. The script prints this and does not count
  it.

With the six four-layer boards (P27), on 28 November 2026: **2,370 of 2,370
checks passed** (875 on the files, 1,495 on pcbc's Gerbers). 40 boards were
exported and five refused, `fourBack` among them with the Gerbers' reason.
The script expects, for a four-layer board, four copper layers of eleven
(twelve with a bottom silkscreen), the seven sheets by name, kind and
thickness, a sum equal to the overall thickness, and both copper weights.
**What pcbc does with inner layers and a four-layer stack-up**, which was
not known before this step:

- **It reads them.** `pcbc ipc2581 info` reports 4 copper layers and the
  seven sheets in order, `F_Cu`, `Prepreg_1` (as prepreg), `In1_Cu`, `Core`
  (as core), `In2_Cu`, `Prepreg_2`, `B_Cu`, with the thicknesses written,
  1.6 mm overall. It names the outer copper 1 oz and **the inner copper
  0.5 oz**: it works a weight out of the 0.0152 mm (0.44 oz) and rounds to
  the nominal.
- **It writes four copper Gerbers**, with the X2 functions `Copper,L1,Top`,
  `Copper,L2,Inr`, `Copper,L3,Inr` and `Copper,L4,Bot` and drill files
  spanning `1,4`. It names the inner files `In1_Cu.g1` and `In2_Cu.g2`,
  where the Studio (and KiCad) name them `.g2` and `.g3`; the readers go by
  the file function. Those files go through the same readers as the
  Studio's own: pads, vias, tracks and plane regions on every layer as the
  model has them, the netlist through four layers, and the same nets coming
  apart without the inner two.
- **On an inner layer it labels a through-hole pad with its part and its
  net but not its pin** (`.C` and `.N`, aperture function `ComponentPad`,
  no `.P`), where on the outer layers it writes the pin too. The script
  compares part and net there.
- **Its design-rule check passes all five**, `standard` and `jlc` kits, 0
  errors, 0 warnings, nothing left unevaluated (for `fourPlanes`: 45 of 61
  rules passed and 16 not applicable; 45 of 82 and 37). The `jlc` kit took
  its one-ounce profile from the outer copper. With these, 40 of the 40
  exported boards pass. Nothing in its output says that it judged the inner
  copper's weight or the stack-up as such, and it has no rule about what a
  plane connects.
- **Nothing here checks that a stack-up adds up, or the order of its
  sheets, but the script.** With a prepreg made 0.1 mm thinner the file
  still validates against the schema and `pcbc ipc2581 info` reports the
  thinner sheet beside 1.6 mm overall; with the two inner copper layers
  listed in the other order in the stack-up it reports that order and still
  writes `In1_Cu` as L2. Both are caught by the script's own comparison of
  what `info` reports with the model, and by nothing else. pcbc's
  design-rule check was not run on these two broken files.
- Six kinds of fault were added to the deliberate ones, on `fourCrossed`,
  `fourPlanes` and `fourByHand`: the plane on inner 1 left out, the copper
  of the two inner layers changing places, a via with no land on inner 1, a
  track on an inner layer left out, the stack-up's inner layers reordered,
  a prepreg thinner than the sum needs. All were noticed: **54 of 54 broken
  files, twenty kinds of fault**. A plane left out is noticed three ways,
  one of them the netlist: its net is no longer one piece of copper.

| Tool | What it checked | Result |
| --- | --- | --- |
| xmllint (libxml2 2.9.13) against `IPC-2581C.xsd` | Every exported file is valid revision C, the schema's key and key-reference rules included (every pin names a part of the BOM, every pad a padstack, every feature a layer) | 18 files valid. A file with one pin moved to a part the BOM lacks is rejected |
| `pcbc ipc2581 info` | Revision, mode and units; 7 layers (8 on a board with parts below: the bottom silkscreen), 2 of them copper; the stackup's three layers (0.035, 1.53 and 0.035 mm) and 1.6 mm overall, and that pcbc names the outer copper 1 oz; the board size; component, net and hole counts, holes by kind and size; every designator's package, pin count, mount type, side and layer; which parts share a BOM item | agreed on every board. `thtBelow`: 4 parts read back on the bottom side, on `B_Cu`, 5 on the top. `mixed`: 14 components (5 SMT, 9 through-hole), 9 nets, 9 via, 28 plated and 4 non-plated holes |
| `pcbc ipc2581 bom`, `cpl` | Each designator's value, package and name, generic headers noted; its part number and manufacturer where the design has them, and neither where it has not; each part's centre to 0.000001 mm, its rotation and side. pcbc writes its placement list in KiCad's position-file convention; it is also compared row for row with the Studio's own pick & place file: position, rotation, side | agreed; `turned` has 10 parts at 90°, 180° and 270°. On the seven two-sided boards the two files agree for every part, 1 to 6 of them on the bottom. `sourced`: 5 of 7 parts come back with their part number, 4 with their manufacturer, the other 2 with neither. `catalogKit`: 8 of 8 with the catalog's part number, none with a manufacturer (the test board gives none). On the other 16 boards no part has a part number and none comes back |
| `pcbc ipc2581 assembly` | Reported ready with no diagnostics; a termination per pad; and, from pcbc's own reading of each package's pins and each part's position and rotation, that every pin lands on the pad the model has for it; and that the placement of a bottom part is a reflection (its matrix has determinant −1) and that of a top part a rotation | all pads of all boards, worst difference 1.4 × 10⁻¹⁴ mm. This is what says the mirror is the right way round: pcbc takes each package as the footprint is drawn, places it mirrored by its own reading of `rotation` and `mirror`, and arrives at the pads the Studio drew, for a SOT-23, a SOIC-8, a DIP-8, a QFN-32, a TO-220 and the polarised LED among others |
| `pcbc ipc2581 gerber`, then gerbonara 1.6.3, shapely 2.2.0 and pygerber 2.4.3 | pcbc writes six Gerber layers (seven, with `Legend,Bot`, for a board with parts below) and two drill files from the IPC-2581 file alone. They are put through the checks the Studio's own Gerbers get above: every flash's shape, size and position, the tracks, mask openings, silkscreen, outline, holes plated and not, the pour's regions and thermal reliefs, and the netlist extracted from the copper with no knowledge of nets | every check passes on all 18 boards, and on the seven two-sided ones with the lettering of the bottom silkscreen against the top's included, with the numbers of the first table: `mixed` 47 top and 37 bottom flashes, 290.911 and 239.641 mm of track, gap 0.255 mm; `mixedPour` 426 regions, 2,876.88 mm², gap 0.206 mm |
| the same Gerbers, their X2 attributes | pcbc labels each pad with its part, pin and net, and each via and stroke with its net, from the IPC-2581 file. Compared pad by pad, via by via, and by length of track per net | agreed on every board |

Four differences from how the Studio's own Gerbers are read, each because the
files are pcbc's:

- pcbc draws a pad with rounded corners (`RectRound`) as a region: a polygon
  with three chords to each corner, on a 1 micron grid. It is one object a
  pad, where the Studio's Gerber has six flashes, and it carries the pad's
  part, pin and net. The script compares each with the model's rounded
  rectangle as a shape: the polygon may not reach outside it, and may fall
  short of it by no more than three chords to a quarter circle do. 40 pads on
  `megaQfn`, 76 on `stm32Lqfp`, 56 on `rp2040Thin`, all as the model. From
  pcbc's Gerber the QFN's corner pads are 0.2319 mm apart: the chords cut a
  little off each corner.
- pygerber reports the extent of a region with the current aperture round
  it, so on the two layers that hold such pads its extents are only required
  to contain gerbonara's and to exceed them by no more than half an aperture.
  On every other layer, and on every board without rounded pads, the two
  parsers still have to agree to a micron.
- pcbc joins two strokes of one net that continue each other in a straight
  line into a single stroke (`mixed`, bottom layer: 42 strokes for the model's
  43 segments). The copper is the same. Strokes are therefore compared by
  total length and by the area they cover. The difference found is under
  10⁻¹² mm² on every copper layer and at most 0.000024 mm² on a silkscreen,
  whose lettering is not on a grid; the allowance is 0.000002 mm² for each
  millimetre of stroke, which is what rounding to the six decimals of a Gerber
  file can move an edge. Nothing else is approximated: pads and vias come back
  as standard circle and rectangle apertures of the exact size, the pour as
  the same rectangles, positions to 0.0002 mm.
- pcbc states plating in each drill file's X2 file function and writes no
  `;TYPE=` line, the only place gerbonara looks, so the script reads the file
  function itself.
- pcbc's file names differ (`F_SilkS.gto`); layers are found by file function
  in the job file it writes.

**Faults put in on purpose.** The file of `mixedPour`, of `turned`, of
`sourced` and of `smdBelow` is broken in thirteen ways, and that of
`shapedRound` in the two that concern the outline, and read again; every one
of the 39 broken files was noticed. Thirteen of the fourteen kinds of fault
leave the file valid against the schema,
so only a reader that understands the board can see them (the six kinds
added for four-layer boards, which make it 54 files and twenty kinds, are
listed above, with the four-layer boards):

| Fault | Noticed by |
| --- | --- |
| one pad loses its net | the pad's net in pcbc's Gerber attributes |
| a via moves 0.3 mm, pads and hole together | flash positions on both layers, hole positions; on `mixedPour` also the gap to the next net (0.139 mm against the 0.2 mm rule) |
| the ground pour is left out | the bottom layer's regions |
| a track is put on another net | length of track per net |
| a track starts 1 mm off | the area the strokes cover, length of track per net |
| a part is turned a quarter turn | `cpl` rotation; package pins no longer land on the pads |
| a bottom part is no longer mirrored | package pins no longer land on the pads; its placement is no longer a reflection |
| a bottom part is put on the top layer | `cpl` side; the two placement files no longer agree |
| a plated hole is marked non-plated | `info` hole counts, both drill files, the netlist from the copper |
| a net names a part the BOM does not have | the schema (key reference) |
| two BOM items trade part numbers | `bom`: part number by designator |
| a part number loses its manufacturer | `bom`: manufacturer by designator |
| the right-hand edge of the board is moved 12 mm in, over the copper | `info` board size; the outline is no longer the model's rectangle; copper is 4.4 to 5.2 mm outside the edge. On `shapedRound`, where an arc then no longer ends on its circle, pcbc refuses to read the file |
| an arc of the outline is turned the other way round (`shapedRound`) | the outline is no longer the model's loop (5 arcs for 4) and encloses 1,200.000 mm² for 1,278.540; a hole and copper lie outside it |

**What pcbc's design-rule check says** (`pcbc ipc2581 dfm check`, design kits
`standard` and `jlc`, the latter built from JLCPCB's published limits). This is
advisory: it fails nothing in the script. It is the nearest thing to a
fabricator's checker these boards have been put through, and it is not one.

- **Every file is checked as the Studio exports it**; the script changes
  nothing in it. All 18 boards pass both kits: 0 errors, 0 warnings, no rule
  left unevaluated. pcbc reads the 0.035 mm as 1 oz and picks the `jlc` kit's
  one-ounce limits by it.
- `mixedPour`: `standard` 61 rules, 44 passed, 17 not applicable; `jlc` 82
  rules, 37 passed, 45 not applicable. The rules that ran include annular ring
  of pads and vias, hole to hole, hole to copper, copper to board edge,
  minimum copper width and clearance, and soldermask web. No finding about the
  Studio's footprints or its router came out of it.
- As a control, `overlapped` (which the Studio refuses) is built anyway: the
  `standard` kit flags its 0.1 mm pad gap against a 5 mil limit.
- **The fine-pitch boards.** `megaQfp`, `megaQfn`, `stm32Lqfp`, `breakouts`
  and `rp2040Thin` pass both kits the same way: 0 errors, 0 warnings, nothing
  unevaluated (`standard` 44 of 61 rules passed and 17 not applicable, `jlc`
  37 of 82 and 45). That covers the 0.2 mm between the pads of the LQFP-48
  and of the QFN-56, the soldermask web between them (pads 0.2 mm apart with
  openings 0.05 mm larger a side leave 0.1 mm of mask), the 0.15 mm tracks of
  `rp2040Thin`, and the via beside the RP2040's exposed pad. pcbc has no rule
  about solder paste and was given no paste layer, so it says nothing about
  the one thing these boards lack.
- **The boards with parts on the bottom.** All seven pass both kits the same
  way: 0 errors, 0 warnings, nothing unevaluated. With them, 30 of the 30
  exported boards pass. pcbc has no rule about what is on the other side of
  the board from a part, and none was asked of it.
- **The boards with a set outline.** The five that export pass both kits the
  same way; with them, 35 of the 35 exported boards pass. Its board-edge
  rule (0.371 mm in the `standard` kit) ran on each against the curved
  profile. That rule does not tell copper outside the edge from copper
  inside it; see above.

The unit tests (`studio/app/tests/ipc2581.test.mts`) read the document with a
small XML reader of their own and compare it with the board model and with
the Gerber builders: as many pads, vias, strokes and regions as the Gerbers
draw, in the same places; package pins that land on the placed pads at every
quarter turn; the nets; the stackup and the neutral values; part numbers and
manufacturers from the design to the list and back, by designator, and that
the Gerbers and the pick & place file are the same bytes with and without
them; the same bytes twice; names and part numbers with XML's own characters,
colons and duplicates; and that the file is refused exactly when the Gerbers
are. One test validates against the schema and runs
only where xmllint and the schema file are present.

### What rip-up and exact clearances changed

The random run of the unit tests takes more boards on request
(`ROUTE_BOARDS=3000 node --test studio/app/tests/pcbroute.test.mts`). Half of
its boards are placed automatically and half have parts thrown at random
positions and turns, some on top of each other. The other rows pack the
automatically placed boards in rows 0.51 mm apart, with 43 to 52 parts for the
large ones, and escape every pad of a surface-mount package to a pin header.
Measured on 27 November 2026 on one machine (Apple M-series, Node 26); the
independent check found no fault in any track or via of any board, before or
after.

| Run | Connections | Unrouted before | Unrouted now | Time a board before | Now |
| --- | --- | --- | --- | --- | --- |
| Random run, seeds 1 to 3,000 | 34,685 | 1,337 (3.86 %) | 1,088 (3.14 %) | mean 7.1 ms, 99th percentile 35 ms, slowest 85 ms | 6.9 ms, 34 ms, 134 ms |
| of it, the 1,500 placed automatically | 17,217 | 37 (0.21 %) | 7 (0.04 %) | | |
| The same 1,500, packed 0.51 mm apart | 17,217 | 52 (0.30 %) | 5 (0.03 %) | mean 4.0 ms, slowest 42 ms | 3.7 ms, 48 ms |
| The same 3,000 with 35 % of the parts turned over (6,664 of 18,970; 4,232 surface-mount pads on the bottom) | 34,685 | not applicable | 1,075 (3.10 %) | | mean 6.9 ms, slowest 76 ms |
| 150 large packed boards (43 to 52 parts) | 13,065 | 468 (3.58 %) | 65 (0.50 %) | mean 481 ms, slowest 1.44 s | 516 ms, 1.30 s |
| SOT-23-5 and SOT-23-6 escapes, 96 boards | 528 | 60 routed fully | all 96 | | |
| SOIC-8, -14, -16 and SOT-23 escapes, 192 boards | 1,968 | all routed | all routed | | |

The row with parts turned over was measured on 28 November 2026 on the same
machine, with the all-top run repeated beside it on this step's code and on
the code before it: both leave 1,086 of 34,685 unrouted (two fewer than the
1,088 of the first row, which was measured before P23). Which parts go below
is drawn from the seed (`ROUTE_FLIP` sets the share). Eleven fewer
connections are left unrouted than with every part on the top (1,073 refused
for a pad on a pad or fenced in, against 1,083). The likely reason, not examined board by board, is pads
thrown onto another net's pad that are now on different layers. The check
found no fault in any track or via, and every track met a surface-mount pad
on its own side's layer.

Of the 1,088 still unrouted in the random run, about 1,070 have a pad lying on
another net's pad (those boards fail the clearance check whatever is routed),
17 would need a 0.6 mm track into an 0402 pad beside a net that asks for
0.4 mm, and 3 found no path. Keeping each net's own clearance accounts for 232
of the 249 connections gained in that run and for the SOT-23-5 and -6 escapes;
rip-up for the rest, and for most of the gain on packed boards (21 left by one
pass against 5, and 291 against 65 on the large ones). On the large boards
rip-up costs about 30 % more time than one pass.

**After P23** (28 November 2026) the same random run leaves 1,086 of 34,685
unrouted, two fewer: 1,083 blocked and 3 with no path. No fine-pitch package
is in that run, so the grid starts where it did; the two are connections
that were blocked at a surface-mount pad with no usable node round its
centre, which now leave along the pad's axis. The mean time a board
was 6.7 ms.

**On shaped boards** (P26, 28 November 2026, the same machine). The 3,000
boards of the random run were routed again with every part's place stored
and an outline set round the same parts, eight ways. The first row is the
run itself, unchanged by this step: 1,086 of 34,685 unrouted, as before it.

| Outline round the same parts | Unrouted of 34,685 | Against the rectangle of its size | Mean time a board, slowest |
| --- | --- | --- | --- |
| The automatic rectangle | 1,086 (3.131 %) | | 8.1 ms, 162 ms |
| The same rectangle given as a polygon, so that it is measured edge by edge | 1,086 | 0 | 12.1 ms, 162 ms |
| The same rectangle with 6 mm corners (its four holes pulled in) | 1,086 | 0 | 18.5 ms, 185 ms |
| The same rectangle with 4 mm cut off each corner, eight sides | 1,086 | 0 | 15.0 ms, 166 ms |
| The smallest circle that holds the parts with 1.5 mm to spare, no holes | 1,081 (3.117 %) | 5 fewer | 14.7 ms, 203 ms |
| A set rectangle 2 mm from the parts instead of 6, no holes | 1,086 | 0 against the automatic one | 7.8 ms, 110 ms |
| That rectangle given as a polygon | 1,086 | 0 | 10.7 ms, 116 ms |
| That rectangle with corners of up to 3 mm | 1,086 | 0 | 15.3 ms, 125 ms |

- **The shapes cost no connection in this run**: 0 of 34,685, on the roomy
  edge and on the tight one. The check found no fault in any track or via
  and no copper nearer the edge than the rule on any of the 21,000 boards
  with a set outline, and every board placed automatically passed it whole.
- That is less than it sounds. 1,083 of the 1,086 are pads lying on another
  net's pad, which no edge changes, and these outlines are set round parts
  placed for a rectangle: none has a part beside a round edge or in the
  corner of an L. What the run shows is that measuring the edge line by line
  and arc by arc, with the half-step margin, loses nothing against the four
  limits of a rectangle; it does not show what a board designed to its
  outline costs.
- The circle leaves five fewer open. It has no mounting holes and more
  board than the rectangle; which of the two accounts for the five was not
  examined.
- **A shaped edge costs time**: 1.4 to 2.3 times the rectangle's mean,
  because every grid node is measured against every line and arc of the
  edge and the check measures every piece of copper against them. The
  slowest board took 203 ms.

### What four layers buy

Measured on 28 November 2026 on one machine (Apple M-series, Node 26) with
`ROUTE_BOARDS=3000 ROUTE_LARGE=150 ROUTE_ESCAPES=all node --test
studio/app/tests/pcblayers.test.mts`, which routes each board twice, on two
layers and on four, and holds every board to the copper check. The two-layer
column is this step's code, which routes a two-layer board exactly as the
code before it did: the random run was repeated on both and leaves 1,086 of
34,685 unrouted on each.

| Run | Connections | Unrouted on two layers | On four layers | Time a board on two layers: mean, slowest | On four |
| --- | --- | --- | --- | --- | --- |
| Random run, seeds 1 to 3,000 | 34,685 | 1,086 (3.131 %) | 1,084 (3.125 %) | 7.7 ms, 138 ms | 8.4 ms, 215 ms |
| 150 large boards packed 0.51 mm apart (43 to 51 parts) | 12,931 | 71 (0.55 %) | 12 (0.09 %) | 533 ms, 1.48 s | 559 ms, 1.64 s |
| Package to header, 0.8 mm pitch (7 files, 28 boards) | 1,184 | 0 | 0 | | |
| Package to header, 0.65 and 0.635 mm (34 files, 136 boards) | 3,096 | 0 | 0 | | |
| Package to header, 0.5 mm (57 files, 228 boards) | 8,320 | 28, on the eight boards of the two 100-pin packages | 8, one on each of those eight | | |
| Package to header, 0.4 mm (13 files, 52 boards) | 2,512 | 2,512 | 2,512 | | |
| `fourCrossed`: two 16-pin headers wired in reverse on a tight outline | 16 | 2 | 0 | | |

- **The random run barely moves, and that is the truth of it.** 1,083 of its
  1,086 open connections have a pad lying on another net's pad, which no
  layer helps. Of the three with no path on two layers, two are made on
  four. The inner layers were opened on 350 of the 3,000 boards (every
  board with anything open) and carry two tracks in all.
- **Crowded boards are where four layers pay**: on the large packed boards
  59 of the 71 connections two layers leave open are made, 0.55 % to 0.09 %.
  The check found no fault in any track or via of any board in the table.
- **The large-board row was measured afresh.** The earlier row above (13,065
  connections, 65 unrouted, 0.50 %) came from a generator that was not kept
  in the repository. This row's is (`randomBoard(seed, { least: 43, spread:
  10 })` in `studio/app/tests/random-boards.mts`, the odd seeds 1 to 299,
  packed 0.51 mm apart), so it can be run again; on two layers it leaves
  71 of 12,931 (0.55 %), the same order as the earlier figure and not the
  same boards.
- **A hundred pins round one header: 99 of 100 get out on four layers, where
  97 or 96 did on two.** No 100-pin board is complete on either: the pad
  left is at a corner, shut in by its neighbours' tracks before it can
  reach a via, which is a limit of how the router fans a dense package out
  (one connection at a time, no planned rows of vias), not of the number of
  layers. Every other 0.5 mm package was complete on two layers already.
- **0.4 mm pitch: nothing, on any number of layers.** A 0.25 mm track fits
  between no two pads there; see [Fine-pitch packages](#fine-pitch-packages).
- **By construction four layers are never worse**: the outer layers are
  routed first and give the two-layer result, and what follows only adds.
  On all 3,000 random boards the count left by the outer layers alone was
  the two-layer board's count, and the four-layer count was never higher;
  the same held on the 150 large boards and the 444 escape boards.
- **Time.** Where the outer layers finish the board, a four-layer board
  costs what a two-layer one does, plus arrays twice the size to clear: 8.4
  against 7.7 ms a board over the random run. Where they do not, the open
  connections are searched again on four layers and rip-up runs again: 5 %
  more on the large boards (559 against 533 ms), and the slowest board took
  1.64 s. With a pour on a four-layer board the poured nets are routed in a
  second pass, and the board is routed a third time when that leaves a
  connection open (see
  [Pours and planes on a four-layer board](#pours-and-planes-on-a-four-layer-board)),
  so a poured four-layer board takes two to three times as long as the same
  board without the pour.
- **Memory, on a board near the largest the 0.25 mm grid covers.** One board
  of 250 × 290 mm with 60 parts thrown on it, routed in a Node process of
  its own (which holds 93 MB before it routes anything): on two layers the
  process peaked at 268 MB and took 1.6 s; on four layers 373 MB and 1.5 s;
  on four layers with a ground plane 546 MB and 3.3 s. The search keeps
  about 45 bytes for every grid node of every layer, and 24 more while
  rip-up runs, so four layers need twice what two do: 105 MB more on this
  board, and about 330 MB for the router's arrays alone on the largest
  board (1.2 million nodes a layer) with rip-up, against 165 MB on two. A board of 120 × 100 mm peaked at 137 MB on
  two layers, 150 MB on four and 198 MB on four with a plane. In the
  Studio this runs in the layout worker, so the page stays responsive, but
  the memory is still the browser's to find; it was measured in Node, not
  in a browser.

### Not verified

- No board has been made from these files, and no fabricator's own checker
  (for example a JLCPCB or OSH Park upload) has been run on them.
- **Nobody has had a four-layer board made from these files**, or any board,
  and no fabricator's own checker has read a four-layer package or a
  four-layer IPC-2581 file from the Studio. In particular nobody at a
  fabricator has seen the inner files' names, the layer numbering or the
  README's stack-up, and no order form was filled in from them.
- **The stack-up was read off a web page once**, on 28 November 2026. It was
  not confirmed with JLCPCB, the page may change, and the core is written
  0.0138 mm thicker than published so that the sheets add up to 1.6 mm. No
  other fabricator's four-layer build was looked at. Nothing was computed
  from the stack-up, so nothing about impedance was verified, or claimed.
- **That a plane makes a connection rests on three pieces of software
  agreeing**, on the test boards: the copper check, the netlist the Python
  readers extract from the Gerbers, and a bitmap of the copper in a unit
  test. All three count a pad as joined to its plane by four 0.5 mm spokes.
  Whether such a joint carries the current a ground or a supply pin needs
  was not considered: the Studio knows no currents. No plane was looked at
  in a Gerber viewer, where several hundred abutting rectangles may show
  hairlines, and no board with a plane was made.
- A plane cut in two by other nets' holes, a spoke cut by another net's
  via, and a via of the routed poured net cutting the other plane are each
  handled by reading the finished copper again; they are covered by the
  rule and by twelve random boards in the unit tests, not by a test board
  built to produce each case, and the independent readers saw no board
  where one happened.
- The inner layers' line patterns and hatchings were read from the computed
  styles by a script in Chromium, in one theme. No person judged
  whether dashes, dots and the two hatchings are easy to tell apart on a
  crowded board, with a colour-vision deficiency or in the night theme, and
  the top and the bottom are still told apart by colour alone. No screen
  reader was run; the announcements were read from the live regions' text.
- Routing by hand on an inner layer, hiding layers, the layer count and the
  plane controls were driven by a script, with mouse and keyboard, on small
  boards. No person used them and no touch screen was tried. A dashed or
  dotted track is hit only on its dashes by the mouse; T picks tracks from
  the keyboard.
- Time and memory for large four-layer boards were measured in Node on one
  machine, not in a browser's worker, and not on a phone or a slow machine.
  A board near the largest the fine grid covers needs several hundred
  megabytes while it is routed; whether a browser grants a worker that much
  everywhere was not tried.
- The four-layer boards' IPC-2581 files were read by `pcbc` and libxml2
  only, like every other. That `pcbc` reports an inner copper weight of
  0.5 oz is its rounding of 0.0152 mm; that its `jlc` kit applies the right
  limits to inner layers was not examined beyond its passing.
- **Nobody has had a shaped board made.** No rounded, round or L-shaped
  outline from the Studio has been milled, and no fabricator's upload or CAM
  has read an `Edge_Cuts.gm1` with `G02`/`G03` arcs from it. The arcs were
  read by gerbonara and pygerber, and pcbc's own arcs by the same two.
- How a fabricator treats the sharp inside corner of a polygon (it cannot be
  milled sharp), an outline line 0.1 mm wide centred on the edge, or an empty
  non-plated drill file was not asked of one.
- The curved `Profile` in IPC-2581 was read by `pcbc` only. That a
  `PolyStepCurve` with `clockwise="false"` in a file whose y runs up is a
  counter-clockwise arc as seen is pcbc's reading and matches the schema's
  attribute names; the standard's text was not read.
- The STEP board with cylindrical faces under its arcs was read by
  OpenCASCADE only: valid, of the exact volume. No mechanical CAD program
  has opened one, and nobody has looked at one.
- The 0.01 mm of the STL's flat sides is geometry measured in the tests. No
  slicer or printer has had the file.
- The Board control was driven by a script in Chromium, with mouse and
  keyboard. No person set an outline with it, no screen reader was run on it
  (the announcements were read from the live region's text), and no touch
  screen was tried. The handles are 9 pixels across; whether that is enough
  for a finger was not tried.
- Placing parts that have no stored place on a set outline is covered by
  unit tests (14 parts on four shapes), not by the browser harness, which
  only sets outlines on boards whose parts are already placed.
- The router on shaped boards was measured on outlines set round parts that
  were already placed for a rectangle (see
  [What rip-up and exact clearances changed](#what-rip-up-and-exact-clearances-changed)).
  Boards laid out to use a round or L-shaped edge, with parts along it, were
  routed only as the five test boards.
- Stored copper is not moved when the outline is: a hand-drawn track left
  outside a smaller outline stays there and fails the check. That is covered
  by the unit tests for a track near the edge, not by the browser harness.
- **Nobody has ordered, or assembled, a board with parts on both sides.** That
  a bottom part is mirrored the right way round rests on three things: the
  definition, the unit tests against it, and `pcbc` placing each package by
  its own reading of the IPC-2581 file and landing on the Studio's pads. It
  does not rest on a part soldered to the bottom of a board.
- What `rotation` and `mirror` mean together in IPC-2581 (turn first, mirror
  left to right second) is `pcbc`'s reading; its source cites section 3.3 of
  revision C for it, and notes that KiCad 9.0.8 to 10.0.4 wrote flipped parts
  another way. The standard's text was not read here (it is not freely
  available), and no second reader was tried on a file with bottom parts.
- The pick & place rotation of a bottom part follows KiCad's position file,
  checked against KiCad's source for how it flips a footprint
  (`FOOTPRINT::Flip`, 9.0 branch) and against `pcbc`'s placement list.
  Assembly houses differ here and often correct rotations part by part; no
  file was sent to one, and no placement machine has read one.
- The bottom silkscreen was compared with the top's lettering by a script. No
  person has looked at it in a Gerber viewer, from either side.
- Thermal spokes on the surface-mount ground pads of bottom parts are a
  choice, measured only as geometry. Whether such a pad solders better or
  worse than one joined solid was not tried, by iron or in an oven.
- Whether a two-sided board can be assembled at all (which side is soldered
  first, whether a heavy part hangs through a second pass, what is under a
  part on the other side, how high things stand) is not judged anywhere.
- Flipping parts was driven by a script in Chromium, with mouse and keyboard.
  No person used it, no screen reader was run on it (the announcements were
  read from the live region's text), and no touch screen was tried.
- The 3D tab's view from below was checked for what it draws and in what
  order, and looked at once in a screenshot. It is the board turned over about
  its vertical axis, not a camera that can go under the board.
- No Gerber viewer was used by a person to look at the result apart from
  pygerber's rendering during development. In particular, how a fabricator's
  CAM shows a pour made of several hundred abutting rectangles was not looked
  at: they are valid regions and two readers join them into solid areas, but a
  viewer may draw hairlines between them.
- That the server keeps `design.fab` (the pour switch and the hand-drawn
  copper) on save was read in its code (a design is stored whole; only its
  being an object is checked), not tried against a running server. The browser
  harness saves to a stand-in that keeps the design whole in the same way.
- Routing by hand, and moving parts that have copper drawn to them, were
  driven by a script in Chromium, with mouse and keyboard. No person drew a
  board with it, no screen reader was run on it, and no touch screen was
  tried. That the warning for a piece being drawn is announced was checked by
  reading the live region's text, not by listening to it.
- The three boards moved after routing were read back as Gerbers only. Their
  IPC-2581 files were not built or read. The two boards turned over after
  routing (`flippedAfter`, `carriedOver`) were read back both ways.
- Copper following a footprint change or a shift of auto-placed parts is
  covered by unit tests, not by the browser harness, which only drags and
  turns. So is stored copper on a fine-pitch package that is moved: the
  harness drags no such part.
- Dropping a part re-shapes its copper on the main thread, before the design
  is saved. On one machine (an Apple M-series laptop) that took about 30 ms
  for one connection on a 250 x 290 mm board, near the largest the 0.25 mm
  grid covers, and about 60 ms for a search that runs to its 200,000-step
  limit; one connection can need two searches. It was not measured on a slow
  machine.
- The footprints were copied from published patterns and compared by number in
  the tests; no real part has been soldered to one.
- A rounded pad as six flashes was read by gerbonara, shapely and pygerber.
  How a fabricator's CAM counts or shows such a pad was not looked at; an
  aperture macro would make it one flash, and the Studio writes none.
- No solder paste layer exists, so nothing about stencils or paste was
  verified. See [Fine-pitch packages](#fine-pitch-packages).
- STEP was read by OpenCASCADE only. No other CAD kernel was tried.
- Whether a given placement machine accepts the pick & place columns as they
  are was not tested.
- IPC-2581 was read by one implementation, Diode Inc's `pcbc` 0.4.105, and
  validated by libxml2. No fabricator's CAM system (Valor, CAM350, Genesis,
  UCAMCO's tools), no IPC-2581 viewer and no other design tool has opened one
  of these files, and none was sent to a fabricator.
- The schema used is the copy of `IPC-2581C.xsd` in the `diodeinc/pcb`
  repository (SHA-256 `17dd8848…6602`); the IPC-2581 Consortium's own host
  refused the download, so it was not compared with theirs. The consortium's
  conformance tools were not used.
- IPC-2581 revision B was not built or tried.
- How pcbc reads a soldermask layer written `POSITIVE` with openings as
  features agrees with the Studio's intent (its Gerber of the layer is the
  Studio's, opening for opening). That another reader takes it the same way
  was not tested.
- pcbc's design-rule check is advisory software by a third party, run with its
  bundled kits. Its `jlc` kit is Diode's reading of JLCPCB's limits, not
  JLCPCB's checker.
- The part numbers were read back by pcbc only. Whether another reader finds
  them in the `Avl`, or shows a manufacturer written as text beside an item
  that has no part number, was not tested. No part number was looked up: the
  file carries what the design says, right or wrong.
- The unit test that validates against the schema runs only on a machine that
  has xmllint and the schema file at `/tmp/ipc2581/IPC-2581C.xsd` (or where
  `IPC2581_XSD` points); elsewhere it is skipped and says so.

## Not covered

- In the IPC-2581 file: materials, finish, colours, tolerances, alternate
  part numbers, part heights. See [IPC-2581](#ipc-2581).
- Any board other than 1.6 mm with two copper layers of 1 oz, or four with
  1 oz outside and 0.5 oz inside. Six layers and more, other thicknesses and
  other copper weights are not offered, and no setting changes the
  stack-up.
- **Blind vias, buried vias and microvias.** Every via and every
  through-hole pad goes through the whole board and has a land on every
  layer; unused inner lands are not removed.
- Controlled impedance, differential pairs, length matching, and anything
  else computed from the stack-up.
- More than one supply plane, a plane on the top layer, split planes, a
  plane on a two-layer board, and a via dropped beside a surface-mount pad
  into a plane: such a pad is joined by a track.
- A router that plans the fan-out of a dense package: a hundred pins round
  one header still leave one pad on four layers.
- Solder paste layers for either side (the fine-pitch packages need them for
  a stencil), a fabrication drawing, a drill map,
  glue dots or anything else an assembly line wants beyond the pick & place
  file.
- Placing parts on the bottom automatically: a part goes below only when it
  is turned over by hand, and the automatic placement never puts two parts
  back to back.
- A height check between a part and what is on the other side of the board,
  and any judgement of whether a two-sided board can be assembled.
- **Internal cut-outs and slots**, plated or not, castellated edges, and
  anything else that makes the board's edge more than one loop. Mounting
  holes are round and non-plated; there is no plated mounting hole, no
  oblong one, and no keep-out round a hole beyond the 0.3 mm copper keeps.
- Outlines other than a rectangle, a circle and a polygon of straight sides,
  each with one corner radius or none: no ellipse, no free arc or curve, no
  radius per corner, no chamfer by a distance, no import of an outline from
  DXF or another tool. Corners of a polygon cannot be typed as numbers.
- A check that the board can be milled: the least radius of an inside
  corner, the least width of a neck of board, the least distance from a hole
  to the edge beyond the 0.25 mm the check asks.
- Panels, tabs, mouse bites, V-scoring, fiducials, tooling holes, a
  fabrication drawing with dimensions.
- Making room: on a set outline the Studio never moves a placed part, never
  grows the outline, and places a new part only on free board on the top.
- Dragging or re-shaping a track by hand, tracks that end on another track,
  keeping the drawn shape of a connection whose part moved (it is laid again),
  on a two-layer board pours other than ground on the bottom layer (a board
  whose ground pads are all surface-mount on the top has nothing on the
  bottom for the pour to join, unless a track or a via of the net is there),
  6-layer routing.
- Footprints beyond the tables: QFN-64 and larger, DFN, BGA, gull-wing
  packages with an exposed pad, anything at 0.4 mm pitch with pads 0.15 mm
  apart, SOT-223, wide SOIC, connectors, and boards other than the seven
  named. Thermal vias in an exposed pad, and vias in pads generally.
- Text on the silkscreen other than designators; designators print capitals,
  digits and `- + _` only.

## Before you order

1. Open the Export dialog and read the checklist. Every row is derived from
   the board; none is a default.
2. If a part has a generic header, decide how the real part will reach it.
3. Open the Gerbers in a viewer (for example the fabricator's own preview) and
   look at both copper layers, the drill hits and the outline. On a
   four-layer board look at all four copper layers, and check that the
   viewer has them in the order top, `In1_Cu`, `In2_Cu`, bottom (the file
   function of each says L1 to L4); if a plane makes connections, look at
   it too: every through-hole pad of its net should sit in it on spokes. If the outline
   was set, check that the viewer draws it as one closed shape with its arcs
   (not as a rectangle, and not open), that every part and hole is inside
   it, and tell the fabricator what radius an inside corner may be left
   with. If parts are on
   the bottom, look at one whose pads tell left from right (an IC with its
   pin 1, a SOT-23) on the bottom copper, and check against the part's
   datasheet, seen from below, that pin 1 is where it should be; and tell the
   assembler how the rotations in the pick & place file are meant (see
   [Pick & place](#pick--place)).
4. Compare the board size in `README.txt` with what you expect: for a board
   that is not a rectangle it is the box round the outline, and the line
   names the shape. Order the
   board as it is specified there and in the IPC-2581 file: 1.6 mm, 2 layers,
   1 oz copper; or 1.6 mm, 4 layers, 1 oz outer and 0.5 oz inner copper. The
   Gerber layers themselves do not say those, so they
   have to be chosen on the order form. **For four layers, ask the
   fabricator for their stack-up and take theirs**: the one in the README
   is a nominal starting point, and the layer order (which file is which
   inner layer) has to be stated on the order if the form asks for it. Material, finish and colours are yours to choose
   with the fabricator; no file sets them.
