#!/usr/bin/env python3
"""P22 IPC-2581 export: the Gerbers another toolchain makes from it, read back.

Run through scripts/studio-p22-ipc2581-verify.mjs. For each board it has the
Gerber and drill files that Diode's `pcbc ipc2581 gerber` wrote from the
Studio's IPC-2581 file, and an expected.json (what the board model says the
copper is):

    studio-p22-ipc2581-verify.py <dir> <board> [<board> ...]

The checks are the ones scripts/studio-p18-fab-verify.py runs on the Studio's
own Gerbers, imported from that file: gerbonara parses every layer, flashes
and holes are compared with the model in number, shape, size and position,
and shapely rebuilds the copper with no knowledge of nets and extracts the
netlist (no short, no open, gaps at least the rule), pour and thermal reliefs
included. Four things differ, because the files are pcbc's and not the
Studio's:

  rounded   pcbc draws a pad with rounded corners (IPC-2581 RectRound) as a
  pads      region: a polygon with three chords to each corner, on a 1 micron
            grid. Each such pad is compared with the model's rounded
            rectangle as a shape: the polygon may not reach outside it, and
            may fall short of it by no more than those chords do. pygerber
            reports a region's extent with the current aperture round it, so
            on a layer with such pads its extents are only required to hold
            gerbonara's and not to exceed them by more than half an aperture.

  strokes   pcbc joins two strokes of one net that continue each other in a
            straight line into one. The copper is the same, the count is not.
            Strokes are therefore compared by total length and by the area
            they cover: the symmetric difference with the model's strokes must
            be under 2e-6 mm2 for each millimetre of stroke, which is what
            rounding to the six decimals of a Gerber file can move an edge.
  plating   pcbc states plating in the X2 file function of each drill file and
            writes no ;TYPE= comment, which is the only place gerbonara looks.
            The file function is read here.
  nets      pcbc writes the net and the pin of every pad, via and stroke as X2
            object attributes (.N, .P), taken from the IPC-2581 file. They are
            compared with the board model pad by pad and net by net. This is
            what notices a pad whose net is wrong when its copper is right.
"""
import importlib.util
import json
import math
import os
import re
import sys

# The P18 checks are loaded from their script; keep Python from leaving a cache beside it.
sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('p18', os.path.join(HERE, 'studio-p18-fab-verify.py'))
p18 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p18)

from gerbonara import ExcellonFile, GerberFile  # noqa: E402
from gerbonara.utils import MM  # noqa: E402
from shapely.geometry import LineString, Point, Polygon, box  # noqa: E402
from shapely.ops import unary_union  # noqa: E402

ok = p18.ok
TOL = p18.TOL
AREA_TOL = 2e-6     # mm2 per mm of stroke: both edges of a stroke moved by the file's last decimal


def covered(strokes):
    """The area round-ended strokes (x1, y1, x2, y2, width) cover."""
    return unary_union([LineString([(s[0], s[1]), (s[2], s[3])]).buffer(s[4] / 2, quad_segs=64) for s in strokes]) if strokes else None


def same_strokes(lines, want):
    """Found strokes against the model's: (same copper?, found length, area of the difference)."""
    found = [(o.x1, o.y1, o.x2, o.y2, o.aperture.diameter) for o in lines]
    length = sum(math.hypot(s[2] - s[0], s[3] - s[1]) for s in found)
    if not found or not want:
        return (not found and not want), length, 0.0
    diff = covered(found).symmetric_difference(covered(want)).area
    return diff < 1e-6 + AREA_TOL * length, length, diff


def rounded_shape(land):
    """The model's rounded rectangle (x, y, kind, w, h, r) as a polygon."""
    x, y, _, w, h, r = land
    return box(x - w / 2 + r, y - h / 2 + r, x + w / 2 - r, y + h / 2 - r).buffer(r, quad_segs=64)


