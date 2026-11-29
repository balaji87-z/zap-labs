#!/usr/bin/env python3
"""P18 fabrication exports, read back by tools that are not the Studio.

Run through scripts/studio-p18-fab-verify.mjs, which writes the files and an
expected.json per board (what the board model says each file must hold):

    studio-p18-fab-verify.py <dir> <board> [<board> ...]

gerbonara   parses every Gerber and Excellon file. Flashes, strokes and holes
            are compared with the model in number, shape, size and position.
shapely     rebuilds the copper from what gerbonara parsed, with no knowledge
            of nets, joins the two layers at the plated holes, and extracts
            the netlist: every pad group must be exactly one net of the design
            (no short, no open). It then measures the smallest gap between
            different nets and the distance to the board edge, which is the
            outline file read as one closed loop of strokes and arcs. A ground pour
            arrives as regions: they are joined into areas, proved to hold no
            strip narrower than the minimum track width, and count as
            connected to other copper only where they overlap it by half
            that width, so an island or a hairline neck shows up as floating
            copper. Thermal reliefs are measured in the ring around each
            ground pad on the pour's layer. On a board with parts on the
            bottom, the bottom silkscreen's lettering is compared with the
            top's, character by character: read with left and right swapped
            it must be the same strokes, read as it stands it must not.
pygerber    a second Gerber parser: each layer parses and has the same extents;
            its tokenizer reads the X2 attributes on the pour's regions.
trimesh     the STL is watertight, consistently wound, one body per solid,
            and each body has its analytic volume; the bodies of bottom parts
            lie below the board and the others above it.
numpy-stl   a second STL reader agrees on closure, triangle count and volume.
OCP         OpenCASCADE loads the STEP file: valid closed solids, one per
            solid, each with its exact volume. (Only when the Studio offers STEP.)
"""
import csv
import json
import math
import os
import sys
import warnings

# gerbonara treats G90 as a header statement and warns when it follows the
# header's closing %, which is where Excellon puts it (and KiCad writes it).
warnings.filterwarnings('ignore', message='.*G90 header statement found after end of header.*', category=SyntaxWarning)

from gerbonara import ExcellonFile, GerberFile
from gerbonara.utils import MM
from shapely import STRtree
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union

TOL = 2e-4          # mm: files carry 6 (Gerber) or 4 (drill) decimals
total = 0
failed = 0


def ok(cond, label):
    global total, failed
    total += 1
    if not cond:
        failed += 1
    print(('  \u2713 ' if cond else '  \u2717 ') + label)
    return bool(cond)


def flashes_of(gf):
    out = []
    for o in gf.objects:
        if type(o).__name__ != 'Flash':
            continue
        a = o.aperture
        if type(a).__name__ == 'CircleAperture':
            out.append((o.x, o.y, 'C', a.diameter, a.diameter))
        elif type(a).__name__ == 'RectangleAperture':
            out.append((o.x, o.y, 'R', a.w, a.h))
        else:
            out.append((o.x, o.y, type(a).__name__, 0, 0))
    return out


def lines_of(gf):
    return [o for o in gf.objects if type(o).__name__ == 'Line']


def arcs_of(gf):
    return [o for o in gf.objects if type(o).__name__ == 'Arc']


def outline_loop(gf):
    """The outline file as one loop: (polygon, closed, lines, arcs).

    Strokes and arcs are chained end to end from the file alone. `closed` says
    every object was used once and the chain came back to where it began. An
    arc becomes chords no more than 0.00001 mm inside it, cut by gerbonara
    from its own reading of the arc's centre and direction.
    """
    objs = lines_of(gf) + arcs_of(gf)
    if not objs:
        return None, False, 0, 0
    def points(o, forward):
        if type(o).__name__ == 'Line':
            pts = [(o.x1, o.y1), (o.x2, o.y2)]
        else:
            chords = o.approximate(max_error=1e-5, unit=MM)
            pts = [(chords[0].x1, chords[0].y1)] + [(c.x2, c.y2) for c in chords]
        return pts if forward else pts[::-1]
    near = lambda a, b: abs(a[0] - b[0]) < TOL and abs(a[1] - b[1]) < TOL
    left = list(objs[1:])
    chain = points(objs[0], True)
    while left:
        end = chain[-1]
        nxt = next(((o, f) for o in left for f in (True, False) if near(points(o, f)[0], end)), None)
        if nxt is None:
            break
        left.remove(nxt[0])
        chain.extend(points(*nxt)[1:])
    closed = not left and near(chain[0], chain[-1])
    polygon = Polygon(chain[:-1]) if closed and len(chain) > 3 else None
    return polygon, closed and polygon is not None and polygon.is_valid, len(lines_of(gf)), len(arcs_of(gf))


def outline_check(gf, exp):
    """The outline layer against the model: one closed loop, of the model's area and extent. Returns it as a polygon."""
    w, h = exp['size']['w'], exp['size']['h']
    want = exp['outline']
    polygon, closed, lines, arcs = outline_loop(gf)
    if want['plain']:
        outline = lines_of(gf)
        corners = sorted({(round(o.x1, 4), round(o.y1, 4)) for o in outline} | {(round(o.x2, 4), round(o.y2, 4)) for o in outline})
        ok(closed and len(outline) == 4 and not arcs and corners == sorted([(0.0, 0.0), (round(w, 4), 0.0), (0.0, round(h, 4)), (round(w, 4), round(h, 4))]),
           f'outline: a closed rectangle from (0, 0) to ({w:.3f}, {h:.3f}) mm')
    else:
        ok(closed and lines == want['lines'] and arcs == want['arcs'],
           f"outline: one closed loop of {lines} straight edges and {arcs} arcs, as the model has them ({want['text']})")
    if polygon is None:
        ok(False, 'outline: no loop to measure')
        return box(0, 0, w, h)
    if want['set']:
        x0, y0, x1, y1 = polygon.bounds
        ok(abs(polygon.area - want['area']) < 0.01 and all(abs(a - b) < 1e-3 for a, b in ((x0, 0), (y0, 0), (x1, w), (y1, h))),
           f"outline: it encloses {polygon.area:.3f} mm\u00b2 (model {want['area']:.3f}) in a box of {x1 - x0:.3f} x {y1 - y0:.3f} mm from the origin")
    return polygon


