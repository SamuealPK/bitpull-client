"""Ready pieces: people, motorcycles, cars, a city street and camera moves, to call instead of writing them.

Metres. Everything stands on z = 0 and faces -Y (forward is -Y); move and turn a piece with its `root` empty.

    street = kit.city(time='night', length=160)
    bike = kit.motorcycle('bike', color='#C8102E')
    boy = kit.person('boy', top='#22262E', helmet='#111318')
    kit.sit_on(boy, bike)
    kit.ride(bike, 1, 48, start=(1.8, 40), speed=(12, 16), rider=boy)
    kit.shot('cam_s1', bike, 'hero', frames=(1, 48), vertical=True)
"""
import math
import random
import bpy
import bmesh
import numpy as np
from mathutils import Matrix, Vector, noise as mnoise

from . import anim, compat, geo

V = Vector


class Piece(dict):
    """What a function here makes: piece['root'] or piece.root, and its other parts by name."""
    __getattr__ = dict.__getitem__


def _hex(c):
    return geo.hexcol(c) if isinstance(c, str) else tuple(c[:3]) + (1,)


_mats = {}


def _mat(key, make):
    """One material for the same look, however many pieces use it."""
    m = _mats.get(key)
    try:
        if m and m.name in bpy.data.materials:
            return m
    except ReferenceError:
        pass
    _mats[key] = m = make()
    return m


def paint(color, rough=0.28, coat=1.0, metal=0.25):
    """Car and motorcycle paint."""
    return _mat(('paint', color, rough), lambda: geo.pbr('paint', _hex(color), rough=rough, metal=metal, coat=coat))


def cloth(color, rough=0.82, bump=0.35, scale=900):
    return _mat(('cloth', color, rough), lambda: geo.pbr('cloth', _hex(color), rough=rough, rough_var=.08, color_var=.22, var_scale=7, bump=bump, bump_scale=scale))


def leather(color):
    return _mat(('leather', color), lambda: geo.pbr('leather', _hex(color), rough=.42, rough_var=.14, color_var=.25, var_scale=9, bump=.45, bump_scale=260))


def rubber():
    return _mat('rubber', lambda: geo.pbr('rubber', _hex('#17181A'), rough=.72, rough_var=.12, bump=.3, bump_scale=120))


def chrome():
    return _mat('chrome', lambda: geo.pbr('chrome', _hex('#C9CDD2'), rough=.12, metal=1, rough_var=.06))


def dark_metal():
    return _mat('dark_metal', lambda: geo.pbr('dark_metal', _hex('#33363B'), rough=.38, metal=.9, rough_var=.12))


def glass(color='#0B1016'):
    return _mat(('glass', color), lambda: geo.pbr('glass', _hex(color), rough=.05, metal=.1, coat=1))


def skin(color):
    return _mat(('skin', color), lambda: geo.pbr('skin', _hex(color), rough=.46, rough_var=.08, color_var=.10, var_scale=14, subsurface=.25, sss_scale=.012, bump=.12, bump_scale=500))


def glow(color, strength):
    return _mat(('glow', color, strength), lambda: geo.emissive('glow', _hex(color), strength))

# ---------------------------------------------------------------- shapes


def tube(name, points, r, mat, smooth=True, parent=None):
    """A pipe through points (frames, handlebars, exhausts); r is a radius or one per point."""
    cu = bpy.data.curves.new(name, 'CURVE')
    cu.dimensions = '3D'
    cu.bevel_depth = 1.0
    cu.bevel_resolution = 4
    cu.use_fill_caps = True
    sp = cu.splines.new('NURBS' if smooth and len(points) > 2 else 'POLY')
    sp.points.add(len(points) - 1)
    for i, p in enumerate(points):
        sp.points[i].co = (*p, 1)
        sp.points[i].radius = r[i] if isinstance(r, (list, tuple)) else r
    if sp.type == 'NURBS':
        sp.order_u = 3
        sp.use_endpoint_u = True
        sp.resolution_u = 8
    cu.materials.append(mat)
    o = geo.link_obj(bpy.data.objects.new(name, cu))
    o.parent = parent
    return o


def _cone_bm(bm, a, b, ra, rb, seg=20):
    """A limb: two balls and the cone between them."""
    a, b = V(a), V(b)
    for p, r in ((a, ra), (b, rb)):
        bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=seg // 2, radius=r, matrix=Matrix.Translation(p))
    d = b - a
    if d.length > 1e-5:
        m = Matrix.Translation((a + b) / 2) @ d.to_track_quat('Z', 'Y').to_matrix().to_4x4()
        bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=ra, radius2=rb, depth=d.length, matrix=m)


def _ball(bm, c, r, rot=None):
    m = Matrix.Translation(V(c)) @ (rot or Matrix.Identity(4)) @ Matrix.Diagonal((*r, 1))
    bmesh.ops.create_uvsphere(bm, u_segments=24, v_segments=14, radius=1, matrix=m)


def melt(name, bm, mat, voxel=.012, smooth=6):
    """Many overlapping shapes melted into one clean organic skin (clothes, bodies, animals)."""
    o = geo.bm_to_obj(name, bm, mat)
    r = o.modifiers.new('melt', 'REMESH')
    r.mode, r.voxel_size = 'VOXEL', voxel
    s = o.modifiers.new('smooth', 'SMOOTH')
    s.factor, s.iterations = .5, smooth
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
    old = o.data
    o.modifiers.clear()
    o.data = me
    bpy.data.meshes.remove(old)
    me.shade_smooth()
    return o


def _box(name, size, loc, mat, r=.01, rot=(0, 0, 0), parent=None):
    o = geo.rounded_box(name, size, min(r, min(size) * .49), mat, segments=3)
    o.location, o.rotation_euler, o.parent = loc, rot, parent
    return o


def _cyl(name, r, h, loc, mat, axis='X', parent=None, verts=40, bevel=.004):
    o = geo.cylinder(name, r, h, mat, verts=verts)
    o.location, o.parent = loc, parent
    o.rotation_euler = {'X': (0, math.pi / 2, 0), 'Y': (math.pi / 2, 0, 0), 'Z': (0, 0, 0)}[axis]
    if bevel:
        b = o.modifiers.new('bevel', 'BEVEL')
        b.width, b.segments, b.limit_method = bevel, 2, 'ANGLE'
    return o


def _join(name, objs, parent=None):
    """Several still parts as one object (fewer to handle, faster to render)."""
    dg = bpy.context.evaluated_depsgraph_get()
    bm = bmesh.new()
    mats = []
    for o in objs:
        me = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
        me.transform(o.matrix_world)
        index = []
        for m in me.materials:
            if m not in mats:
                mats.append(m)
            index.append(mats.index(m))
        first = len(bm.faces)
        bm.from_mesh(me)
        bm.faces.ensure_lookup_table()
        for f in bm.faces[first:]:
            f.material_index = index[f.material_index] if index else 0
        bpy.data.meshes.remove(me)
    for o in objs:
        bpy.data.objects.remove(o, do_unlink=True)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    o = geo.link_obj(bpy.data.objects.new(name, me))
    o.parent = parent
    return o

# ---------------------------------------------------------------- sculpted shapes, all their points at once (fast)


class _P:
    """Points as arrays: p.x, p.y, p.z."""
    def __init__(self, a):
        self.a, self.x, self.y, self.z = a, a[:, 0], a[:, 1], a[:, 2]


def _ell(p, c, r):
    r = np.array(r)
    q = p.a - np.array(c)
    k0 = np.linalg.norm(q / r, axis=1)
    return k0 * (k0 - 1) / np.maximum(np.linalg.norm(q / r ** 2, axis=1), 1e-9)


def _sph(p, c, r):
    return np.linalg.norm(p.a - np.array(c), axis=1) - r


def _bx(p, c, half, r=0.0):
    """Rounded box; its half sizes and centre may change along the shape (arrays)."""
    q = np.stack([np.abs(a - b) - h + r for a, b, h in zip((p.x, p.y, p.z), c, half)], axis=1)
    return np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(axis=1), 0) - r


def _cap(p, a, b, r):
    a, b = np.array(a, float), np.array(b, float)
    pa, ba = p.a - a, b - a
    h = np.clip(pa @ ba / max(ba @ ba, 1e-12), 0, 1)
    return np.linalg.norm(pa - h[:, None] * ba, axis=1) - r


def _smin(a, b, k):
    h = np.clip(.5 + .5 * (b - a) / k, 0, 1)
    return b * (1 - h) + a * h - k * h * (1 - h)