def same_rounded(regions, lands):
    """Each rounded pad of the model is drawn by exactly one region: inside the pad, and short of it only at the corners."""
    used = set()
    for land in lands:
        want = rounded_shape(land)
        hit = [i for i, g in enumerate(regions) if i not in used and g.contains(Point(land[0], land[1]))]
        if len(hit) != 1:
            return False
        used.add(hit[0])
        g = regions[hit[0]]
        # Three chords to a quarter circle leave under 0.04 r2 of it out; the 1 micron grid moves an edge by a micron.
        if not g.within(want.buffer(2e-3)) or want.difference(g).area > 4 * 0.04 * land[5] ** 2 + want.length * 2e-3:
            return False
    return True


def x2_objects(path):
    """Every flash, stroke and region of a Gerber file with the X2 attributes in force when it was drawn."""
    with open(path) as fh:
        text = fh.read()
    scale = 1e-6
    aperture_attrs = {}
    object_attrs = {}
    apertures = {}
    current = None
    x = y = 0.0
    op = None
    region = False
    out = []
    for token in re.findall(r'%[^%]*%|[^*%]+\*', text):
        if token.startswith('%'):
            for cmd in token.strip('%').split('*'):
                cmd = cmd.strip()
                if cmd.startswith('FSLA'):
                    scale = 10.0 ** -int(re.match(r'FSLAX\d(\d)', cmd).group(1))
                elif cmd.startswith('TA'):
                    name, *values = cmd[2:].split(',')
                    aperture_attrs[name] = values
                elif cmd.startswith('TO'):
                    name, *values = cmd[2:].split(',')
                    object_attrs[name] = values
                elif cmd.startswith('TD'):
                    name = cmd[2:]
                    if name:
                        aperture_attrs.pop(name, None)
                        object_attrs.pop(name, None)
                    else:
                        aperture_attrs.clear()
                        object_attrs.clear()
                elif cmd.startswith('ADD'):
                    apertures[int(re.match(r'ADD(\d+)', cmd).group(1))] = dict(aperture_attrs)
            continue
        cmd = token[:-1].strip()
        if cmd == 'G36':
            region = True
            out.append({'kind': 'region', 'attrs': dict(object_attrs), 'pts': []})
            continue
        if cmd == 'G37':
            region = False
            continue
        m = re.fullmatch(r'D(\d+)', cmd)
        if m and int(m.group(1)) >= 10:
            current = int(m.group(1))
            continue
        m = re.fullmatch(r'(?:G0?[123])?(?:X(-?\d+))?(?:Y(-?\d+))?(?:I-?\d+)?(?:J-?\d+)?(?:D0?([123]))?', cmd)
        if not m or not (m.group(1) or m.group(2) or m.group(3)):
            continue
        nx = int(m.group(1)) * scale if m.group(1) else x
        ny = int(m.group(2)) * scale if m.group(2) else y
        op = int(m.group(3)) if m.group(3) else op
        if region:
            out[-1]['pts'].append((nx, ny))
        else:
            function = apertures.get(current, {}).get('.AperFunction', [])
            if op == 3:
                out.append({'kind': 'flash', 'x': nx, 'y': ny, 'function': function, 'attrs': dict(object_attrs)})
            elif op == 1:
                out.append({'kind': 'stroke', 'x1': x, 'y1': y, 'x2': nx, 'y2': ny, 'function': function, 'attrs': dict(object_attrs)})
        x, y = nx, ny
    return out


def net_of(o):
    """The net an object is on; None for copper on no net."""
    n = (o['attrs'].get('.N') or [''])[0]
    return None if n in ('', 'N/C') else n


