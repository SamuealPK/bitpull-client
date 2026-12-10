"""Geometry, materials, lights and cameras, all made in code (no downloaded assets).

Units are metres. Signed distance functions (SDF) take a mathutils Vector and return a float
(negative inside). `sdf_mesh` shrink-wraps a clean quad sphere onto any SDF.
"""
import math
import bpy
import bmesh
from mathutils import Vector, noise as mnoise

from . import compat

# ---------------------------------------------------------------- colours and noise


def srgb_to_linear(c):
    """One sRGB 0..1 component to linear (what Blender colour sockets expect)."""
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hexcol(h, alpha=1.0):
    """'#2F7BFF' -> linear RGBA tuple."""
    h = h.lstrip('#')
    return tuple(srgb_to_linear(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4)) + (alpha,)


def noise3(p, scale=1.0, seed=0):
    """Smooth 3D Perlin noise in about [-1, 1] at point p."""
    return mnoise.noise(Vector(p) * scale + Vector((seed * 17.31, seed * 3.7, seed * 9.13)))


def fbm(p, scale=1.0, octaves=4, gain=0.5, seed=0):
    """Fractal noise (sum of octaves), about [-1, 1]; good for rocks, terrain, wobble."""
    total, amp, norm, s = 0.0, 1.0, 0.0, scale
    for i in range(octaves):
        total += amp * noise3(p, s, seed + i)
        norm += amp
        amp *= gain
        s *= 2.0
    return total / norm

# ---------------------------------------------------------------- signed distance functions


def sd_sphere(p, c, r):
    """Sphere of radius r at c."""
    return (p - Vector(c)).length - r


def sd_ellipsoid(p, c, r):
    """Ellipsoid with radii r=(rx, ry, rz) at c (good approximation)."""
    q = p - Vector(c)
    k0 = Vector((q.x / r[0], q.y / r[1], q.z / r[2])).length
    k1 = Vector((q.x / r[0] ** 2, q.y / r[1] ** 2, q.z / r[2] ** 2)).length
    return k0 * (k0 - 1.0) / max(k1, 1e-9)


def sd_box(p, c, half, r=0.0):
    """Box with half sizes `half` at c, corners rounded by r."""
    q = p - Vector(c)
    q = Vector((abs(q.x) - half[0] + r, abs(q.y) - half[1] + r, abs(q.z) - half[2] + r))
    out = Vector((max(q.x, 0), max(q.y, 0), max(q.z, 0))).length
    return out + min(max(q.x, q.y, q.z), 0.0) - r


def sd_capsule(p, a, b, r):
    """Capsule (rounded segment) from a to b with radius r."""
    a, b = Vector(a), Vector(b)
    pa, ba = p - a, b - a
    h = min(max(pa.dot(ba) / max(ba.dot(ba), 1e-12), 0.0), 1.0)
    return (pa - ba * h).length - r


def sd_torus(p, c, major, minor):
    """Torus lying in the XY plane at c."""
    q = p - Vector(c)
    return math.hypot(math.hypot(q.x, q.y) - major, q.z) - minor


def sd_cylinder(p, c, r, half_h, round_r=0.0):
    """Upright (Z) cylinder at c, radius r, half height half_h, edges rounded by round_r."""
    q = p - Vector(c)
    dx = math.hypot(q.x, q.y) - r + round_r
    dz = abs(q.z) - half_h + round_r
    return min(max(dx, dz), 0.0) + math.hypot(max(dx, 0), max(dz, 0)) - round_r


def smin(a, b, k):
    """Smooth union of two distances; k = blend size in metres."""
    h = min(max(0.5 + 0.5 * (b - a) / k, 0.0), 1.0)
    return b * (1 - h) + a * h - k * h * (1 - h)


def smax(a, b, k):
    """Smooth intersection; smax(a, -b, k) carves b out of a."""
    return -smin(-a, -b, k)

# ---------------------------------------------------------------- objects and meshes


def link_obj(obj, coll=None):
    """Link an object to a collection (default: the scene collection) and return it."""
    (coll or bpy.context.scene.collection).objects.link(obj)
    return obj


def clear_scene():
    """Remove every object (the default cube, camera and light of --factory-startup)."""
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)


def empty(name, loc=(0, 0, 0), parent=None, size=0.05, coll=None):
    """Plain axes empty (targets, pivots, rig roots)."""
    e = bpy.data.objects.new(name, None)
    e.empty_display_size = size
    e.location = loc
    e.parent = parent
    return link_obj(e, coll)