def _smax(a, b, k):
    return -_smin(-a, -b, k)


def sculpt(name, sdf, center, radius, level=26, iters=24, mat=None):
    """geo.sdf_mesh for a function of arrays: a hundred times faster."""
    bm = geo.quad_sphere_bm(level)
    P = np.array([v.co for v in bm.verts]) * np.array(radius) + np.array(center)
    E = np.array([(e.verts[0].index, e.verts[1].index) for e in bm.edges])
    deg = np.bincount(E.ravel(), minlength=len(P))[:, None]
    e = 1e-4
    for it in range(iters):
        g = np.stack([(sdf(_P(P + d)) - sdf(_P(P - d))) / (2 * e) for d in np.eye(3) * e], axis=1)
        gl = np.maximum((g * g).sum(1), 1e-9)[:, None]
        P -= g * np.clip(sdf(_P(P))[:, None] / gl, -.03, .03)
        if it < iters - 3:
            s = np.zeros_like(P)
            np.add.at(s, E[:, 0], P[E[:, 1]])
            np.add.at(s, E[:, 1], P[E[:, 0]])
            d = s / deg - P
            P += .5 * (d - g * ((d * g).sum(1)[:, None] / gl))
    for v, p in zip(bm.verts, P):
        v.co = p
    return geo.bm_to_obj(name, bm, mat, smooth=True)


def _loft(bm, rings, seg=36):
    """A closed body through ellipses (z, half width, half depth, y): torsos, coats."""
    rows = []
    for z, w, d, y in rings:
        rows.append([bm.verts.new((w * math.copysign(abs(math.cos(a)) ** .86, math.cos(a)), y + d * math.sin(a), z)) for a in (math.tau * i / seg for i in range(seg))])
    for a, b in zip(rows, rows[1:]):
        for i in range(seg):
            bm.faces.new((a[i], a[(i + 1) % seg], b[(i + 1) % seg], b[i]))
    bm.faces.new(list(reversed(rows[0])))
    bm.faces.new(rows[-1])


def _creases(o, spots, amount, seed=0):
    """Folds of the cloth, near the joints where it really bends."""
    for v in o.data.vertices:
        near = sum(math.exp(-((v.co - V(c)).length / r) ** 2) for c, r in spots)
        q = v.co
        n = 1 - 2 * abs(mnoise.noise(V((q.x * 9 + q.z * 7, q.y * 9, q.z * 17 - q.x * 8)) + V((seed * 5.1, 0, 0))))
        v.co += v.normal * amount * (min(1, near) * n + .18 * n)

# ---------------------------------------------------------------- people

SKINS = {'light': '#E8B796', 'medium': '#C98D65', 'tan': '#A86F48', 'dark': '#6B4129', 'deep': '#472A1B'}


def _skeleton(k):
    """Rest joints of an adult of 1.76 m, scaled by k."""
    J = {'hips': (0, .005, .96), 'waist': (0, 0, 1.10), 'chest': (0, .005, 1.29), 'neck': (0, .012, 1.485), 'head': (0, 0, 1.56)}
    for s, x in (('l', 1), ('r', -1)):
        J.update({f'shoulder_{s}': (.168 * x, .012, 1.405), f'elbow_{s}': (.365 * x, .03, 1.225), f'wrist_{s}': (.535 * x, -.005, 1.035), f'hand_{s}': (.595 * x, -.02, .965),
                  f'hip_{s}': (.092 * x, .005, .93), f'knee_{s}': (.103 * x, -.012, .505), f'ankle_{s}': (.108 * x, .015, .095), f'toe_{s}': (.118 * x, -.15, .035)})
    return {n: V(p) * k for n, p in J.items()}


def _weights(o, bones, power=5.0):
    """Skin weights from the distance to each bone: smooth at the joints, no manual painting."""
    groups = {b: o.vertex_groups.new(name=b) for b in bones}
    for v in o.data.vertices:
        w = {}
        for b, (a, c, r) in bones.items():
            if (b.endswith('_l') and v.co.x < -.004) or (b.endswith('_r') and v.co.x > .004):
                continue
            d = c - a
            h = min(1, max(0, (v.co - a).dot(d) / max(d.length_squared, 1e-9)))
            w[b] = 1 / max(.004, (v.co - a - d * h).length / r) ** power
        top = sorted(w.items(), key=lambda x: -x[1])[:3]
        total = sum(x for _, x in top) or 1
        for b, x in top:
            if x / total > .02:
                groups[b].add([v.index], x / total, 'REPLACE')


def _rigid(o, bone):
    o.vertex_groups.new(name=bone).add(range(len(o.data.vertices)), 1.0, 'REPLACE')


def _head(name, k, skin_color, hair, hair_style, eyes, smile, child):
    """A head with a friendly, slightly stylised face. Built around the origin (base of the skull), facing -Y."""
    s = k * (1.0 if not child else 1.0)
    sk = skin(skin_color)
    cheek = .008 if child else .0

    def face(p):
        d = _ell(p, (0, .012, .135), (.080, .098, .100))                      # skull
        d = _smin(d, _ell(p, (0, -.022, .062), (.058 + cheek, .064, .066)), .035)   # jaw
        d = _smin(d, _sph(p, (0, -.072, .020), .017), .028)                   # chin
        for x in (-1, 1):
            d = _smin(d, _ell(p, (.040 * x, -.056, .074), (.024, .022, .022)), .022)   # cheeks
            d = _smax(d, -_ell(p, (.031 * x, -.096, .112), (.021, .016, .014)), .012)  # eye sockets
            d = _smin(d, _cap(p, (.014 * x, -.0825, .1335), (.047 * x, -.073, .1325), .0065), .010)   # brow
        d = _smin(d, _cap(p, (0, -.086, .118), (0, -.105, .085), .0075), .012)   # nose
        d = _smin(d, _sph(p, (0, -.106, .081), .0105), .008)
        for x in (-1, 1):
            d = _smin(d, _sph(p, (.010 * x, -.098, .078), .0068), .006)
        up = .004 * smile
        for x in (-1, 1):   # lips, a little up at the corners
            d = _smin(d, _cap(p, (0, -.0905, .0535), (.020 * x, -.0815, .0535 + up), .0052), .005)
            d = _smin(d, _cap(p, (0, -.0885, .0445), (.017 * x, -.0805, .0475 + up), .0055), .005)
            d = _smax(d, -_cap(p, (0, -.0965, .0493), (.022 * x, -.0855, .0500 + up), .0014), .002)
        return d
    head = sculpt(name + '_head', face, (0, -.01, .10), (.09, .10, .12), level=36, iters=22, mat=sk)
    lip = _mat(('lips', skin_color), lambda: geo.pbr('lips', tuple(a * b for a, b in zip(_hex(skin_color)[:3], (.82, .50, .48))), rough=.38, subsurface=.2, sss_scale=.008))
    head.data.materials.append(lip)
    for f in head.data.polygons:
        c = f.center
        if c.y < -.074 and math.hypot(max(0, abs(c.x) - .013), (c.z - .0493) * 1.15) < .0085:
            f.material_index = 1
    parts = [head]
    white = _mat('eye_white', lambda: geo.pbr('eye_white', _hex('#EDEAE4'), rough=.12, coat=1))
    iris = _mat(('iris', eyes), lambda: geo.pbr('iris', _hex(eyes), rough=.1, coat=1))
    black = _mat('pupil', lambda: geo.pbr('pupil', _hex('#050505'), rough=.05, coat=1))
    for x in (-1, 1):
        e = V((.0315 * x, -.0705, .1105))
        ball = geo.sphere(name + '_eye', .0158, white, level=10)
        ball.data.materials.append(iris)
        ball.data.materials.append(black)
        look = V((-.03 * x, -1, -.02)).normalized()
        ball.data.transform(Matrix.Scale(1, 4))
        for f in ball.data.polygons:
            a = f.center.normalized().angle(look)
            f.material_index = 2 if a < .23 else 1 if a < .50 else 0
        ball.data.transform(Matrix.Translation(e))
        parts.append(ball)
        # The upper lid: half a shell a little larger than the eye.
        bm = geo.quad_sphere_bm(12)
        bmesh.ops.scale(bm, vec=(.0172,) * 3, verts=bm.verts)
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.z < .0068 + v.co.y * .12], context='VERTS')
        bmesh.ops.translate(bm, vec=e, verts=bm.verts)
        parts.append(geo.bm_to_obj(name + '_lid', bm, sk))
        bm = bmesh.new()   # ear
        _ball(bm, (.083 * x, .012, .100), (.010, .019, .029), Matrix.Rotation(-.25 * x, 4, 'Z'))
        _ball(bm, (.080 * x, .006, .083), (.008, .011, .012))
        parts.append(melt(name + '_ear', bm, sk, voxel=.0035, smooth=3))
    hair_mat = _mat(('hair', hair), lambda: geo.pbr('hair', _hex(hair), rough=.62, color_var=.45, var_scale=60, bump=.8, bump_scale=130))
    for x in (-1, 1):   # eyebrows
        b = tube(name + '_brow', [(.015 * x, -.0915, .1375), (.032 * x, -.0895, .1425), (.050 * x, -.077, .1375)], [.0030, .0034, .0014], hair_mat)
        parts.append(b)
    if hair_style != 'none':
        bm = bmesh.new()
        rnd = random.Random(len(name) + 3)
        _ball(bm, (0, .022, .150), (.088, .100, .094))
        for i in range(90):   # locks from the crown, combed to the side
            a = rnd.uniform(0, math.tau)
            z = rnd.uniform(.35, 1)
            n = V((math.cos(a) * math.sqrt(1 - z * z), math.sin(a) * math.sqrt(1 - z * z), z))
            p = V((0, .022, .150)) + V((n.x * .086, n.y * .098, n.z * .093))
            t = (V((.6, -.5, .1)) - n * n.dot(V((.6, -.5, .1)))).normalized() * .034
            _cone_bm(bm, p - t * .4, p + t + n * .005, .0125, .005, 8)
        if hair_style == 'long':
            for i in range(46):
                a = rnd.uniform(-.25, math.pi + .25)
                x, y = math.cos(a) * .084, .022 + math.sin(a) * .088
                _cone_bm(bm, (x, y, .15), (x * 1.12, y * 1.02 + .012, -.06 - rnd.random() * .05), .019, .011, 8)
        elif hair_style == 'bun':
            _ball(bm, (0, .115, .200), (.040, .038, .038))
        h = melt(name + '_hair', bm, hair_mat, voxel=.0055, smooth=2)
        # The face stays free: hair in front of the forehead line is taken away.
        bm = bmesh.new()
        bm.from_mesh(h.data)
        out = [v for v in bm.verts if (v.co.y < -.055 and v.co.z < .168) or (v.co.y < .0 and v.co.z < .118 and hair_style != 'long') or (hair_style != 'long' and v.co.z < .062) or (hair_style == 'long' and v.co.y < -.02 and v.co.z < .150)]
        bmesh.ops.delete(bm, geom=out, context='VERTS')
        bm.to_mesh(h.data)
        bm.free()
        parts.append(h)
    o = _join(name + '_head', parts)
    o.data.transform(Matrix.Scale(s, 4))
    return o