def check_nets(exp, side, path):
    """Net and pin of each pad, net of each via, and track length per net, from pcbc's X2 attributes."""
    want = exp['ipc'][side]
    objects = x2_objects(path)
    flashes = [o for o in objects if o['kind'] == 'flash']
    # A pad drawn as a region is where its outline's middle is.
    for o in objects:
        if o['kind'] == 'region' and o['pts'] and '.P' in o['attrs']:
            xs, ys = [p[0] for p in o['pts']], [p[1] for p in o['pts']]
            flashes.append({'kind': 'flash', 'x': (min(xs) + max(xs)) / 2, 'y': (min(ys) + max(ys)) / 2, 'function': [], 'attrs': o['attrs']})
    at = lambda x, y: [f for f in flashes if abs(f['x'] - x) < TOL and abs(f['y'] - y) < TOL]
    # On an inner layer pcbc marks a through-hole pad as a component pad of its part (.C) on its net, and names no pin (.P).
    inner = any(c['side'] == side and c.get('inner') for c in p18.coppers_of(exp))
    is_pad = (lambda f: 'ComponentPad' in f['function']) if inner else (lambda f: '.P' in f['attrs'])
    wrong = []
    for x, y, ref, num, net in want['pads']:
        hit = [f for f in at(x, y) if (f['attrs'].get('.C', [None])[:1] == [ref] and is_pad(f) if inner else f['attrs'].get('.P', [None, None])[:2] == [ref, num])]
        if len(hit) != 1 or net_of(hit[0]) != net:
            wrong.append(f"{ref} pad {num} ({'no pad found' if len(hit) != 1 else net_of(hit[0])}, model {net})")
    ok(not wrong, f"{side} copper, X2 attributes: {len(want['pads'])} pads, each naming its part, {'' if inner else 'its pin '}and the model's net"
       + (' (pcbc names the part of a through-hole pad on an inner layer, not the pin)' if inner else '')
       + (f": wrong {', '.join(wrong[:3])}" if wrong else ''))
    vias = [f for f in flashes if not is_pad(f)]
    bad = [v for v in want['vias'] if not any(net_of(f) == v[2] for f in at(v[0], v[1]) if not is_pad(f))]
    ok(len(vias) == len(want['vias']) and not bad and all('ViaPad' in f['function'] for f in vias),
       f"{side} copper, X2 attributes: {len(vias)} via pads, each on the model's net (model: {len(want['vias'])})")
    lengths = {}
    for o in objects:
        if o['kind'] == 'stroke':
            lengths[net_of(o)] = lengths.get(net_of(o), 0.0) + math.hypot(o['x2'] - o['x1'], o['y2'] - o['y1'])
    same = set(lengths) == set(want['tracks']) and all(abs(lengths[n] - want['tracks'][n]) < 1e-3 * max(1.0, lengths[n]) for n in lengths)
    ok(same, f"{side} copper, X2 attributes: tracks on {len(lengths)} nets, each net with the model's length of track")


def plating_of(path):
    """'Plated' or 'NonPlated' from a drill file's X2 file function."""
    with open(path) as fh:
        m = re.search(r'TF\.FileFunction,(Plated|NonPlated)\b', fh.read())
    return m.group(1) if m else None