def regions_of(gf):
    return [o for o in gf.objects if type(o).__name__ == 'Region']


def polygons_of(g):
    """The polygons of a shapely result, whatever it came back as."""
    if g.is_empty:
        return []
    if g.geom_type == 'Polygon':
        return [g]
    return [p for p in getattr(g, 'geoms', []) if p.geom_type == 'Polygon' and not p.is_empty]


def same_set(found, expected):
    """Two lists of (x, y, kind, w, h) hold the same items within TOL."""
    if len(found) != len(expected):
        return False
    key = lambda f: (round(f[0], 3), round(f[1], 3), str(f[2]), round(f[3], 3), round(f[4], 3))
    a = sorted(found, key=key)
    b = sorted([tuple(e) for e in expected], key=key)
    for f, e in zip(a, b):
        if str(f[2]) != str(e[2]) or any(abs(f[i] - e[i]) > TOL for i in (0, 1, 3, 4)):
            return False
    return True


def shape_of(o):
    name = type(o).__name__
    if name == 'Flash':
        a = o.aperture
        if type(a).__name__ == 'CircleAperture':
            return Point(o.x, o.y).buffer(a.diameter / 2, quad_segs=64)
        return box(o.x - a.w / 2, o.y - a.h / 2, o.x + a.w / 2, o.y + a.h / 2)
    if name == 'Line':
        return LineString([(o.x1, o.y1), (o.x2, o.y2)]).buffer(o.aperture.diameter / 2, quad_segs=64)
    raise ValueError(f'unexpected object {name}')


class Groups:
    def __init__(self, n):
        self.p = list(range(n))

    def find(self, i):
        while self.p[i] != i:
            self.p[i] = self.p[self.p[i]]
            i = self.p[i]
        return i

    def join(self, a, b):
        self.p[self.find(a)] = self.find(b)


def split_regions(regions):
    """Regions as (rectangles, the rest): a rectangle is four corners and fills its own bounding box."""
    is_rect = lambda r: len(r.exterior.coords) == 5 and abs(r.area - r.envelope.area) < 1e-9
    return [r for r in regions if is_rect(r)], [r for r in regions if not is_rect(r)]


def coppers_of(exp):
    """The board's copper layers from the top down, as the model lists them; a model that lists none has a top and a bottom."""
    return exp.get('copper') or [
        {'layer': 0, 'side': 'top', 'key': 'topCopper', 'function': ['Copper', 'L1', 'Top']},
        {'layer': 1, 'side': 'bottom', 'key': 'bottomCopper', 'function': ['Copper', 'L2', 'Bot']}]


def copper_check(exp, parsed, drill, outline=None):
    """Netlist and clearance from the parsed copper alone: `parsed` is each copper layer's file by its key. `outline` is the board edge as read from its own file."""
    # Each piece of copper twice: as it is (for gaps), and as what of it can
    # carry a connection (for joins). They differ only for poured areas, which
    # join other copper through their core: the area shrunk by half the
    # minimum track width.
    shapes = []
    pours = {}
    shrink = exp['minTrace'] / 2 - 0.01
    side_of = {c['layer']: c['side'] for c in coppers_of(exp)}
    for layer, gf in ((c['layer'], parsed[c['key']]) for c in coppers_of(exp)):
        for o in gf.objects:
            if type(o).__name__ != 'Region':
                g = shape_of(o)
                shapes.append((layer, g, g))
        regions = [Polygon(o.outline) for o in regions_of(gf)]
        if not regions:
            continue
        # A region on a layer the model pours nothing on is a pad drawn as an
        # outline (another toolchain's way with a rounded pad): plain copper.
        if not (exp.get('pour') or {}).get(side_of[layer]):
            shapes.extend((layer, r, r) for r in regions)
            continue
        # On a poured layer both can be there (a part with rounded pads on the
        # pour's side). The pour is made of rectangles; anything else is a pad.
        regions, outlines = split_regions(regions)
        shapes.extend((layer, r, r) for r in outlines)
        if not regions:
            continue
        whole = unary_union(regions)
        core = whole.buffer(-shrink, join_style='mitre')
        # Opening by a square: what is lost is every strip narrower than the square.
        thin = whole.difference(core.buffer(shrink, join_style='mitre')).area
        areas = polygons_of(whole)
        pours[layer] = {'whole': whole, 'regions': regions, 'outlines': outlines, 'thin': thin, 'areas': len(areas),
                        'rectangles': all(len(r.exterior.coords) == 5 and abs(r.area - r.envelope.area) < 1e-9 for r in regions)}
        for area in areas:
            shapes.append((layer, area, area.buffer(-shrink, join_style='mitre')))
    geoms = [g for _, g, _ in shapes]
    cores = [c for _, _, c in shapes]
    groups = Groups(len(shapes))
    tree = STRtree(geoms)
    joins = STRtree(cores)
    for i, (layer, _, c) in enumerate(shapes):
        if c.is_empty:
            continue
        for j in joins.query(c, predicate='intersects'):
            if j > i and shapes[j][0] == layer:
                groups.join(i, int(j))
    # A plated hole joins whatever copper it passes through, on every layer.
    for h in drill.objects:
        hit = [int(j) for j in joins.query(Point(h.x, h.y), predicate='intersects')]
        for j in hit[1:]:
            groups.join(hit[0], j)

    # Which design net does each piece of copper carry, judged by the pads inside it.
    nets_of = {}
    pieces_of = {}
    lost = 0
    for x, y, net, tht, layers in exp['pads']:
        # A pad is looked for on a layer it is on: the top one, or the bottom one for a surface-mount pad of a bottom part.
        hit = [int(j) for j in tree.query(Point(x, y), predicate='intersects') if shapes[int(j)][0] == layers[0]]
        if not hit:
            lost += 1
            continue
        piece = groups.find(hit[0])
        nets_of.setdefault(piece, set()).add(net)
        pieces_of.setdefault(net, set()).add(piece)
    shorts = sum(1 for nets in nets_of.values() if len(nets) > 1)
    opens = sum(1 for pieces in pieces_of.values() if len(pieces) > 1)
    stray = len({groups.find(i) for i in range(len(shapes))} - set(nets_of))

    # Smallest gap between copper of different pieces, per layer, against the rule.
    reach = max(exp['clearance'].values()) + 0.5
    worst = None
    for i, (layer, g, _) in enumerate(shapes):
        for j in tree.query(g.buffer(reach)):
            j = int(j)
            if j <= i or shapes[j][0] != layer or groups.find(i) == groups.find(j):
                continue
            na = next(iter(nets_of.get(groups.find(i), {'?'})))
            nb = next(iter(nets_of.get(groups.find(j), {'?'})))
            need = max(exp['clearance'].get(na, exp['defaultClearance']), exp['clearance'].get(nb, exp['defaultClearance']))
            gap = g.distance(geoms[j])
            if worst is None or gap - need < worst[0] - worst[1]:
                worst = (gap, need)
    # How far inside the edge the copper is: against the outline as a shape, every line and arc of it.
    w, h = exp['size']['w'], exp['size']['h']
    board = outline if outline is not None else box(0, 0, w, h)
    edge = min((board.exterior.distance(g) if board.contains(g) else -board.exterior.distance(g)) for g in geoms)
    return {'pieces': len(nets_of), 'shorts': shorts, 'opens': opens, 'stray': stray, 'lost': lost, 'worst': worst, 'edge': edge, 'pours': pours}