def _helmet(name, k, color, visor):
    """A full-face motorcycle helmet with visor, vents and a stripe."""
    shell = paint(color, rough=.16, metal=0)

    def body(p):
        d = _ell(p, (0, .016, .128), (.124, .142, .136))
        d = _smin(d, _ell(p, (0, -.058, .052), (.092, .098, .062)), .045)   # chin guard
        d = _smin(d, _ell(p, (0, .125, .205), (.055, .05, .018)), .05)       # spoiler
        d = _smax(d, -p.z - .010, .02)
        return d
    sh = sculpt(name + '_shell', body, (0, 0, .11), (.13, .15, .14), level=34, iters=20, mat=shell)
    gl = _mat(('visor', visor), lambda: geo.pbr('visor', _hex(visor), rough=.04, coat=1, metal=.6))
    trim = _mat('trim', lambda: geo.pbr('trim', _hex('#101114'), rough=.5))
    sh.data.materials.append(gl)
    sh.data.materials.append(trim)
    for v in sh.data.vertices:   # the visor sits a little inside, its edge marked
        c = v.co
        q = max(abs(c.z - .122) - .038 + abs(c.x) * .06, c.y + .012)
        if q < 0:
            v.co -= v.normal * .0022
    for f in sh.data.polygons:
        c = f.center
        q = max(abs(c.z - .122) - .038 + abs(c.x) * .06, c.y + .012)
        f.material_index = 1 if q < -.003 else 2 if q < .005 else 0
        if f.material_index == 0 and abs(c.z - .050) < .009 and abs(c.x) < .045 and c.y < -.12:
            f.material_index = 2   # the vent
        if f.material_index == 0 and c.z < .002:
            f.material_index = 2
    parts = [sh]
    for x in (-1, 1):
        parts.append(_cyl(name + '_pivot', .021, .012, (.122 * x, -.012, .122), trim))
    o = _join(name + '_helmet', parts)
    o.data.transform(Matrix.Scale(k, 4))
    return o


def _hand(name, k, side, mat, grip):
    """A hand at the origin (wrist), fingers along -Z, thumb forward: relaxed, or closed around a bar."""
    bm = bmesh.new()
    x = side
    _cone_bm(bm, (0, 0, .012), (0, 0, -.018), .025, .027, 12)
    _ball(bm, (0, -.002, -.048), (.017, .041, .040))
    for i, (y, ln) in enumerate(((-.030, .070), (-.010, .078), (.010, .073), (.029, .058))):
        base = V((0, y, -.078))
        a = 1.35 if grip else .18 + .05 * i
        p, ang = base, a * .55
        for j in range(3):
            step = ln * (.42, .32, .26)[j]
            q = p + V((-x * math.sin(ang), 0, -math.cos(ang))) * step
            _cone_bm(bm, p, q, .0095 - j * .0011, .0088 - j * .0012, 10)
            p, ang = q, ang + a
    t0, t1 = V((-x * .006, -.032, -.030)), V((-x * .022, -.060, -.058))
    t2 = V((-x * .045, -.052, -.076)) if grip else V((-x * .026, -.072, -.086))
    _cone_bm(bm, t0, t1, .0135, .0110, 10)
    _cone_bm(bm, t1, t2, .0108, .0085, 10)
    o = melt(name + '_hand', bm, mat, voxel=.0042, smooth=2)
    o.data.transform(Matrix.Scale(k * 1.04, 4))
    return o