def mesh_obj(name, verts, faces, mat=None, smooth=False, coll=None):
    """Object from a list of vertices and faces."""
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], [tuple(f) for f in faces])
    me.update()
    if smooth:
        me.shade_smooth()
    o = bpy.data.objects.new(name, me)
    if mat:
        me.materials.append(mat)
    return link_obj(o, coll)


def bm_to_obj(name, bm, mat=None, smooth=True, coll=None):
    """Object from a bmesh (the bmesh is freed)."""
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    if smooth:
        me.shade_smooth()
    o = bpy.data.objects.new(name, me)
    if mat:
        me.materials.append(mat)
    return link_obj(o, coll)


def quad_sphere_bm(level=8):
    """bmesh of a unit sphere made of quads (subdivided cube): no poles, clean to deform."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=2.0)
    bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=level, use_grid_fill=True)
    for v in bm.verts:
        v.co.normalize()
    return bm


def sphere(name, radius, mat=None, level=8, coll=None):
    """Quad sphere object of a given radius."""
    bm = quad_sphere_bm(level)
    bmesh.ops.scale(bm, vec=(radius, radius, radius), verts=bm.verts)
    return bm_to_obj(name, bm, mat, coll=coll)


def rounded_box(name, size, radius, mat=None, segments=4, coll=None):
    """Box of full size (x, y, z) with a live Bevel modifier (cheap, clean corners)."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    o = bm_to_obj(name, bm, mat, smooth=False, coll=coll)
    bv = o.modifiers.new('bevel', 'BEVEL')
    bv.width = radius
    bv.segments = segments
    bv.limit_method = 'NONE'
    compat.shade_smooth(o.data, sharp_angle_deg=40)
    return o


def cylinder(name, r, h, mat=None, verts=32, coll=None, r_top=None):
    """Upright cylinder (or cone with r_top) centred on the origin."""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=verts, radius1=r,
                          radius2=r if r_top is None else r_top, depth=h)
    o = bm_to_obj(name, bm, mat, smooth=False, coll=coll)
    compat.shade_smooth(o.data, sharp_angle_deg=50)
    return o


def plane(name, w, h, mat=None, coll=None, facing='Z'):
    """Rectangle with UVs; facing='Z' lies on the floor, facing='-Y' stands up towards -Y."""
    if facing == 'Z':
        vs = [(-w / 2, -h / 2, 0), (w / 2, -h / 2, 0), (w / 2, h / 2, 0), (-w / 2, h / 2, 0)]
    else:
        vs = [(-w / 2, 0, -h / 2), (w / 2, 0, -h / 2), (w / 2, 0, h / 2), (-w / 2, 0, h / 2)]
    o = mesh_obj(name, vs, [(0, 1, 2, 3)], mat, coll=coll)
    uv = o.data.uv_layers.new(name='UVMap')
    for i, lp in enumerate(o.data.loops):
        uv.data[i].uv = [(0, 0), (1, 0), (1, 1), (0, 1)][lp.vertex_index]
    return o


def sdf_mesh(name, sdf, center, radius, level=10, iters=25, relax=0.5, mat=None, coll=None):
    """Shrink-wrap a quad sphere (radius (rx, ry, rz) around center) onto an SDF.

    Newton steps pull each vertex onto the surface; tangent-only relaxing keeps quads even.
    The shape must be star-shaped seen from `center` (no deep holes or handles).
    """
    bm = quad_sphere_bm(level)
    bm.verts.ensure_lookup_table()
    c, r = Vector(center), Vector(radius) if not isinstance(radius, (int, float)) else Vector((radius,) * 3)
    P = [c + Vector((v.co.x * r.x, v.co.y * r.y, v.co.z * r.z)) for v in bm.verts]
    nb = [[e.other_vert(v).index for e in v.link_edges] for v in bm.verts]
    eps = 1e-4
    axes = [Vector((eps, 0, 0)), Vector((0, eps, 0)), Vector((0, 0, eps))]
    for it in range(iters):
        grads = []
        for i, p in enumerate(P):
            g = Vector([(sdf(p + a) - sdf(p - a)) / (2 * eps) for a in axes])
            gl = max(g.length_squared, 1e-12)
            P[i] = p - g * (sdf(p) / gl)
            grads.append(g / math.sqrt(gl))
        if it < iters - 3:   # last steps only project, so vertices end exactly on the surface
            avg = [sum((P[j] for j in n), Vector()) / len(n) for n in nb]
            for i, p in enumerate(P):
                d = avg[i] - p
                d -= grads[i] * d.dot(grads[i])
                P[i] = p + d * relax
    for v, p in zip(bm.verts, P):
        v.co = p
    return bm_to_obj(name, bm, mat, smooth=True, coll=coll)