def hole_wall_check(board, npth, exp):
    """On a board whose outline was set: every mounting hole has board all round it."""
    if not exp['outline']['set']:
        return
    if not npth.objects:
        ok(True, 'the board has no mounting hole, and the non-plated drill file holds none')
        return
    walls = [(board.exterior.distance(Point(o.x, o.y)) - o.aperture.diameter / 2) if board.contains(Point(o.x, o.y)) else -1 for o in npth.objects]
    apart = [math.hypot(a.x - b.x, a.y - b.y) - (a.aperture.diameter + b.aperture.diameter) / 2 for i, a in enumerate(npth.objects) for b in npth.objects[i + 1:]]
    least = min(walls + apart)
    ok(least >= exp['holeWall'] - 1e-3, f"shapely: every mounting hole is inside the outline with board all round it (least {least:.3f} mm to the edge or the next hole; {exp['holeWall']:.2f} mm asked)")


def pour_check(exp, side, gf, path, pour, on_layer):
    """What the regions of one copper layer are, against what the model poured."""
    want = exp['pour'][side]
    regions = pour['regions']
    area = pour['whole'].area
    ok(pour['rectangles'] and len(regions) == want['rects'] and abs(area - want['area']) < 1e-3 and abs(sum(r.area for r in regions) - area) < 1e-3,
       f"{side} pour: {len(regions)} regions, each a closed rectangle, none overlapping another, {area:.2f} mm\u00b2 (model: {want['rects']}, {want['area']:.2f})")
    ok(pour['thin'] < 1e-6, f"{side} pour: {pour['areas']} area{'' if pour['areas'] == 1 else 's'}, no strip narrower than {exp['minTrace'] - 0.02:.2f} mm (opening by a square that size removes {pour['thin']:.6f} mm\u00b2)")

    # Thermal reliefs: in the ring a little outside each ground pad on this
    # layer (through-hole, or surface-mount on this side) the pour is only spokes.
    # A pad with rounded corners is several flashes on one centre (this
    # package), or an outline (another toolchain's): its extent is the largest.
    centred = list(flashes_of(gf))
    for g in pour.get('outlines', []):
        x0, y0, x1, y1 = g.bounds
        centred.append(((x0 + x1) / 2, (y0 + y1) / 2, 'R', x1 - x0, y1 - y0))

    def flash_at(x, y):
        here = [f for f in centred if abs(f[0] - x) < 2 * TOL and abs(f[1] - y) < 2 * TOL]
        if len(here) <= 1:
            return here[0] if here else None
        return (x, y, 'R', max(f[3] for f in here), max(f[4] for f in here))

    spokes = []
    cover = 0.0
    surface = 0
    for x, y, net, tht, layers in exp['pads']:
        if net != want['net'] or on_layer not in layers:
            continue
        surface += 0 if tht else 1
        f = flash_at(x, y)
        if f is None:
            spokes.append(-1)
            continue
        pad = Point(x, y).buffer(f[3] / 2, quad_segs=64) if f[2] == 'C' else box(x - f[3] / 2, y - f[4] / 2, x + f[3] / 2, y + f[4] / 2)
        # Rings follow the pad's own outline; a square pad's ring has square corners.
        style = 'round' if f[2] == 'C' else 'mitre'
        mid = want['thermalGap'] / 2
        inner = pad.buffer(mid - 0.05, join_style=style)
        outer = pad.buffer(mid + 0.05, join_style=style)
        ring = outer.difference(inner)
        inside = ring.intersection(pour['whole'])
        cover = max(cover, inside.area / ring.area)
        # A spoke crosses the ring; what is left of one that another net cut short does not.
        spokes.append(sum(1 for part in polygons_of(inside) if part.distance(inner) < 1e-6 and part.distance(outer.exterior) < 1e-6))
    if spokes:
        kind = f"{want['name']} pads, {surface} of them surface-mount" if surface else f"through-hole {want['name']} pads"
        ok(all(0 <= n <= 4 for n in spokes) and cover <= 0.6 and len(spokes) >= want['relieved'] and surface >= want.get('relievedSmd', 0),
           f"{side} pour: {len(spokes)} {kind}, each met by spokes only ({min(spokes)} to {max(spokes)} a pad; the pour fills at most {100 * cover:.0f} % of the ring {mid:.2f} mm outside a pad)")

    try:
        from pygerber.gerberx3.tokenizer.tokenizer import Tokenizer
    except ImportError:
        print('  - pygerber is not installed: the X2 attributes of the regions were not read back')
        return
    with open(path) as fh:
        tokens = list(Tokenizer().tokenize(fh.read()))
    names = [type(t).__name__ for t in tokens]
    # The attributes in force where each region begins. On a poured layer
    # more regions are pads drawn as outlines (another toolchain's rounded
    # pads): the pour is the regions that are conductor on a net.
    attrs, begun = {}, []
    for i, t in enumerate(tokens):
        if names[i] in ('ApertureAttribute', 'ObjectAttribute'):
            attrs[t.name] = t.value
        elif names[i] == 'DeleteAttribute':
            if getattr(t, 'name', None):
                attrs.pop(t.name, None)
            else:
                attrs.clear()
        elif names[i] == 'BeginRegion':
            begun.append((i, attrs.get('.AperFunction'), attrs.get('.N')))
    mine = [(i, n) for i, f, n in begun if f == 'Conductor']
    others = len(begun) - len(mine)
    first = mine[0][0] if mine else 0
    last = next((i for i in range(mine[-1][0], len(names)) if names[i] == 'EndRegion'), len(names)) if mine else 0
    drawn_between = [n for n in names[first:last] if n in ('D03Flash', 'DNNSelectAperture')]
    cleared = next((i for i, n in enumerate(names) if n == 'DeleteAttribute' and i > last), None)
    next_draw = next((i for i, n in enumerate(names) if n in ('D01Draw', 'D03Flash') and i > last), len(names))
    ok(len(mine) == want['rects'] and all(n == want['name'] for _, n in mine) and not drawn_between
       and others == len(pour.get('outlines', [])) and all(f for _, f, _ in begun if f != 'Conductor')
       and names.count('BeginRegion') == names.count('EndRegion') and cleared is not None and cleared < next_draw,
       f"pygerber tokenizer: the {want['rects']} regions carry .AperFunction Conductor and .N {want['name']}, and the attributes are deleted before the tracks and pads"
       + (f" (the {others} other regions are pads, each marked as one)" if others else ''))