def person(name='person', height=1.76, build=1.0, skin='light', hair='#2A1C14', hair_style='short', eyes='#4B3524',
           top='#2B3A55', bottom='#23272F', shoes='#1B1B1D', leather_top=False, helmet=None, visor='#0D1420',
           gloves=None, backpack=None, smile=1.0, grip=False):
    """A clothed person with a face and a skeleton that follows simple controls.

    hair_style: short, long, bun, none. helmet: a colour. height under 1.4 makes a child (bigger head).
    Controls (empties to move, turn, or animate): root, hips, chest, head, hand_l, hand_r, foot_l, foot_r,
    elbow_l/r and knee_l/r (where the joint points). Hands and feet stay where their control is.
    """
    child = height < 1.4
    k = height / (1.76 if not child else 1.80)
    J = _skeleton(k)
    head_k = k * (1.20 if not child else 1.52)
    b = build
    R = lambda *r: tuple(x * k * b for x in r)
    sk = SKINS.get(skin, skin)
    shirt = leather(top) if leather_top else cloth(top)
    pants, boot = cloth(bottom, rough=.9), leather(shoes)
    parts = []

    # Jacket: torso and sleeves in one skin.
    bm = bmesh.new()
    fit = 1.0 if not child else .92
    _loft(bm, [(z * k, w * k * b * fit, d * k * b, y * k) for z, w, d, y in (
        (.885, .158, .116, .008), (.95, .160, .117, .007), (1.03, .153, .110, .003), (1.11, .149, .107, .0), (1.20, .158, .114, .0), (1.28, .168, .121, -.002),
        (1.345, .172, .118, .004), (1.40, .150, .098, .011), (1.44, .105, .080, .014), (1.485, .068, .066, .013))])
    for s in 'lr':
        _cone_bm(bm, J[f'shoulder_{s}'], J[f'elbow_{s}'], *R(.058, .049))
        _cone_bm(bm, J[f'elbow_{s}'], J[f'wrist_{s}'], *R(.049, .038))
    torso = melt(name + '_top', bm, shirt, voxel=.011 * k, smooth=5)
    _creases(torso, [(J['waist'], .16 * k)] + [(J[f'elbow_{s}'], .10 * k) for s in 'lr'] + [(J[f'shoulder_{s}'] - V((0, 0, .05 * k)), .08 * k) for s in 'lr'], .0065 * k, 1)
    parts.append(torso)
    # Trousers.
    bm = bmesh.new()
    _ball(bm, V((0, .012, .955)) * k, R(.148, .112, .085))
    for s, x in (('l', 1), ('r', -1)):
        _ball(bm, V((.070 * x, .045, .925)) * k, R(.080, .085, .085))
        _cone_bm(bm, J[f'hip_{s}'], J[f'knee_{s}'], *R(.087, .060))
        _cone_bm(bm, J[f'knee_{s}'], J[f'ankle_{s}'] + V((0, 0, .02 * k)), *R(.060, .046))
        _ball(bm, (J[f'knee_{s}'] * .62 + J[f'ankle_{s}'] * .38) + V((0, .022 * k, 0)), R(.050, .052, .10))
    legs = melt(name + '_bottom', bm, pants, voxel=.0115 * k, smooth=5)
    _creases(legs, [(J[f'knee_{s}'], .11 * k) for s in 'lr'] + [(J[f'ankle_{s}'] + V((0, 0, .05 * k)), .09 * k) for s in 'lr'] + [(J['hips'] - V((0, .08 * k, .06 * k)), .12 * k)], .0075 * k, 2)
    parts.append(legs)

    seg = lambda a, c, r: (J[a], J[c], r)
    up = {'hips': (V((0, .005, .90)) * k, V((0, 0, 1.06)) * k, 1.25), 'chest': (V((0, 0, 1.18)) * k, V((0, .012, 1.44)) * k, 1.5)}
    for s in 'lr':
        up[f'upper_arm_{s}'] = seg(f'shoulder_{s}', f'elbow_{s}', .72)
        up[f'forearm_{s}'] = seg(f'elbow_{s}', f'wrist_{s}', .72)
    _weights(torso, up)
    low = {'hips': (V((-.03, .01, .985)) * k, V((.03, .01, .985)) * k, 1.45)}
    for s in 'lr':
        low[f'thigh_{s}'] = seg(f'hip_{s}', f'knee_{s}', 1)
        low[f'shin_{s}'] = seg(f'knee_{s}', f'ankle_{s}', 1)
    _weights(legs, low)

    # Collar and zip: small things that make it a jacket.
    trim = _mat('trim', lambda: geo.pbr('trim', _hex('#101114'), rough=.5))
    zipper = tube(name + '_zip', [V((0, y, z)) * k for y, z in ((-.110 * b, .90), (-.108 * b, 1.03), (-.108 * b, 1.11), (-.115 * b, 1.20), (-.124 * b, 1.28), (-.115 * b, 1.345), (-.070 * b, 1.44), (-.058 * b, 1.475))], .0032 * k, chrome())
    zipper = _join(name + '_zip', [zipper])
    _weights(zipper, {n: up[n] for n in ('hips', 'chest')})
    parts.append(zipper)
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=False, segments=36, radius1=.077 * k * b, radius2=.068 * k * b, depth=.040 * k, matrix=Matrix.Translation(V((0, .012, 1.492)) * k))
    collar = geo.bm_to_obj(name + '_collar', bm, shirt)
    so = collar.modifiers.new('thick', 'SOLIDIFY')
    so.thickness = .009 * k
    _rigid(collar, 'chest')
    parts.append(collar)

    # Neck, head, helmet.
    bm = bmesh.new()
    _cone_bm(bm, V((0, .016, 1.44)) * k, V((0, .004, 1.60)) * k, *R(.056, .053))
    neck = melt(name + '_neck', bm, globals()['skin'](sk), voxel=.008 * k, smooth=3)
    _weights(neck, {'chest': (V((0, .01, 1.40)) * k, V((0, .01, 1.47)) * k, 1), 'head': (V((0, 0, 1.56)) * k, V((0, 0, 1.70)) * k, 1)})
    parts.append(neck)
    hd = _head(name, head_k, sk, hair, hair_style if not helmet else 'none', eyes, smile, child)
    hd.data.transform(Matrix.Translation(J['head']))
    _rigid(hd, 'head')
    parts.append(hd)
    if helmet:
        hl = _helmet(name, head_k, helmet, visor)
        hl.data.transform(Matrix.Translation(J['head'] + V((0, 0, -.006 * k))))
        _rigid(hl, 'head')
        parts.append(hl)
    # Hands and shoes.
    glove = leather(gloves) if gloves else (leather('#17181B') if helmet else globals()['skin'](sk))
    for s, x in (('l', 1), ('r', -1)):
        h = _hand(name + '_' + s, k * (1.0 if not child else 1.12), x, glove, grip or bool(helmet))
        d = (J[f'hand_{s}'] - J[f'wrist_{s}']).normalized()
        h.data.transform(Matrix.Translation(J[f'wrist_{s}']) @ V((0, 0, -1)).rotation_difference(d).to_matrix().to_4x4())
        _rigid(h, f'hand_{s}')
        parts.append(h)
        bm = bmesh.new()
        a, t = J[f'ankle_{s}'], J[f'toe_{s}']
        _cone_bm(bm, a + V((0, 0, .075 * k)), a, .050 * k, .047 * k, 16)
        _cone_bm(bm, V((a.x, a.y + .022 * k, .045 * k)), V((t.x, t.y + .045 * k, .045 * k)), .042 * k, .043 * k, 16)
        _ball(bm, (t.x, t.y + .025 * k, .038 * k), (.046 * k, .055 * k, .034 * k))
        bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, .012 * k), plane_no=(0, 0, -1), clear_outer=True)
        bmesh.ops.holes_fill(bm, edges=[e for e in bm.edges if e.is_boundary])
        shoe = melt(f'{name}_shoe_{s}', bm, boot, voxel=.0065 * k, smooth=3)
        sole = _mat('sole', lambda: geo.pbr('sole', _hex('#2A2A2C'), rough=.8))
        shoe.data.materials.append(sole)
        for f in shoe.data.polygons:
            if f.center.z < .026 * k:
                f.material_index = 1
        _rigid(shoe, f'foot_{s}')
        parts.append(shoe)
    if backpack:
        bm = bmesh.new()
        _ball(bm, V((0, .165, 1.24)) * k, (.135 * k, .072 * k, .19 * k))
        _ball(bm, V((0, .205, 1.17)) * k, (.10 * k, .055 * k, .10 * k))
        for x in (-1, 1):
            _cone_bm(bm, V((.085 * x, .12, 1.40)) * k, V((.105 * x, -.095, 1.36)) * k, .018 * k, .018 * k, 10)
            _cone_bm(bm, V((.105 * x, -.095, 1.36)) * k, V((.125 * x, .10, 1.12)) * k, .018 * k, .014 * k, 10)
        bp = melt(name + '_backpack', bm, cloth(backpack), voxel=.009 * k, smooth=3)
        _rigid(bp, 'chest')
        parts.append(bp)

    p = _rig(name, J, k, parts)
    p.update(height=height, k=k)
    if child:
        p['height'] = height
    return p