def displace_noise(obj, amount=0.01, scale=4.0, seed=0, octaves=3):
    """Push mesh vertices along their normals by fractal noise (organic, rocky surfaces)."""
    me = obj.data
    for v in me.vertices:
        v.co += v.normal * (amount * fbm(v.co, scale, octaves, seed=seed))
    me.update()
    return obj

# ---------------------------------------------------------------- shader nodes


def node(tree, kind, loc=(0, 0), **props):
    """Add a node of type `kind` (e.g. 'ShaderNodeMath') and set its properties."""
    n = tree.nodes.new(kind)
    n.location = loc
    for k, v in props.items():
        setattr(n, k, v)
    return n


def sock(n, key, out=False):
    """Socket by index, identifier ('Fac', 'A_Color') or visible name."""
    coll = n.outputs if out else n.inputs
    if isinstance(key, int):
        return coll[key]
    for s in coll:   # identifier first: Mix nodes have several sockets called 'A'
        if s.identifier == key:
            return s
    for s in coll:
        if s.name == key and getattr(s, 'enabled', True):
            return s
    raise KeyError(f'{n.bl_idname} has no socket {key!r}')


def link(tree, a, b):
    """Link (node, output_key) -> (node, input_key); plain sockets work too."""
    a = sock(a[0], a[1], out=True) if isinstance(a, tuple) else a
    b = sock(b[0], b[1]) if isinstance(b, tuple) else b
    return tree.links.new(a, b)


def set_in(n, key, value):
    """Set the default value of an input socket."""
    sock(n, key).default_value = value


def new_material(name):
    """Empty material: returns (material, node_tree, output_node)."""
    m = bpy.data.materials.new(name)
    nt = compat.material_tree(m)
    nt.nodes.clear()
    return m, nt, node(nt, 'ShaderNodeOutputMaterial', (600, 0))


def pbr(name, color, rough=0.5, metal=0.0, rough_var=0.0, color_var=0.0, var_scale=8.0,
        bump=0.0, bump_scale=40.0, coat=0.0, subsurface=0.0, sss_radius=(1.0, 0.4, 0.25),
        sss_scale=0.02, emission=None, emission_strength=0.0):
    """Principled BSDF with noise-driven roughness/colour variation, bump, coat and subsurface."""
    m, nt, out = new_material(name)
    b = node(nt, 'ShaderNodeBsdfPrincipled', (200, 0))
    set_in(b, 'Metallic', metal)
    set_in(b, 'Coat Weight', coat)
    if subsurface > 0:   # skin, wax, rubber, fruit
        set_in(b, 'Subsurface Weight', subsurface)
        set_in(b, 'Subsurface Radius', sss_radius)
        set_in(b, 'Subsurface Scale', sss_scale)
    if emission is not None:
        set_in(b, 'Emission Color', tuple(emission[:3]) + (1,))
        set_in(b, 'Emission Strength', emission_strength)
    tc = node(nt, 'ShaderNodeTexCoord', (-1000, 0)) if (rough_var or color_var or bump) else None
    base = tuple(color[:3]) + (1,)
    if rough_var > 0 or color_var > 0:
        nz = node(nt, 'ShaderNodeTexNoise', (-700, 200))
        set_in(nz, 'Scale', var_scale)
        set_in(nz, 'Detail', 6.0)
        link(nt, (tc, 'Object'), (nz, 'Vector'))
        r = node(nt, 'ShaderNodeMapRange', (-400, 100))
        for k, v in (('From Min', 0.3), ('From Max', 0.7),
                     ('To Min', max(0.0, rough - rough_var)), ('To Max', min(1.0, rough + rough_var))):
            set_in(r, k, v)
        link(nt, (nz, 'Fac'), (r, 'Value'))
        link(nt, (r, 'Result'), (b, 'Roughness'))
        mx = node(nt, 'ShaderNodeMix', (-200, 300), data_type='RGBA')
        set_in(mx, 'A_Color', tuple(x * (1 - color_var) for x in base[:3]) + (1,))
        set_in(mx, 'B_Color', base)
        link(nt, (nz, 'Fac'), (mx, 'Factor_Float'))
        link(nt, (mx, 'Result_Color'), (b, 'Base Color'))
    else:
        set_in(b, 'Base Color', base)
        set_in(b, 'Roughness', rough)
    if bump > 0:
        nb = node(nt, 'ShaderNodeTexNoise', (-700, -300))
        set_in(nb, 'Scale', bump_scale)
        set_in(nb, 'Detail', 8.0)
        link(nt, (tc, 'Object'), (nb, 'Vector'))
        bp = node(nt, 'ShaderNodeBump', (-200, -300))
        set_in(bp, 'Strength', bump)
        set_in(bp, 'Distance', 0.002)
        link(nt, (nb, 'Fac'), (bp, 'Height'))
        link(nt, (bp, 'Normal'), (b, 'Normal'))
    link(nt, (b, 'BSDF'), (out, 'Surface'))
    return m