def glyphs_of(gf, texts, swapped, flipped=None):
    """The lettering of a silkscreen layer, a character at a time: [(character, its strokes as one shape)].

    Each designator is lettered in cells one text height apart, two thirds of
    a height wide, centred on the given point. A character's strokes are
    moved to its cell's own corner so that two characters can be compared.
    `swapped` reads the layer with left and right exchanged, as the bottom
    of the board looks to someone who has turned it over: cells are then
    counted from the right, and x runs the other way. `flipped=False` with
    `swapped` takes the cells from the right but each character as it
    stands in the file.
    """
    flipped = swapped if flipped is None else flipped
    lines = lines_of(gf)
    out = []
    for t in texts:
        cx, base = t['at']
        u = t['height'] / 6
        width = (len(t['ref']) * 6 - 2) * u
        for i, ch in enumerate(t['ref']):
            edge = cx + width / 2 - i * 6 * u if swapped else cx - width / 2 + i * 6 * u
            read = (lambda x: edge - x) if flipped else (lambda x: x - edge + 4 * u) if swapped else (lambda x: x - edge)
            inside = lambda x, y: -1e-3 <= read(x) <= 4 * u + 1e-3 and base - 1e-3 <= y <= base + t['height'] + 1e-3
            strokes = [o for o in lines if inside(o.x1, o.y1) and inside(o.x2, o.y2)]
            if not strokes:
                continue
            shape = unary_union([LineString([(read(o.x1), o.y1 - base), (read(o.x2), o.y2 - base)]).buffer(o.aperture.diameter / 2, quad_segs=16) for o in strokes])
            out.append((ch, shape))
    return out


def lettering_check(exp, top, bottom):
    """The bottom silkscreen reads the right way round from below: its lettering is the top's, mirrored."""
    reference = {}
    for ch, shape in glyphs_of(top, exp['silk']['text'], False):
        reference.setdefault(ch, shape)
    same = lambda a, b: a.symmetric_difference(b).area < 1e-4
    from_below = glyphs_of(bottom, exp['silkBottom']['text'], True)
    from_above = glyphs_of(bottom, exp['silkBottom']['text'], True, False)
    compared = [(ch, same(shape, reference[ch])) for ch, shape in from_below if ch in reference]
    # A character that is its own mirror image (0, 8, A, T ...) says nothing; one that is not must differ as it stands in the file.
    handed = [ch for ch, shape in from_above if ch in reference and not same(shape, reference[ch])]
    drawn = sum(1 for t in exp['silkBottom']['text'] for ch in t['ref'])
    matched = sum(1 for _, good in compared if good)
    n = len(exp['silkBottom']['text'])
    ok(len(from_below) == drawn and compared and matched == len(compared) and handed,
       f"bottom silkscreen: {n} designator{'' if n == 1 else 's'}, {drawn} characters, {len(compared)} of them characters the top silkscreen also letters "
       f"({''.join(sorted(set(ch for ch, _ in compared)))}). Read with left and right swapped, as from below, {matched} of those {len(compared)} are stroke for stroke the top's; "
       f"read as the file stands, from the top, {''.join(sorted(set(handed))) or 'none'} would be backwards")