def _rig(name, J, k, parts):
    """The skeleton and its controls. The armature never moves by itself: controls carry the world's positions."""
    arm = bpy.data.armatures.new(name + '_rig')
    ao = geo.link_obj(bpy.data.objects.new(name + '_rig', arm))
    ao.hide_render = True
    bpy.context.view_layer.objects.active = ao
    bpy.ops.object.mode_set(mode='EDIT')

    def bone(n, a, c, parent=None):
        e = arm.edit_bones.new(n)
        e.head, e.tail = a, c
        e.parent = arm.edit_bones.get(parent) if parent else None
        return e
    bone('hips', J['hips'], J['waist'])
    bone('chest', J['waist'], J['neck'])
    bone('head', J['head'], J['head'] + V((0, 0, .2 * k)))
    for s in 'lr':
        bone(f'upper_arm_{s}', J[f'shoulder_{s}'], J[f'elbow_{s}'], 'chest')
        bone(f'forearm_{s}', J[f'elbow_{s}'], J[f'wrist_{s}'], f'upper_arm_{s}').use_connect = True
        bone(f'hand_{s}', J[f'wrist_{s}'], J[f'hand_{s}'])
        bone(f'thigh_{s}', J[f'hip_{s}'], J[f'knee_{s}'], 'hips')
        bone(f'shin_{s}', J[f'knee_{s}'], J[f'ankle_{s}'], f'thigh_{s}').use_connect = True
        bone(f'foot_{s}', J[f'ankle_{s}'], J[f'toe_{s}'])
    bpy.ops.object.mode_set(mode='OBJECT')

    root = geo.empty(name, size=.3)
    C = Piece(root=root, rig=ao, parts=parts, name=name, joints=J)

    def ctrl(n, at, parent):
        e = geo.empty(f'{name}_{n}', size=.06)
        e.parent = parent
        e.location = at - (parent['rest'] and V(parent['rest']) if 'rest' in parent else V())
        e['rest'] = tuple(at)
        C[n] = e
        return e
    hips = ctrl('hips', J['hips'], root)
    chest = ctrl('chest', J['waist'], hips)
    ctrl('head', J['neck'], chest)
    for s, x in (('l', 1), ('r', -1)):
        ctrl(f'hand_{s}', J[f'wrist_{s}'], root)
        ctrl(f'foot_{s}', J[f'ankle_{s}'], root)
        ctrl(f'elbow_{s}', J[f'elbow_{s}'] + V((.10 * x, .45, -.10)) * k, chest)
        ctrl(f'knee_{s}', J[f'knee_{s}'] + V((.03 * x, -.6, 0)) * k, hips)
    bpy.context.view_layer.update()
    pb = ao.pose.bones
    for n in ['hips', 'chest', 'head'] + [f'{q}_{s}' for q in ('hand', 'foot') for s in 'lr']:
        c = pb[n].constraints.new('CHILD_OF')
        c.target = C[n]
        c.inverse_matrix = C[n].matrix_world.inverted()
    for lower, goal, pole in (('forearm', 'hand', 'elbow'), ('shin', 'foot', 'knee')):
        for s in 'lr':
            c = pb[f'{lower}_{s}'].constraints.new('IK')
            c.chain_count = 2
            c.target, c.pole_target = C[f'{goal}_{s}'], C[f'{pole}_{s}']
            c.use_stretch = False
            first = arm.bones[('upper_arm_' if lower == 'forearm' else 'thigh_') + s]
            c.pole_angle = _pole_angle(first, arm.bones[f'{lower}_{s}'], C[f'{pole}_{s}'].matrix_world.translation)
    for o in parts:
        m = o.modifiers.new('rig', 'ARMATURE')
        m.object = ao
        if o.modifiers[0].type == 'SOLIDIFY':
            o.modifiers.move(1, 0)
    return C


def _pole_angle(first, last, pole):
    """The angle that keeps the rest pose as it is (Blender measures it from the first bone's X axis)."""
    a, tip = first.head_local, last.tail_local
    n = (tip - a).cross(pole - a)
    proj = n.cross(first.tail_local - a)
    x = first.x_axis if hasattr(first, 'x_axis') else first.matrix_local.to_3x3().col[0]
    ang = x.angle(proj)
    return -ang if x.cross(proj).angle(first.tail_local - a) < 1 else ang


def put(ctrl, world, turn=None):
    """Moves a control to a place in the world (turn: degrees x, y, z)."""
    bpy.context.view_layer.update()
    pm = ctrl.parent.matrix_world if ctrl.parent else Matrix.Identity(4)
    ctrl.location = pm.inverted() @ V(world)
    if turn is not None:
        ctrl.rotation_euler = [math.radians(a) for a in turn]
    return ctrl


def stand(p, at=(0, 0, 0), turn=0, arms='relaxed'):
    """A natural standing pose. arms: relaxed, hips, wave, crossed."""
    k = p.k
    p.root.location, p.root.rotation_euler = at, (0, 0, math.radians(turn))
    for s, x in (('l', 1), ('r', -1)):
        h, e = p[f'hand_{s}'], p[f'elbow_{s}']
        rest = V(h['rest'])
        spot, rot = V((.225 * x, -.035, .915)) * k, (0, 36 * x, 0)
        if arms == 'hips':
            spot, rot = V((.17 * x, -.06, 1.02)) * k, (0, 100 * x, 0)
            e.location = V((.75 * x, .15, .12)) * k
        elif arms == 'wave' and s == 'r':
            spot, rot = V((-.40, -.12, 1.66)) * k, (0, 140, 0)
            e.location = V((-.7, 0, -.1)) * k
        elif arms == 'crossed':
            spot, rot = V((-.07 * x, -.20, 1.22 + .03 * x)) * k, (0, 118 * x, 10 * x)
            e.location = V((.4 * x, -.1, -.25)) * k
        h.location, h.rotation_euler = spot, [math.radians(a) for a in rot]
        assert rest is not None
    p.foot_l.rotation_euler, p.foot_r.rotation_euler = (0, 0, .16), (0, 0, -.16)
    return p


def walk(p, first, last, start=(0, 0), speed=1.35, turn=0, run=False):
    """Walks (or runs) straight ahead from `start`: planted feet, swinging arms, hips and head alive."""
    k = p.k
    scene = bpy.context.scene
    fps = scene.render.fps
    speed = speed if not run else max(speed, 3.0)
    step = (.74 if not run else 1.25) * k * max(.6, min(1.3, speed / (1.35 if not run else 3.4)))
    ang = math.radians(turn)
    p.root.rotation_euler = (0, 0, ang)
    fwd = V((math.sin(ang), -math.cos(ang), 0))
    rest = {s: V(p[f'foot_{s}']['rest']) for s in 'lr'}

    def pose(f):
        d = (f - first) / fps * speed
        p.root.location = V((*start, 0)) + fwd * d
        ph = d / (2 * step)
        for s, off in (('l', 0), ('r', .5)):
            u = (ph + off) % 1
            hold = .60 if not run else .36
            if u < hold:   # on the ground: it stays where it landed
                y, z, pitch = step * (hold * 2 * (u / hold - .5)), 0, (-14 * (1 - u / .12) if u < .12 else 32 * max(0, u / hold - .72) / .28)
            else:
                w = (u - hold) / (1 - hold)
                y, z, pitch = step * hold * 2 * (.5 - anim.smooth(w)), (.10 if not run else .26) * k * math.sin(math.pi * w), 32 * (1 - w) - 14 * w
            t = p[f'foot_{s}']
            t.location = rest[s] + V((0, y, z + (.045 * k * max(0, pitch) / 32 if u < hold else .03 * k)))
            t.rotation_euler = (math.radians(pitch), 0, 0)
            a = math.sin(math.tau * (ph + off) + .5)
            x = 1 if s == 'l' else -1
            h = p[f'hand_{s}']
            if run:
                h.location = V((.22 * x, -.18 + .24 * a, 1.12 - .13 * a)) * k
                h.rotation_euler = (math.radians(-80), math.radians(30 * x), 0)
            else:
                h.location = V((.25 * x, -.04 + .19 * a, .955 + .035 * abs(a))) * k
                h.rotation_euler = (math.radians(20 * a), math.radians(36 * x), 0)
        bob = math.cos(2 * math.tau * ph)
        p.hips.location = V(p.hips['rest']) + V((.014 * math.sin(math.tau * ph), 0, (-.022 if not run else -.055) - (.016 if not run else .035) * bob)) * k
        p.hips.rotation_euler = (0, 0, .09 * math.sin(math.tau * ph))
        p.chest.rotation_euler = (.05 if not run else .20, 0, -.16 * math.sin(math.tau * ph))
        p.head.rotation_euler = (-.03 if not run else -.14, 0, .08 * math.sin(math.tau * ph))
    ctrls = [p[n] for n in ('root', 'hips', 'chest', 'head', 'hand_l', 'hand_r', 'foot_l', 'foot_r')]
    anim.bake(ctrls, range(first, last + 1), pose)
    return p

# ---------------------------------------------------------------- motorcycle