def check_board(d, exp):
    names = exp['names']
    path = lambda key: os.path.join(d, 'gerbers', names[key])
    w, h = exp['size']['w'], exp['size']['h']
    parsed = {}
    coppers = p18.coppers_of(exp)
    for key, function in (*((c['key'], tuple(c['function'])) for c in coppers),
                          ('topMask', ('Soldermask', 'Top')), ('bottomMask', ('Soldermask', 'Bot')),
                          ('topSilk', ('Legend', 'Top')), ('outline', ('Profile', 'NP'))):
        gf = GerberFile.open(path(key))
        parsed[key] = gf
        ok(gf.unit == MM and tuple(gf.file_attrs.get('.FileFunction', ())) == function,
           f"gerbonara parses pcbc's {names[key]}: millimetres, file function {','.join(function)}, {len(gf.objects)} objects")

    for key, side in ((c['key'], c['side']) for c in coppers):
        gf = parsed[key]
        e = exp[side]
        lines = p18.lines_of(gf)
        flashes = p18.flashes_of(gf)
        rounded = [l for l in e['lands'] if l[5] > 0]
        plain = [l[:5] for l in e['lands'] if l[5] == 0] + e['vias']
        poured = (exp.get('pour') or {}).get(side)
        regions = [Polygon(o.outline) for o in p18.regions_of(gf)]
        # On a poured layer the pour's rectangles are regions too; the pads drawn as outlines are the rest.
        rects, regions = p18.split_regions(regions) if poured else ([], regions)
        ok(p18.same_set(flashes, plain) and same_rounded(regions, rounded),
           f"{side} copper: {len(plain) + len(rounded)} pads and vias, each with the model's shape, size and position"
           + (f" ({len(rounded)} of them rounded, drawn as outlines)" if rounded else ''))
        same, length, diff = same_strokes(lines, e['strokes'])
        ok(same and len(lines) <= e['segments'] and abs(length - e['length']) < 1e-3 * max(1, len(lines)),
           f"{side} copper: {len(lines)} strokes, {length:.3f} mm of track, covering what the model's {e['segments']} segments cover ({e['length']:.3f} mm; the two differ by {diff:.1e} mm\u00b2)")
        ok(len(lines) + len(flashes) + (poured['rects'] if poured else 0) + len(rounded) == len(gf.objects) and len(regions) == len(rounded) and len(rects) == (poured['rects'] if poured else 0),
           f"{side} copper holds nothing but flashes and straight strokes" + (f" and the pour's {poured['rects']} regions" if poured else '')
           + (f" and the {len(rounded)} rounded pads" if rounded else ''))
        check_nets(exp, side, path(key))
    for key, side in (('topMask', 'top'), ('bottomMask', 'bottom')):
        gf = parsed[key]
        lands = exp[side]['maskLands']
        rounded = [l for l in lands if l[5] > 0]
        ok(p18.same_set(p18.flashes_of(gf), [l[:5] for l in lands if l[5] == 0]) and not p18.lines_of(gf)
           and same_rounded([Polygon(o.outline) for o in p18.regions_of(gf)], rounded) and len(p18.regions_of(gf)) == len(rounded),
           f"{side} soldermask: {len(lands)} openings, each its pad grown by the expansion; vias covered")
    silk = parsed['topSilk']
    same, length, diff = same_strokes(p18.lines_of(silk), exp['silk']['strokes'])
    ok(same and len(p18.lines_of(silk)) <= exp['silk']['segments'] and p18.same_set(p18.flashes_of(silk), exp['silk']['dots']),
       f"silkscreen: {len(p18.lines_of(silk))} strokes covering what the model's {exp['silk']['segments']} cover (the two differ by {diff:.1e} mm\u00b2), and {len(exp['silk']['dots'])} pin-1 dots")
    (sx0, sy0), (sx1, sy1) = silk.bounding_box(MM)
    ok(sx0 >= 0 and sy0 >= 0 and sx1 <= w and sy1 <= h, 'silkscreen lies inside the outline')
    layers = [c['key'] for c in coppers] + ['topMask', 'bottomMask', 'topSilk', 'outline']
    if exp.get('silkBottom'):
        below = GerberFile.open(path('bottomSilk'))
        parsed['bottomSilk'] = below
        layers.insert(len(layers) - 1, 'bottomSilk')
        ok(below.unit == MM and tuple(below.file_attrs.get('.FileFunction', ())) == ('Legend', 'Bot'),
           f"gerbonara parses pcbc's {names['bottomSilk']}: millimetres, file function Legend,Bot, {len(below.objects)} objects")
        same, length, diff = same_strokes(p18.lines_of(below), exp['silkBottom']['strokes'])
        ok(same and len(p18.lines_of(below)) <= exp['silkBottom']['segments'] and p18.same_set(p18.flashes_of(below), exp['silkBottom']['dots']),
           f"bottom silkscreen: {len(p18.lines_of(below))} strokes covering what the model's {exp['silkBottom']['segments']} cover (the two differ by {diff:.1e} mm\u00b2), and {len(exp['silkBottom']['dots'])} pin-1 dots")
        (bx0, by0), (bx1, by1) = below.bounding_box(MM)
        ok(bx0 >= 0 and by0 >= 0 and bx1 <= w and by1 <= h, 'bottom silkscreen lies inside the outline')
        p18.lettering_check(exp, silk, below)
    # pcbc draws the profile it read: straight edges as strokes and the standard's curve steps as arcs.
    board = p18.outline_check(parsed['outline'], exp)

    pth = ExcellonFile.open(path('plated'))
    # pcbc writes no non-plated drill file for a board that has no mounting hole.
    class NoHoles:
        objects = []
    npth = ExcellonFile.open(path('nonPlated')) if names.get('nonPlated') else NoHoles()
    holes = lambda f: [(o.x, o.y, 'C', o.aperture.diameter, o.aperture.diameter) for o in f.objects]
    ok(p18.same_set(holes(pth), exp['plated']) and plating_of(path('plated')) == 'Plated',
       f"gerbonara parses pcbc's {names['plated']}: {len(pth.objects)} holes at the model's positions and sizes; the file function says plated")
    if names.get('nonPlated'):
        ok(p18.same_set(holes(npth), exp['nonPlated']) and plating_of(path('nonPlated')) == 'NonPlated',
           f"gerbonara parses pcbc's {names['nonPlated']}: {len(npth.objects)} holes at the model's positions and sizes; the file function says non-plated")
    else:
        ok(not exp['nonPlated'], 'pcbc writes no non-plated drill file, and the model has no mounting hole')
    p18.hole_wall_check(board, npth, exp)

    ring = None
    for hl in pth.objects:
        for key in (c['key'] for c in coppers):
            around = [f for f in p18.flashes_of(parsed[key]) if abs(f[0] - hl.x) < TOL and abs(f[1] - hl.y) < TOL]
            r = (min(around[0][3], around[0][4]) - hl.aperture.diameter) / 2 if around else -1
            ring = r if ring is None else min(ring, r)
    ok(ring is None or ring >= 0.15, 'every plated hole is centred in a pad or via on ' + ('both layers' if len(coppers) == 2 else f'all {len(coppers)} copper layers') + ('' if ring is None else f' (smallest annular ring {ring:.3f} mm)'))

    c = p18.copper_check(exp, parsed, pth, board)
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
                p18.pour_check(exp, side, parsed[key], path(key), c['pours'][layer], layer)
    if len(coppers) > 2:
        p18.inner_checks(exp, parsed, pth, c)

    try:
        from pygerber.gerberx3.api.v2 import GerberFile as PyGerber
    except ImportError:
        print('  - pygerber is not installed: second Gerber parser skipped')
        return
    agree = True
    loose = False
    curved = False
    for key in layers:
        info = PyGerber.from_file(path(key)).parse().get_info()
        if not parsed[key].objects:
            continue
        (x0, y0), (x1, y1) = parsed[key].bounding_box(MM)
        # With pads drawn as regions pygerber's extent may run half an aperture past the copper (see the top of this file).
        side = {'topCopper': 'top', 'topMask': 'top', 'bottomCopper': 'bottom', 'bottomMask': 'bottom', **{c['key']: c['side'] for c in coppers}}.get(key)
        outlines = side is not None and any(l[5] > 0 for l in exp[side]['lands'])
        over = max([max(f[3], f[4]) for f in p18.flashes_of(parsed[key])] + [0]) / 2 if outlines else 0
        # And it puts the whole pen, not half of it, round an arc of the outline.
        arcs = p18.arcs_of(parsed[key])
        over = max([over] + [o.aperture.diameter / 2 for o in arcs])
        curved = curved or bool(arcs)
        loose = loose or over > 0
        agree = agree and all(-1e-3 < d < over + 1e-3 for d in (x0 - float(info.min_x_mm), y0 - float(info.min_y_mm), float(info.max_x_mm) - x1, float(info.max_y_mm) - y1))
    ok(agree, f"pygerber parses all {p18.NUMBER.get(len(layers), len(layers))} layers and reports the same extents as gerbonara"
       + (' (within half an aperture on the layers with rounded pads)' if loose and not curved else '')
       + (' (within half a pen on the outline, which has arcs)' if curved else ''))


def main():
    root = sys.argv[1]
    for name in sys.argv[2:]:
        d = os.path.join(root, name)
        with open(os.path.join(d, 'expected.json')) as f:
            exp = json.load(f)
        print(f"\n\u25b8 {name}: the Gerbers pcbc made from the IPC-2581 file, read back independently")
        try:
            check_board(d, exp)
        except Exception as error:  # a file a reader cannot open is a failed check, not a crash
            ok(False, f'the readers could not get through the files: {type(error).__name__}: {error}')
    print(f'\nP22 IPC-2581, Gerbers from pcbc, independent readers: {p18.total - p18.failed}/{p18.total}')
    sys.exit(0 if p18.failed == 0 else 1)


if __name__ == '__main__':
    main()