NUMBER = {6: 'six', 7: 'seven', 8: 'eight', 9: 'nine'}


def inner_checks(exp, parsed, pth, c):
    """What only a board with inner layers can get wrong, from the files alone."""
    coppers = coppers_of(exp)
    inner = [k for k in coppers if k.get('inner')]
    # An inner layer holds no surface-mount pad: only what goes through the board, tracks, and pour.
    drilled = {(round(h.x, 3), round(h.y, 3)) for h in pth.objects}
    for k in inner:
        loose = [f for f in flashes_of(parsed[k['key']]) if (round(f[0], 3), round(f[1], 3)) not in drilled]
        ok(not loose, f"{k['side']} copper: all {len(flashes_of(parsed[k['key']]))} flashes are round a plated hole (a through-hole pad or a via); no surface-mount pad is on an inner layer")
    # Every plated hole has copper round it on every layer: that is how the layers are joined.
    bare = [(h.x, h.y, k['side']) for h in pth.objects for k in coppers
            if not any(abs(f[0] - h.x) < TOL and abs(f[1] - h.y) < TOL for f in flashes_of(parsed[k['key']]))]
    ok(not bare, f"all {len(pth.objects)} plated holes have a pad or via on each of the {len(coppers)} copper layers: no blind or buried via")
    # The same netlist again without the inner layers: a net that falls apart then is one the inner layers carry.
    used = sum(1 for k in inner if lines_of(parsed[k['key']]) or regions_of(parsed[k['key']]))
    tracks = sum(len(lines_of(parsed[k['key']])) for k in inner)
    outer_only = {**exp, 'copper': [k for k in coppers if not k.get('inner')], 'pour': {s: p for s, p in (exp.get('pour') or {}).items() if s in ('top', 'bottom')}}
    o = copper_check(outer_only, parsed, pth)
    want = exp.get('innerNeeded')
    ok(want is None or (o['opens'] > 0) == want,
       f"shapely, with the inner layers left out: {o['opens']} net{'' if o['opens'] == 1 else 's'} in more than one piece"
       + (f" ({tracks} track segments and {sum(1 for k in inner if regions_of(parsed[k['key']]))} poured planes on {used} inner layer{'' if used == 1 else 's'} join them"
          + (f"; the model has {exp['byPlane']} connections made by a plane alone)" if exp.get('byPlane') else ')') if o['opens']
          else f" ({tracks} track segments on the inner layers; the outer layers alone join every net)"))