def emissive(name, color, strength=5.0):
    """Pure glow (screens, signs, holograms); it does not cast light, so it adds no noise."""
    m, nt, out = new_material(name)
    e = node(nt, 'ShaderNodeEmission', (300, 0))
    set_in(e, 'Color', tuple(color[:3]) + (1,))
    set_in(e, 'Strength', strength)
    link(nt, (e, 'Emission'), (out, 'Surface'))
    no_light(m)
    return m


def no_light(mat):
    """Stop an emissive material from being sampled as a light (Cycles)."""
    if hasattr(mat, 'cycles') and hasattr(mat.cycles, 'emission_sampling'):
        mat.cycles.emission_sampling = 'NONE'
    return mat


def world_color(scene, color=(0.01, 0.012, 0.02), strength=1.0):
    """Plain background colour for the world (also the ambient light)."""
    w = scene.world or bpy.data.worlds.new('World')
    scene.world = w
    nt = compat.material_tree(w)
    nt.nodes.clear()
    bg = node(nt, 'ShaderNodeBackground')
    set_in(bg, 'Color', tuple(color[:3]) + (1,))
    set_in(bg, 'Strength', strength)
    link(nt, (bg, 'Background'), (node(nt, 'ShaderNodeOutputWorld', (300, 0)), 'Surface'))
    return w

# ---------------------------------------------------------------- lights and cameras


def look_at(obj, target, up='Y'):
    """Rotate an unparented object (camera, light) so its -Z axis points at target."""
    d = Vector(target) - obj.location
    obj.rotation_mode = 'XYZ'
    obj.rotation_euler = d.to_track_quat('-Z', up).to_euler()
    return obj


def area_light(name, loc, target, size=1.0, energy=50.0, color=(1, 1, 1), size_y=None, coll=None):
    """Soft area light at loc aimed at target (energy in watts)."""
    ld = bpy.data.lights.new(name, 'AREA')
    ld.energy = energy
    ld.color = color[:3]
    ld.size = size
    if size_y:
        ld.shape = 'RECTANGLE'
        ld.size_y = size_y
    o = link_obj(bpy.data.objects.new(name, ld), coll)
    o.location = loc
    return look_at(o, target)


def light_rig(target=(0, 0, 0.5), distance=3.0, key_energy=80.0, warm=(1.0, 0.78, 0.6),
              cool=(0.6, 0.75, 1.0), coll=None):
    """Classic three-light rig around a target: warm key, soft fill, cool rim (behind)."""
    t = Vector(target)
    d = distance

    def at(az, el):
        a, e = math.radians(az), math.radians(el)
        return t + Vector((math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e))) * d
    return {
        'key': area_light('key', at(-40, 35), t, d * 0.45, key_energy, warm, coll=coll),
        'fill': area_light('fill', at(55, 15), t, d * 0.7, key_energy * 0.25, (1, 1, 1), coll=coll),
        'rim': area_light('rim', at(160, 40), t, d * 0.35, key_energy * 0.9, cool, coll=coll),
    }


def camera(name, loc, target, lens=35.0, fstop=None, focus=None, coll=None, scene=None):
    """Camera aimed at a target empty (TRACK_TO); depth of field when fstop is given.

    Returns (camera, target_empty, focus_empty_or_None). Animate the empties to move the aim/focus.
    """
    cd = bpy.data.cameras.new(name)
    cd.lens = lens
    cd.sensor_width = 36.0
    cam = link_obj(bpy.data.objects.new(name, cd), coll)
    cam.location = loc
    tgt = empty(name + '_target', target, coll=coll)
    con = cam.constraints.new('TRACK_TO')
    con.target = tgt
    con.track_axis = 'TRACK_NEGATIVE_Z'
    con.up_axis = 'UP_Y'
    foc = None
    if fstop:
        cd.dof.use_dof = True
        cd.dof.aperture_fstop = fstop
        foc = empty(name + '_focus', focus if focus is not None else target, coll=coll)
        cd.dof.focus_object = foc
    if scene is not None:
        scene.camera = cam
    return cam, tgt, foc