def _wheel(name, r, width, parent, front):
    """Tyre with tread, rim, spokes, hub, brake disc; turns around X."""
    piv = geo.empty(name, size=.1)
    piv.parent = parent
    seg, prof = 96, 18
    vs, fs = [], []
    for i in range(seg):
        a = math.tau * i / seg
        for j in range(prof):
            t = math.pi * (j / (prof - 1) - .5) * 1.25
            rad = r - width * .48 + math.cos(t) * width * .48
            if abs(t) < .9 and (i + j // 2) % 6 == 0:
                rad -= .004   # tread
            x = math.sin(t) * width * .55
            vs.append((x, math.sin(a) * rad, math.cos(a) * rad))
    for i in range(seg):
        for j in range(prof - 1):
            a, b2 = i * prof + j, ((i + 1) % seg) * prof + j
            fs.append((a, b2, b2 + 1, a + 1))
    parts = [geo.mesh_obj(name + '_tyre', vs, fs, rubber(), smooth=True)]
    alloy = dark_metal()

    def ring(rad, w, th, mat):
        vv, ff = [], []
        for i in range(72):
            a = math.tau * i / 72
            for x, q in ((-w / 2, 0), (w / 2, 0), (w / 2, -th), (-w / 2, -th)):
                vv.append((x, math.sin(a) * (rad + q), math.cos(a) * (rad + q)))
        for i in range(72):
            for j in range(4):
                a, b2, n = i * 4, ((i + 1) % 72) * 4, (j + 1) % 4
                ff.append((a + j, b2 + j, b2 + n, a + n))
        o = geo.mesh_obj(name + '_ring', vv, ff, mat)
        compat.shade_smooth(o.data, sharp_angle_deg=40)
        return o
    rim = r - width * .80
    parts.append(ring(rim, width * .72, .022, alloy))
    for i in range(5):
        a = math.tau * i / 5
        for d in (-.10, .10):
            parts.append(tube(name + '_spoke', [(0, math.sin(a) * .035, math.cos(a) * .035), (0, math.sin(a + d) * (rim - .01), math.cos(a + d) * (rim - .01))], [.014, .009], alloy, smooth=False))
    parts.append(_cyl(name + '_hub', .040, width * .95, (0, 0, 0), alloy))
    for x in ((-1, 1) if front else (1,)):
        disc = ring(.148, .005, .045, chrome())
        disc.data.transform(Matrix.Translation((x * width * .46, 0, 0)))
        parts.append(disc)
        for i in range(6):
            a = math.tau * i / 6
            parts.append(tube(name + '_arm', [(x * width * .42, math.sin(a) * .03, math.cos(a) * .03), (x * width * .46, math.sin(a + .3) * .108, math.cos(a + .3) * .108)], .005, alloy, smooth=False))
    bpy.context.view_layer.update()
    _join(name + '_mesh', parts, parent=piv)
    return piv


def motorcycle(name='motorcycle', color='#C8102E', lights=True, beam=250.0):
    """A naked road motorcycle. Parts: root, lean (tilts it in curves), steer, wheel_f, wheel_r, grip_l/r, peg_l/r, seat."""
    root = geo.empty(name, size=.4)
    lean = geo.empty(name + '_lean', size=.2)
    lean.parent = root
    P = Piece(root=root, lean=lean, name=name, radius=.315)
    body, dark, ch = paint(color), dark_metal(), chrome()
    black = _mat('trim', lambda: geo.pbr('trim', _hex('#101114'), rough=.5))
    R = .315
    fy, ry = -.72, .70
    P['wheel_r'] = _wheel(name + '_wheel_r', R, .175, lean, False)
    P.wheel_r.location = (0, ry, R)
    steer = geo.empty(name + '_steer', size=.15)
    steer.parent = lean
    P['steer'] = steer
    P['wheel_f'] = _wheel(name + '_wheel_f', R, .125, steer, True)
    P.wheel_f.location = (0, fy, R)
    still, front = [], []

    # Tank: wide at the knees in front, narrow at the seat.
    def tank(p):
        t = np.clip((p.y + .36) / .46, 0, 1)
        w = .158 - .060 * t
        d = _ell(p, (0, -.155, .845), (.158, .275, .125)) + (.158 - w) * .9
        d = _smin(d, _bx(p, (0, -.13, .800), (w * .80, .20, .055), .045), .05)
        for x in (-1, 1):   # hollow for the knees
            d = _smax(d, -_ell(p, (.205 * x, .035, .800), (.085, .15, .10)), .03)
        return d
    still.append(sculpt(name + '_tank', tank, (0, -.14, .82), (.13, .26, .11), level=26, iters=16, mat=body))
    still.append(_cyl(name + '_cap', .034, .012, (0, -.21, .970), ch, axis='Z'))

    def seat(p):
        d = _bx(p, (0, .235, .812), (.112, .20, .034), .034)
        d = _smin(d, _bx(p, (0, .52, .868), (.092, .15, .032), .032), .055)
        return _smax(d, -_ell(p, (0, .22, .895), (.20, .17, .055)), .03)
    still.append(sculpt(name + '_seat', seat, (0, .36, .828), (.10, .32, .04), level=26, iters=22, mat=leather('#141416')))

    def tail(p):
        d = _ell(p, (0, .57, .812), (.090, .235, .050))
        return _smin(d, _ell(p, (0, .73, .850), (.055, .105, .030)), .05)
    still.append(sculpt(name + '_tail', tail, (0, .60, .82), (.08, .22, .045), level=20, iters=16, mat=body))
    for x in (-1, 1):   # side panels and radiator wings
        o = sculpt(name + '_wing', lambda p, x=x: _smax(_ell(p, (.118 * x, -.330, .745), (.036, .135, .075)), -_ell(p, (.235 * x, -.27, .64), (.09, .13, .09)), .02), (.122 * x, -.35, .755), (.028, .11, .05), level=14, iters=14, mat=body)
        still.append(o)
        still.append(_box(name + '_side', (.030, .22, .11), (.098 * x, .25, .715), black, r=.014, rot=(.12, 0, 0)))
        # Frame.
        still.append(tube(name + '_frame', [(.045 * x, -.44, .86), (.125 * x, -.28, .73), (.135 * x, .06, .62), (.115 * x, .24, .47)], .021, dark))
        still.append(tube(name + '_cradle', [(.045 * x, -.43, .80), (.095 * x, -.37, .55), (.115 * x, -.22, .27), (.12 * x, .12, .24), (.115 * x, .25, .45)], .015, dark))
        still.append(tube(name + '_rail', [(.085 * x, .10, .70), (.080 * x, .38, .76), (.050 * x, .72, .82)], .012, dark, smooth=False))
        still.append(tube(name + '_swing', [(.105 * x, .24, .44), (.110 * x, .42, .36), (.108 * x, ry, R)], [.030, .028, .020], dark, smooth=False))
        still.append(_cyl(name + '_peg', .013, .115, (.205 * x, .235, .365), black))
        still.append(tube(name + '_peg_arm', [(.12 * x, .27, .46), (.155 * x, .235, .365)], .010, dark, smooth=False))
        e = geo.empty(f'{name}_peg_{"l" if x > 0 else "r"}', (.215 * x, .235, .382), lean)
        P[f'peg_{"l" if x > 0 else "r"}'] = e
    # Engine: case, four barrels with fins, covers, radiator.
    still.append(_box(name + '_case', (.250, .40, .215), (0, .00, .385), dark, r=.045))
    still.append(_box(name + '_sump', (.17, .28, .09), (0, -.05, .265), dark, r=.03))
    still.append(_box(name + '_barrel', (.285, .165, .20), (0, -.155, .560), dark, r=.02, rot=(.30, 0, 0)))
    for i in range(7):
        still.append(_box(name + '_fin', (.318, .200, .006), (0, -.128 - i * .008, .480 + i * .026), ch if i % 2 else dark, r=.002, rot=(.30, 0, 0)))
    still.append(_box(name + '_head', (.325, .165, .075), (0, -.205, .680), dark, r=.024, rot=(.30, 0, 0)))
    for x in (-1, 1):
        still.append(_cyl(name + '_clutch', .088, .040, (.140 * x, .055, .385), ch if x < 0 else dark, bevel=.012))
        still.append(_cyl(name + '_cover', .055, .030, (.142 * x, -.115, .360), dark, bevel=.010))
    still.append(_box(name + '_radiator', (.285, .032, .215), (0, -.375, .565), black, r=.008, rot=(.18, 0, 0)))
    # Exhaust: four pipes to one silencer on the right.
    for i, x in enumerate((-.105, -.035, .035, .105)):
        still.append(tube(name + '_pipe', [(x, -.255, .640), (x, -.365, .565), (x * .9, -.375, .36), (x * .6 - .03, -.245, .205), (-.05, .06, .190)], .0185, ch))
    still.append(tube(name + '_link', [(-.05, .04, .190), (-.09, .20, .205), (-.165, .34, .300)], .026, ch))
    still.append(tube(name + '_muffler', [(-.165, .32, .290), (-.178, .40, .335), (-.192, .72, .470)], [.030, .052, .046], ch, smooth=False))
    still.append(_cyl(name + '_tip', .030, .03, (-.193, .735, .476), black, axis='Y'))
    # Chain, shock, number plate, rear lamp.
    still.append(tube(name + '_chain', [(.125, .16, .405), (.118, ry, R + .085)], .007, dark, smooth=False))
    still.append(tube(name + '_chain', [(.125, .16, .345), (.118, ry, R - .085)], .007, dark, smooth=False))
    still.append(tube(name + '_shock', [(0, .30, .66), (0, .40, .42)], .030, _mat('spring', lambda: geo.pbr('spring', _hex('#D6A21C'), rough=.35, coat=.6)), smooth=False))
    still.append(_box(name + '_guard', (.150, .30, .010), (0, .84, .640), black, r=.004, rot=(-.95, 0, 0)))
    still.append(_box(name + '_plate', (.17, .006, .12), (0, .935, .575), geo.pbr('plate', _hex('#D9DCD8'), rough=.5), r=.003, rot=(.35, 0, 0)))
    still.append(_box(name + '_lamp_r', (.105, .028, .030), (0, .825, .856), glow('#FF1408', 9 if lights else 1.2), r=.012))
    # Front: fork, yokes, headlight, clocks, bars, mirrors, mudguard.
    for x in (-1, 1):
        front.append(tube(name + '_fork', [(.098 * x, -.72, .315), (.098 * x, -.565, .70)], .027, dark, smooth=False))
        front.append(tube(name + '_stanchion', [(.098 * x, -.60, .615), (.098 * x, -.465, .955)], .0205, _mat('gold', lambda: geo.pbr('gold', _hex('#C79A3A'), rough=.18, metal=1)), smooth=False))
        front.append(_box(name + '_caliper', (.030, .055, .095), (.085 * x, -.625, .385), dark, r=.012, rot=(.35, 0, 0)))
        front.append(tube(name + '_bar', [(.03 * x, -.475, .985), (.14 * x, -.480, 1.045), (.24 * x, -.440, 1.055), (.385 * x, -.375, 1.040)], .0115, black))
        front.append(tube(name + '_grip', [(.275 * x, -.425, 1.053), (.395 * x, -.370, 1.038)], .0170, rubber(), smooth=False))
        front.append(tube(name + '_lever', [(.225 * x, -.485, 1.045), (.30 * x, -.500, 1.040), (.395 * x, -.440, 1.025)], .0052, ch))
        front.append(tube(name + '_stalk', [(.225 * x, -.445, 1.06), (.29 * x, -.43, 1.16), (.345 * x, -.42, 1.20)], .0060, black))
        front.append(_box(name + '_mirror', (.135, .020, .075), (.375 * x, -.415, 1.215), black, r=.02))
        front.append(_box(name + '_mirror_glass', (.118, .004, .060), (.375 * x, -.404, 1.215), ch, r=.002))
        front.append(_box(name + '_blinker', (.055, .026, .022), (.170 * x, -.600, .800), _mat('amber', lambda: geo.pbr('amber', _hex('#E87612'), rough=.2, coat=1)), r=.010))
        e = geo.empty(f'{name}_grip_{"l" if x > 0 else "r"}', (.335 * x, -.398, 1.046), steer)
        P[f'grip_{"l" if x > 0 else "r"}'] = e
    for z, y in ((.930, -.480), (.735, -.555)):
        front.append(_box(name + '_yoke', (.255, .070, .032), (0, y, z), dark, r=.012, rot=(.35, 0, 0)))
    bm = bmesh.new()
    _ball(bm, (0, -.608, .850), (.098, .080, .098))
    front.append(melt(name + '_lamp', bm, black, voxel=.007, smooth=2))
    front.append(_cyl(name + '_lamp_ring', .097, .030, (0, -.680, .850), ch, axis='Y'))
    front.append(_cyl(name + '_lamp_glass', .086, .034, (0, -.682, .850), glow('#FFF1D6', 14 if lights else 1.0), axis='Y', bevel=.012))
    front.append(_box(name + '_clocks', (.16, .035, .085), (0, -.545, 1.02), black, r=.014, rot=(-.75, 0, 0)))
    front.append(_box(name + '_screen', (.12, .004, .055), (0, -.531, 1.034), glow('#7FC4FF', 1.4), r=.002, rot=(-.75, 0, 0)))
    vs, fs = [], []
    for i in range(25):   # front mudguard
        a = math.radians(-34 + i * 4.2)
        for j in range(9):
            t = (j / 8 - .5) * 2
            rr = R + .030 - .024 * t * t
            vs.append((t * .072, fy + math.sin(a) * rr, R + math.cos(a) * rr))
    for i in range(24):
        for j in range(8):
            q = i * 9 + j
            fs.append((q, q + 1, q + 10, q + 9))
    mg = geo.mesh_obj(name + '_mudguard', vs, fs, body, smooth=True)
    mg.modifiers.new('thick', 'SOLIDIFY').thickness = .004
    front.append(mg)
    bpy.context.view_layer.update()
    P['body'] = _join(name + '_body', still, parent=lean)
    P['front'] = _join(name + '_front', front, parent=steer)
    P['seat'] = geo.empty(name + '_seat_at', (0, .235, .800), lean)
    if lights and beam:
        ld = bpy.data.lights.new(name + '_beam', 'SPOT')
        ld.energy, ld.spot_size, ld.spot_blend, ld.shadow_soft_size = beam, math.radians(62), .8, .05
        ld.color = (1, .93, .82)
        lo = geo.link_obj(bpy.data.objects.new(name + '_beam', ld))
        lo.parent, lo.location = steer, (0, -.72, .85)
        lo.rotation_euler = (math.radians(82), 0, math.pi)
        P['beam'] = lo
    return P


def sit_on(p, bike, sporty=.5):
    """The person rides the motorcycle: hands on the grips, feet on the pegs, and it all moves with it."""
    k = p.k
    p.root.parent = bike.lean
    p.root.location, p.root.rotation_euler = (0, 0, 0), (0, 0, 0)
    p.hips.location = V((0, .275, .800 + .105 * k))
    p.hips.rotation_euler = (math.radians(12 + 6 * sporty), 0, 0)
    p.chest.rotation_euler = (math.radians(14 + 16 * sporty), 0, 0)
    p.head.rotation_euler = (math.radians(-20 - 18 * sporty), 0, 0)
    for s, x in (('l', 1), ('r', -1)):
        h, f = p[f'hand_{s}'], p[f'foot_{s}']
        h.parent = bike[f'grip_{s}']
        h.location = V((-.004 * x, .075, .040)) * k
        # From the rest pose (arm down and out) to fingers over the bar.
        d0 = (p.joints[f'hand_{s}'] - p.joints[f'wrist_{s}']).normalized()
        want = Matrix(((x * -.18, -.92, -.36), (0, 0, 0), (0, 0, 0)))[0]
        q = d0.rotation_difference(want.normalized())
        roll = Matrix.Rotation(math.radians(82 * x), 4, want.normalized())
        h.rotation_euler = (roll @ q.to_matrix().to_4x4()).to_euler()
        f.parent = bike[f'peg_{s}']
        f.location = V((0, .055, .062)) * k
        f.rotation_euler = (math.radians(10), 0, math.radians(-3 * x))
        p[f'knee_{s}'].location = V((.17 * x, -.9, -.05)) * k
        p[f'elbow_{s}'].location = V((.62 * x, .10, .06)) * k
    p['bike'] = bike
    return p


def ride(bike, first, last, start=(0, 0), speed=(12, 12), turn=0, rider=None, weave=.25, foot_down=False):
    """Rides straight ahead. speed: metres a second at the beginning and at the end (end 0: it stops there).

    Wheels turn as the road passes, the bike breathes and leans a little; braking dips it and the rider.
    foot_down: the rider puts the left foot on the ground when it stops. Returns how many metres it travels.
    """
    fps = bpy.context.scene.render.fps
    n = max(1, last - first)
    v0, v1 = (speed, speed) if isinstance(speed, (int, float)) else speed
    ang = math.radians(turn)
    fwd, side = V((math.sin(ang), -math.cos(ang), 0)), V((math.cos(ang), math.sin(ang), 0))
    if foot_down and v1 == 0:   # stops a little before the end, to put the foot down
        stop = first + n * .72
    else:
        stop = last
    dist, d = {}, 0.0
    vel = lambda f: v0 + (v1 - v0) * anim.clamp01((f - first) / max(1, stop - first))
    for f in range(first, last + 1):
        dist[f] = d
        d += vel(f + .5) / fps
    acc = (v1 - v0) / max(.1, (stop - first) / fps)
    bike.root.rotation_euler = (0, 0, ang)
    foot0 = rider and rider.foot_l.location.copy()
    hips0 = rider and rider.hips.rotation_euler.copy()

    def pose(f):
        v = vel(f)
        w = min(1, v / 6) * weave
        t = (f - first) / fps
        bike.root.location = V((*start, 0)) + fwd * dist[f] + side * (w * .5 * math.sin(t * 1.7))
        down = anim.ramp(f, stop - 6, stop + 4) if foot_down and v1 == 0 else 0
        bike.lean.rotation_euler = (math.radians(max(-1.4, min(1.4, -acc * .22))) * min(1, v / 2), math.radians(-7 * w * math.cos(t * 1.7) + 5.5 * down), 0)
        bike.lean.location = (0, 0, .004 * math.sin(f * 1.9) * min(1, v / 5))
        bike.steer.rotation_euler = (0, 0, math.radians(1.2 * w * math.sin(t * 1.7) + 9 * down))
        for wh in (bike.wheel_f, bike.wheel_r):
            wh.rotation_euler = (dist[f] / bike.radius, 0, 0)
        if rider:
            rider.hips.rotation_euler = (hips0.x + math.radians(max(-5, min(6, -acc * .8))) * min(1, v / 2) - math.radians(9) * down, 0, 0)
            if down:
                goal = V((.33, .02, -.275)) + V((0, 0, 0))
                rider.foot_l.location = foot0.lerp(goal + V((.10, 0, .02)) * math.sin(math.pi * down) * .6, down)
            else:
                rider.foot_l.location = foot0
    objs = [bike.root, bike.lean, bike.steer, bike.wheel_f, bike.wheel_r] + ([rider.hips, rider.foot_l] if rider else [])
    anim.bake(objs, range(first, last + 1), pose)
    return dist[last]

# ---------------------------------------------------------------- cars


def car(name='car', color='#F2B705', taxi=False, lights=True, detail=True):
    """A city car (taxi=True: yellow, with the sign on the roof). Parts: root, wheels. 4.6 m long."""
    root = geo.empty(name, size=.5)
    if taxi:
        color = '#F5B301'
    body, black, ch = paint(color), _mat('trim', lambda: geo.pbr('trim', _hex('#101114'), rough=.5)), chrome()
    L, W = 4.6, 1.82
    # The side of the car as a line from nose to tail, then lofted with rounded shoulders.
    low = [(-2.30, .38), (-2.26, .60), (-2.05, .74), (-1.15, .88), (-.60, .93), (.9, .95), (1.75, .97), (2.22, .92), (2.30, .70), (2.28, .40)]
    vs, fs, ring = [], [], 14
    ys = [-2.30 + L * i / 46 for i in range(47)]

    def top(y):
        for (a, za), (b2, zb) in zip(low[1:], low[2:]):
            if a <= y <= b2:
                return za + (zb - za) * anim.smooth((y - a) / (b2 - a))
        return low[1][1] if y < 0 else low[-2][1]
    for y in ys:
        end = min(1, (2.32 - abs(y)) / .38)
        w = W / 2 * (.80 + .20 * math.sqrt(max(0, 1 - (1 - end) ** 2)))
        zt, zb2 = top(y), .24 + .10 * (1 - end)
        arch = max(0, 1 - ((abs(y) - 1.38) / .40) ** 2)
        for j in range(ring):
            t = j / (ring - 1)
            a = math.pi * t
            sx = math.copysign(abs(math.cos(a)) ** .30, math.cos(a))
            z = zb2 + (zt - zb2) * (math.sin(a) ** .42 if 0 < t < 1 else 0)
            x = w * sx * (1 - .05 * max(0, z - .62))
            if arch > 0 and z < .24 + .47 * math.sqrt(arch) and abs(sx) > .8:
                z = min(zt - .1, .24 + .47 * math.sqrt(arch))
            vs.append((x, y, z))
    for i in range(len(ys) - 1):
        for j in range(ring - 1):
            a = i * ring + j
            fs.append((a, a + ring, a + ring + 1, a + 1))
    for i in (0, len(ys) - 1):
        fs.append(tuple(i * ring + j for j in (range(ring) if i else reversed(range(ring)))))
    shell = geo.mesh_obj(name + '_body', vs, fs, body, smooth=True)
    parts = [shell]
    gl = glass()

    def cabin(p):
        front_, back = -.95, 1.62
        t = np.clip((p.z - .90) / .52, 0, 1)
        y0, y1 = front_ + .78 * t, back - .62 * t
        return _bx(p, (0, (y0 + y1) / 2, 1.16), (.80 - .17 * t, (y1 - y0) / 2, .29), .10)
    cab = sculpt(name + '_cabin', cabin, (0, .33, 1.14), (.66, .95, .24), level=24, iters=22, mat=gl)
    cab.data.materials.append(body)
    for f in cab.data.polygons:   # roof and pillars in the body's colour, the rest glass
        c = f.center
        pillar = abs(c.x) > .55 and (abs(c.y - .28) < .045 or abs(c.y + .62 - (c.z - 1.0) * 1.35) < .05 or abs(c.y - 1.32 + (c.z - 1.0) * .95) < .06)
        f.material_index = 1 if c.z > 1.385 or pillar else 0
    parts.append(cab)
    for x in (-1, 1):
        parts.append(_box(name + '_lamp', (.42, .10, .13), (.62 * x, -2.215, .665), glow('#FFF4DE', 7 if lights else .8), r=.045))
        parts.append(_box(name + '_tail', (.40, .06, .13), (.64 * x, 2.262, .79), glow('#FF1A0C', 4 if lights else .7), r=.03))
        parts.append(_box(name + '_mirror', (.20, .10, .13), (1.0 * x, -.62, 1.00), body, r=.045))
        parts.append(_box(name + '_sill', (.03, 1.95, .05), (.905 * x, 0, .30), black, r=.012))
        if detail:
            for y in (-.46, .33, 1.12):
                parts.append(_box(name + '_gap', (.012, .008, .48), (.902 * x, y, .66), black, r=.001))
            for y in (.18, .97):
                parts.append(_box(name + '_handle', (.022, .13, .022), (.912 * x, y, .815), ch, r=.008))
    parts.append(_box(name + '_grille', (.86, .05, .16), (0, -2.285, .52), black, r=.02))
    parts.append(_box(name + '_bumper', (1.50, .08, .09), (0, -2.275, .35), black, r=.03))
    parts.append(_box(name + '_bumper_r', (1.50, .08, .12), (0, 2.275, .42), black, r=.03))
    parts.append(_box(name + '_plate', (.33, .012, .15), (0, 2.312, .62), geo.pbr('plate', _hex('#D9DCD8'), rough=.5), r=.003))
    if taxi:
        parts.append(_box(name + '_sign', (.58, .16, .13), (0, .25, 1.51), glow('#FFE9A8', 5 if lights else 1), r=.03))
    bpy.context.view_layer.update()
    P = Piece(root=root, name=name, radius=.33, wheels=[], body=_join(name + '_shell', parts, parent=root))
    for y in (-1.38, 1.38):
        for x in (-1, 1):
            piv = geo.empty(f'{name}_wheel', (.80 * x, y, .33), root)
            ps = [_cyl(name + '_tyre', .33, .215, (0, 0, 0), rubber(), verts=56, bevel=.035), _cyl(name + '_rim', .225, .222, (0, 0, 0), dark_metal(), verts=40, bevel=.012)]
            for i in range(7):
                a = math.tau * i / 7
                ps.append(_box(name + '_sp', (.012, .045, .19), (.108 * x, math.sin(a) * .115, math.cos(a) * .115), ch, r=.005, rot=(-a, 0, 0)))
            ps.append(_cyl(name + '_hub', .045, .236, (0, 0, 0), ch, verts=24))
            bpy.context.view_layer.update()
            _join(name + '_wheel_mesh', ps, parent=piv)
            P.wheels.append(piv)
    return P


def drive(c, first, last, start=(0, 0), speed=(10, 10), turn=0):
    """Moves a car straight ahead with turning wheels; speed as in ride()."""
    fps = bpy.context.scene.render.fps
    v0, v1 = (speed, speed) if isinstance(speed, (int, float)) else speed
    ang = math.radians(turn)
    fwd = V((math.sin(ang), -math.cos(ang), 0))
    dist, d = {}, 0.0
    for f in range(first, last + 1):
        dist[f] = d
        d += (v0 + (v1 - v0) * (f + .5 - first) / max(1, last - first)) / fps
    c.root.rotation_euler = (0, 0, ang)

    def pose(f):
        c.root.location = V((*start, 0)) + fwd * dist[f]
        for w in c.wheels:
            w.rotation_euler = (dist[f] / c.radius, 0, 0)
    anim.bake([c.root, *c.wheels], range(first, last + 1), pose)
    return dist[last]