def check_gerbers(d, exp):
    names = exp['names']
    path = lambda key: os.path.join(d, 'gerbers', f"{exp['name']}-{names[key]}")
    w, h = exp['size']['w'], exp['size']['h']
    parsed = {}
    coppers = coppers_of(exp)
    for key, function in (*((c['key'], tuple(c['function'])) for c in coppers),
                          ('topMask', ('Soldermask', 'Top')), ('bottomMask', ('Soldermask', 'Bot')),
                          ('topSilk', ('Legend', 'Top')), ('outline', ('Profile', 'NP'))):
        gf = GerberFile.open(path(key))
        parsed[key] = gf
        ok(gf.unit == MM and tuple(gf.file_attrs.get('.FileFunction', ())) == function,
           f"gerbonara parses {names[key]}: millimetres, file function {','.join(function)}, {len(gf.objects)} objects")

    if len(coppers) > 2:
        # The X2 layer numbers run from the top down without a gap, and only the first and the last are outer layers.
        numbers = [c['function'][1] for c in coppers]
        ends = [c['function'][2] for c in coppers]
        ok(numbers == [f'L{i + 1}' for i in range(len(coppers))] and ends == ['Top'] + ['Inr'] * (len(coppers) - 2) + ['Bot'],
           f"the {len(coppers)} copper files are numbered {', '.join(numbers)} from the top down: {', '.join(ends)}")
    for key, side in ((c['key'], c['side']) for c in coppers):
        gf = parsed[key]
        e = exp[side]
        lines = lines_of(gf)
        length = sum(math.hypot(o.x2 - o.x1, o.y2 - o.y1) for o in lines)
        ok(same_set(flashes_of(gf), e['flashes']), f"{side} copper: {len(e['flashes'])} pads and vias, each with the model's shape, size and position")
        ok(len(lines) == e['segments'] and abs(length - e['length']) < 1e-3 * max(1, len(lines)),
           f"{side} copper: {len(lines)} track segments, {length:.3f} mm of track (model: {e['segments']}, {e['length']:.3f} mm)")
        poured = (exp.get('pour') or {}).get(side)
        ok(len(lines) + len(flashes_of(gf)) + (poured['rects'] if poured else 0) == len(gf.objects) and (poured or not regions_of(gf)),
           f"{side} copper holds nothing but flashes and straight strokes" + (f" and the pour's {poured['rects']} regions" if poured else ''))
    for key, side in (('topMask', 'top'), ('bottomMask', 'bottom')):
        gf = parsed[key]
        ok(same_set(flashes_of(gf), exp[side]['mask']) and not lines_of(gf),
           f"{side} soldermask: {len(exp[side]['mask'])} openings, each its pad grown by the expansion; vias covered")
    silk = parsed['topSilk']
    ok(len(lines_of(silk)) == exp['silk']['segments'] and same_set(flashes_of(silk), exp['silk']['dots']),
       f"silkscreen: {exp['silk']['segments']} strokes and {len(exp['silk']['dots'])} pin-1 dots")
    (sx0, sy0), (sx1, sy1) = silk.bounding_box(MM)
    ok(sx0 >= 0 and sy0 >= 0 and sx1 <= w and sy1 <= h, 'silkscreen lies inside the outline')
    layers = [c['key'] for c in coppers] + ['topMask', 'bottomMask', 'topSilk', 'outline']
    if exp.get('silkBottom'):
        # A board with parts on the bottom has a seventh layer, drawn like every bottom layer as seen from the top.
        below = GerberFile.open(path('bottomSilk'))
        parsed['bottomSilk'] = below
        layers.insert(len(layers) - 1, 'bottomSilk')
        ok(below.unit == MM and tuple(below.file_attrs.get('.FileFunction', ())) == ('Legend', 'Bot'),
           f"gerbonara parses {names['bottomSilk']}: millimetres, file function Legend,Bot, {len(below.objects)} objects")
        ok(len(lines_of(below)) == exp['silkBottom']['segments'] and same_set(flashes_of(below), exp['silkBottom']['dots']),
           f"bottom silkscreen: {exp['silkBottom']['segments']} strokes and {len(exp['silkBottom']['dots'])} pin-1 dots, for the parts on the bottom and no others")
        (bx0, by0), (bx1, by1) = below.bounding_box(MM)
        ok(bx0 >= 0 and by0 >= 0 and bx1 <= w and by1 <= h, 'bottom silkscreen lies inside the outline')
        lettering_check(exp, silk, below)
    else:
        ok(not os.path.exists(path('bottomSilk')), 'no bottom silkscreen file: no part is on the bottom')
    surface = [p for p in exp['pads'] if not p[3]]
    if any(p[4] == [1] for p in surface):
        # Counted from the files alone: a surface-mount pad is in the copper and the mask of its own side and of no other.
        def holds(key, x, y):
            return any(abs(f[0] - x) < TOL and abs(f[1] - y) < TOL for f in flashes_of(parsed[key]))
        wrong = [p for p in surface if holds('topCopper', p[0], p[1]) != (0 in p[4]) or holds('bottomCopper', p[0], p[1]) != (1 in p[4])
                 or holds('topMask', p[0], p[1]) != (0 in p[4]) or holds('bottomMask', p[0], p[1]) != (1 in p[4])]
        # Two surface-mount pads back to back share a place: those are judged by the flash counts above.
        shared = {(round(p[0], 3), round(p[1], 3)) for p in surface if sum(1 for q in surface if abs(q[0] - p[0]) < TOL and abs(q[1] - p[1]) < TOL) > 1}
        wrong = [p for p in wrong if (round(p[0], 3), round(p[1], 3)) not in shared]
        ok(not wrong, f"{sum(1 for p in surface if p[4] == [1])} surface-mount pads of bottom parts are on the bottom copper and mask only, {sum(1 for p in surface if p[4] == [0])} of top parts on the top only")
    board = outline_check(parsed['outline'], exp)

    pth = ExcellonFile.open(path('plated'))
    npth = ExcellonFile.open(path('nonPlated'))
    holes = lambda f: [(o.x, o.y, 'C', o.aperture.diameter, o.aperture.diameter) for o in f.objects]
    ok(same_set(holes(pth), exp['plated']) and (not pth.objects or pth.is_plated),
       f"gerbonara parses {names['plated']}: {len(pth.objects)} holes, all plated, at the model's positions and sizes")
    ok(same_set(holes(npth), exp['nonPlated']) and npth.is_nonplated,
       f"gerbonara parses {names['nonPlated']}: {len(npth.objects)} holes, all non-plated, at the model's positions and sizes")
    hole_wall_check(board, npth, exp)
    # What the 3D files are held to: the area inside the outline less the mounting holes, from these two files alone.
    exp['fromGerbers'] = {'area': board.area - sum(math.pi * (o.aperture.diameter / 2) ** 2 for o in npth.objects), 'holes': len(npth.objects)}

    # Each plated hole sits in copper on both layers with an annular ring.
    ring = None
    for hl in pth.objects:
        for key in (c['key'] for c in coppers):
            around = [f for f in flashes_of(parsed[key]) if abs(f[0] - hl.x) < TOL and abs(f[1] - hl.y) < TOL]
            r = (min(around[0][3], around[0][4]) - hl.aperture.diameter) / 2 if around else -1
            ring = r if ring is None else min(ring, r)
    ok(ring is None or ring >= 0.15, 'every plated hole is centred in a pad or via on ' + ('both layers' if len(coppers) == 2 else f'all {len(coppers)} copper layers') + ('' if ring is None else f' (smallest annular ring {ring:.3f} mm)'))

    c = copper_check(exp, parsed, pth, board)
    ok(c['lost'] == 0 and c['shorts'] == 0 and c['stray'] == 0,
       f"shapely, netlist from the copper: {c['pieces']} separate pieces, none carrying two nets, none floating")
    ok(c['opens'] == 0, f"shapely: every net of the design is one piece of copper ({len(set(p[2] for p in exp['pads']))} nets and unused pads)")
    if c['worst'] is None:
        ok(True, 'shapely: no two nets come near each other')
    else:
        ok(c['worst'][0] >= c['worst'][1] - 1e-3, f"shapely: smallest gap between different nets {c['worst'][0]:.4f} mm (rule {c['worst'][1]:.3f} mm)")
    ok(c['edge'] >= exp['edge'] - 1e-3, f"shapely: copper stays {c['edge']:.3f} mm inside the outline (rule {exp['edge']:.2f} mm)")
    for layer, key, side in ((k['layer'], k['key'], k['side']) for k in coppers):
        if (exp.get('pour') or {}).get(side):
            if ok(layer in c['pours'], f'{side} copper holds the pour the model made'):
                pour_check(exp, side, parsed[key], path(key), c['pours'][layer], layer)
    if len(coppers) > 2:
        inner_checks(exp, parsed, pth, c)

    try:
        from pygerber.gerberx3.api.v2 import GerberFile as PyGerber
    except ImportError:
        print('  - pygerber is not installed: second Gerber parser skipped')
        return
    agree = True
    loose = False
    for key in layers:
        info = PyGerber.from_file(path(key)).parse().get_info()
        if not parsed[key].objects:
            continue
        (x0, y0), (x1, y1) = parsed[key].bounding_box(MM)
        # pygerber puts the whole pen, not half of it, round an arc: on an outline with arcs its extent may run half a pen past gerbonara's.
        over = max(o.aperture.diameter for o in arcs_of(parsed[key])) / 2 if arcs_of(parsed[key]) else 0
        loose = loose or over > 0
        agree = agree and all(-1e-3 < d < over + 1e-3 for d in (x0 - float(info.min_x_mm), y0 - float(info.min_y_mm), float(info.max_x_mm) - x1, float(info.max_y_mm) - y1))
    ok(agree, f"pygerber parses all {NUMBER.get(len(layers), len(layers))} layers and reports the same extents as gerbonara"
       + (' (within half a pen on the outline, which has arcs)' if loose else ''))


def check_pnp(d, exp):
    with open(os.path.join(d, 'pnp.csv'), newline='') as f:
        rows = list(csv.DictReader(f))
    want = {p['ref']: p for p in exp['parts']}
    good = len(rows) == len(want)
    for r in rows:
        p = want.get(r['Ref'])
        good = good and p is not None and abs(float(r['X(mm)']) - p['x']) < 1e-3 and abs(float(r['Y(mm)']) - p['y']) < 1e-3 \
            and int(r['Rotation(deg)']) == p['pnpRot'] and r['Mount'] == p['mount'] and r['Package'] == p['pkg'] and r['Side'] == p['side'] \
            and 0 < float(r['X(mm)']) < exp['size']['w'] and 0 < float(r['Y(mm)']) < exp['size']['h']
    below = sum(1 for p in exp['parts'] if p['side'] == 'bottom')
    ok(good, f'csv module reads the pick and place file: {len(rows)} parts, each at the model\'s centre, inside the board'
       + (f', {below} of them marked bottom and the rest top' if below else ''))
    return rows


def check_stl(d, exp):
    import trimesh
    path = os.path.join(d, 'board.stl')
    mesh = trimesh.load(path, force='mesh')
    solids = exp['solids']
    faceted = sum(s['faceted'] for s in solids)
    # Parts that overlap on the board have bodies that touch, so their shared
    # edges belong to four triangles: such a file is judged body by body.
    apart = exp['overlaps'] == 0
    if apart:
        ok(mesh.is_watertight and mesh.is_winding_consistent, f'trimesh: the STL is watertight and consistently wound ({len(mesh.faces)} triangles)')
    else:
        print(f"  - {exp['overlaps']} pair(s) of parts overlap on this board, so their bodies touch: judged body by body")
    bodies = mesh.split(only_watertight=False)
    ok(len(bodies) == len(solids) and all(b.is_watertight and b.volume > 0 for b in bodies), f'trimesh: {len(bodies)} closed outward-facing bodies, one per solid')
    found = sorted(float(b.volume) for b in bodies)
    want = sorted(s['faceted'] for s in solids)
    worst = max(abs(a - b) / b for a, b in zip(found, want)) if len(found) == len(want) else 1
    ok(worst < 1e-5, f'trimesh: every body has its analytic volume (worst relative error {worst:.1e}); total {mesh.volume:.3f} mm\u00b3')
    plate = next(s for s in solids if s['name'] == 'board')
    ok(abs(plate['faceted'] - plate['exact']) / plate['exact'] < 2e-3,
       f"the board is {plate['faceted']:.3f} mm\u00b3 as faceted and {plate['exact']:.3f} mm\u00b3 with true round holes ({plate['holes']} holes)"
       + (' and true arcs in its outline' if exp['outline']['arcs'] else ''))
    derived = exp.get('fromGerbers')
    if derived:
        # The largest body is the board. Faceting takes at most 0.01 mm off an arc of the outline and a 48-sided hole is a little small.
        want = derived['area'] * exp['thickness']
        board = max(float(b.volume) for b in bodies)
        ok(abs(board - want) / want < 2e-3,
           f"trimesh against the Gerbers: the board's body is {board:.3f} mm\u00b3; the outline's area less {derived['holes']} drilled holes, times {exp['thickness']} mm, is {want:.3f} mm\u00b3 (within 0.2 %)")
    (x0, y0, z0), (x1, y1, z1) = mesh.bounds
    low = min(s['z0'] for s in solids)
    high = max(s['z1'] for s in solids)
    # Where the outline has arcs its flat sides lie up to 0.01 mm inside them, so the mesh may stop that short of the box.
    short = 0.01 if exp['outline']['arcs'] else 0
    ok(-1e-4 < x0 < short + 1e-4 and -1e-4 < y0 < short + 1e-4 and abs(z0 - low) < 1e-4 and abs(z1 - high) < 1e-4
       and -1e-3 < exp['size']['w'] - x1 < short + 1e-3 and -1e-3 < exp['size']['h'] - y1 < short + 1e-3,
       f'trimesh: the model spans the board, {x1 - x0:.3f} x {y1 - y0:.3f} mm, {z1:.2f} mm tall with its parts'
       + (f', {-z0:.2f} mm deep under it' if low < 0 else ''))
    hanging = sum(1 for s in solids if s['z1'] <= 0 and s['z0'] < 0)
    if hanging:
        t = exp['thickness']
        under = sum(1 for b in bodies if b.bounds[1][2] <= 1e-4)
        above = sum(1 for b in bodies if b.bounds[0][2] >= t - 1e-4)
        ok(under == hanging and above == len(solids) - hanging - 1 and len(bodies) == under + above + 1,
           f'trimesh: {under} bodies hang below the board (nothing of them above z = 0), {above} stand on it (nothing below z = {t})')
    try:
        from stl import mesh as npstl
    except ImportError:
        print('  - numpy-stl is not installed: second STL reader skipped')
        return
    m = npstl.Mesh.from_file(path)
    if not apart:
        ok(len(m.vectors) == sum(s['triangles'] for s in solids), f'numpy-stl: {len(m.vectors)} triangles (its volume needs one closed surface, which touching bodies are not)')
        return
    volume = float(m.get_mass_properties()[0])
    ok(len(m.vectors) == sum(s['triangles'] for s in solids) and m.is_closed(exact=True) and abs(volume - faceted) / faceted < 1e-5,
       f'numpy-stl: {len(m.vectors)} triangles, closed, volume {volume:.3f} mm\u00b3 (analytic {faceted:.3f})')


def z_span(solid):
    """Lowest and highest z of a solid, from OpenCASCADE's bounding box."""
    from OCP.Bnd import Bnd_Box
    from OCP.BRepBndLib import BRepBndLib
    bounds = Bnd_Box()
    bounds.SetGap(0.0)
    (getattr(BRepBndLib, 'AddOptimal_s', None) or BRepBndLib.AddOptimal)(solid, bounds, False, False)
    return bounds.CornerMin().Z(), bounds.CornerMax().Z()


def curved_faces(shape):
    """How many faces of a shape lie on a cylinder."""
    from OCP.BRepAdaptor import BRepAdaptor_Surface
    from OCP.GeomAbs import GeomAbs_Cylinder
    from OCP.TopAbs import TopAbs_FACE
    from OCP.TopExp import TopExp_Explorer
    from OCP.TopoDS import TopoDS
    to_face = getattr(TopoDS, 'Face_s', None) or TopoDS.Face
    n = 0
    ex = TopExp_Explorer(shape, TopAbs_FACE)
    while ex.More():
        if BRepAdaptor_Surface(to_face(ex.Current())).GetType() == GeomAbs_Cylinder:
            n += 1
        ex.Next()
    return n


def check_step(d, exp):
    try:
        from OCP.BRepCheck import BRepCheck_Analyzer
        from OCP.BRepGProp import BRepGProp
        from OCP.GProp import GProp_GProps
        from OCP.IFSelect import IFSelect_RetDone
        from OCP.STEPControl import STEPControl_Reader
        from OCP.TopAbs import TopAbs_SOLID
        from OCP.TopExp import TopExp_Explorer
        from OCP.TopoDS import TopoDS
    except ImportError:
        print('  - OCP (cadquery-ocp) is not installed: STEP not read back')
        return
    reader = STEPControl_Reader()
    status = reader.ReadFile(os.path.join(d, 'board.step'))
    if not ok(status == IFSelect_RetDone, 'OpenCASCADE reads the STEP file'):
        return
    reader.TransferRoots()
    shape = reader.OneShape()
    # The static methods lost their _s suffix between OCP releases.
    to_solid = getattr(TopoDS, 'Solid_s', None) or TopoDS.Solid
    volume_of = getattr(BRepGProp, 'VolumeProperties_s', None) or BRepGProp.VolumeProperties
    volumes = []
    spans = []
    valid = True
    ex = TopExp_Explorer(shape, TopAbs_SOLID)
    while ex.More():
        solid = to_solid(ex.Current())
        valid = valid and BRepCheck_Analyzer(solid).IsValid()
        props = GProp_GProps()
        volume_of(solid, props)
        volumes.append(props.Mass())
        spans.append(z_span(solid))
        ex.Next()
    solids = exp['solids']
    ok(len(volumes) == len(solids) and valid, f'OpenCASCADE: {len(volumes)} solids, one per body, each a valid closed B-rep')
    found = sorted(volumes)
    want = sorted(s['exact'] for s in solids)
    worst = max(abs(a - b) / b for a, b in zip(found, want)) if len(found) == len(want) else 1
    ok(worst < 1e-6, f'OpenCASCADE: every solid has its exact volume (worst relative error {worst:.1e}); board {max(volumes):.4f} mm\u00b3')
    derived = exp.get('fromGerbers')
    if derived:
        want = derived['area'] * exp['thickness']
        ok(abs(max(volumes) - want) / want < 2e-5,
           f"OpenCASCADE against the Gerbers: the board solid is {max(volumes):.4f} mm\u00b3; the outline's area less {derived['holes']} drilled holes, times {exp['thickness']} mm, is {want:.4f} mm\u00b3")
    if exp['outline']['arcs']:
        curved = curved_faces(shape)
        ok(curved >= exp['outline']['arcs'] + (derived['holes'] if derived else 0),
           f"OpenCASCADE: {curved} faces of the file are cylinders: the outline's {exp['outline']['arcs']} arcs and the round holes and bodies, none cut into flat sides")
    hanging = sum(1 for s in solids if s['z1'] <= 0 and s['z0'] < 0)
    if hanging:
        t = exp['thickness']
        under = sum(1 for lo, hi in spans if hi <= 1e-3)
        above = sum(1 for lo, hi in spans if lo >= t - 1e-3)
        lowest = min(lo for lo, hi in spans)
        ok(under == hanging and above == len(solids) - hanging - 1 and abs(lowest - min(s['z0'] for s in solids)) < 1e-3,
           f'OpenCASCADE: {under} solids hang below the board, down to z = {lowest:.2f} mm, and {above} stand on it')


def main():
    root = sys.argv[1]
    for name in sys.argv[2:]:
        d = os.path.join(root, name)
        with open(os.path.join(d, 'expected.json')) as f:
            exp = json.load(f)
        print(f'\n\u25b8 {name}, read back independently')
        if exp['gerbers']:
            check_gerbers(d, exp)
        else:
            print('  - no Gerber package: the Studio refused to export this board')
        check_pnp(d, exp)
        check_stl(d, exp)
        if exp['step']:
            check_step(d, exp)
    print(f'\nP18 fabrication files, independent readers: {total - failed}/{total}')
    sys.exit(0 if failed == 0 else 1)


# scripts/studio-p22-ipc2581-verify.py imports the Gerber checks from this file.
if __name__ == '__main__':
    main()
