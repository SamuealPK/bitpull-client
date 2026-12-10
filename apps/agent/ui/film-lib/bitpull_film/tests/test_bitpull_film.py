"""Tests for bitpull_film, run INSIDE Blender (CPU only, tiny renders):
    blender -b --factory-startup -t 4 -P tests/test_bitpull_film.py
Exit code 0 when every check passes, 1 otherwise.
"""
import math
import os
import sys
import tempfile
import traceback

import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(os.path.dirname(HERE)))   # the folder that holds bitpull_film/

import bitpull_film  # noqa: E402
from bitpull_film import anim, audit, compat, geo, render  # noqa: E402

failures = []


def check(name, cond, detail=''):
    """Record a failed check."""
    if not cond:
        failures.append(f'{name} {detail}'.strip())


def section(fn):
    """Run one group of checks; an exception counts as a failure."""
    try:
        fn()
    except Exception:
        failures.append(f'{fn.__name__} raised:\n{traceback.format_exc()}')
    return fn


TMP = tempfile.mkdtemp(prefix='bitpull_film_test_')
sc = bpy.context.scene


@section
def test_version():
    check('version', bitpull_film.__version__ == '1.0.0')
    check('is_blender5', compat.is_blender5() == (bpy.app.version >= (5, 0, 0)))


@section
def test_geo_basics():
    geo.clear_scene()
    check('clear_scene', len(bpy.data.objects) == 0)
    check('srgb', abs(geo.srgb_to_linear(1.0) - 1.0) < 1e-6 and geo.srgb_to_linear(0.5) < 0.5)
    c = geo.hexcol('#FF8000')
    check('hexcol', len(c) == 4 and abs(c[0] - 1) < 1e-6 and c[2] == 0)
    n1, n2 = geo.noise3((0.3, 0.1, 0.7), 2.0, 1), geo.noise3((0.3, 0.1, 0.7), 2.0, 1)
    check('noise3 deterministic', n1 == n2 and -1.5 < n1 < 1.5)
    f = geo.fbm((0.2, 0.4, 0.6), 3.0, 4)
    check('fbm range', -1.5 < f < 1.5)
    p = Vector((0, 0, 0))
    check('sd_sphere', abs(geo.sd_sphere(p, (0, 0, 0), 1.0) + 1.0) < 1e-6)
    check('sd_ellipsoid', geo.sd_ellipsoid(Vector((2, 0, 0)), (0, 0, 0), (1, 0.5, 0.5)) > 0)
    check('sd_box', abs(geo.sd_box(Vector((2, 0, 0)), (0, 0, 0), (1, 1, 1)) - 1.0) < 1e-6)
    check('sd_capsule', abs(geo.sd_capsule(Vector((0, 1, 0)), (-1, 0, 0), (1, 0, 0), 0.5) - 0.5) < 1e-6)
    check('sd_torus', abs(geo.sd_torus(Vector((1, 0, 0)), (0, 0, 0), 1.0, 0.2) + 0.2) < 1e-6)
    check('sd_cylinder', abs(geo.sd_cylinder(Vector((0, 0, 2)), (0, 0, 0), 0.5, 1.0) - 1.0) < 1e-6)
    check('smin', geo.smin(0.1, 0.1, 0.05) < 0.1)
    check('smax', geo.smax(0.1, 0.1, 0.05) > 0.1)


@section
def test_geo_meshes():
    coll = bpy.data.collections.new('props')
    sc.collection.children.link(coll)
    e = geo.empty('pivot', (1, 0, 0), coll=coll)
    check('empty', e.name in coll.objects and tuple(e.location) == (1, 0, 0))
    tri = geo.mesh_obj('tri', [(0, 0, 0), (1, 0, 0), (0, 1, 0)], [(0, 1, 2)], smooth=True)
    check('mesh_obj', len(tri.data.polygons) == 1)
    bm = geo.quad_sphere_bm(2)
    check('quad_sphere_bm', all(abs(v.co.length - 1) < 1e-5 for v in bm.verts))
    o = geo.bm_to_obj('qs', bm)
    check('bm_to_obj', all(len(p.vertices) == 4 for p in o.data.polygons))
    s = geo.sphere('ball', 0.5, level=3)
    check('sphere', abs(max(v.co.length for v in s.data.vertices) - 0.5) < 1e-5)
    b = geo.rounded_box('box', (1, 2, 0.5), 0.05)
    check('rounded_box', b.modifiers[0].type == 'BEVEL' and abs(b.dimensions.y - 2) < 1e-4)
    cy = geo.cylinder('cyl', 0.2, 1.0, r_top=0.1)
    check('cylinder', abs(cy.dimensions.z - 1.0) < 1e-4)
    pl = geo.plane('card', 2, 1, facing='-Y')
    check('plane', len(pl.data.uv_layers) == 1 and abs(pl.dimensions.z - 1) < 1e-5)
    o = geo.link_obj(bpy.data.objects.new('linked', None))
    check('link_obj', o.name in sc.collection.objects)

    def blob(p):
        return geo.smin(geo.sd_sphere(p, (0, 0, 0), 0.3), geo.sd_capsule(p, (0, 0, 0), (0.4, 0, 0), 0.12), 0.08)
    m = geo.sdf_mesh('blob', blob, (0.1, 0, 0), (0.5, 0.35, 0.35), level=5, iters=12)
    err = max(abs(blob(v.co)) for v in m.data.vertices)
    check('sdf_mesh on surface', err < 2e-3, f'max distance {err:.4f}')
    before = [v.co.copy() for v in m.data.vertices]
    geo.displace_noise(m, 0.01, 5.0)
    moved = max((v.co - c).length for v, c in zip(m.data.vertices, before))
    check('displace_noise', 0 < moved <= 0.0101)


@section
def test_geo_materials():
    nt = bpy.data.node_groups.new('t', 'ShaderNodeTree')
    a = geo.node(nt, 'ShaderNodeMath', (0, 0), operation='MULTIPLY')
    geo.set_in(a, 0, 2.0)
    b = geo.node(nt, 'ShaderNodeMix', (200, 0), data_type='RGBA')
    check('sock identifier', geo.sock(b, 'A_Color').identifier == 'A_Color')
    lk = geo.link(nt, (a, 0), (b, 'Factor_Float'))
    check('link', lk.from_node == a and lk.to_socket.identifier == 'Factor_Float')
    m, mt, out = geo.new_material('empty')
    check('new_material', len(mt.nodes) == 1 and out.bl_idname == 'ShaderNodeOutputMaterial')
    skin = geo.pbr('skin', geo.hexcol('#E0AC8A'), rough=0.45, rough_var=0.1, color_var=0.1,
                   bump=0.2, coat=0.1, subsurface=0.3, emission=(1, 0, 0), emission_strength=0.0)
    p = next(n for n in skin.node_tree.nodes if n.bl_idname == 'ShaderNodeBsdfPrincipled')
    check('pbr subsurface', abs(geo.sock(p, 'Subsurface Weight').default_value - 0.3) < 1e-6)
    check('pbr variation linked', geo.sock(p, 'Roughness').is_linked and geo.sock(p, 'Normal').is_linked)
    plain = geo.pbr('plain', (0.5, 0.5, 0.5), rough=0.3)
    check('pbr plain', len(plain.node_tree.nodes) == 2)
    glow = geo.emissive('glow', (0.2, 0.5, 1.0), 4.0)
    check('emissive no light', glow.cycles.emission_sampling == 'NONE')
    check('no_light returns', geo.no_light(glow) is glow)
    w = geo.world_color(sc, (0.02, 0.02, 0.03), 0.5)
    check('world_color', sc.world is w and any(n.bl_idname == 'ShaderNodeBackground' for n in w.node_tree.nodes))
    compat.set_blended(glow)
    mt2 = compat.material_tree(bpy.data.materials.new('fresh'))
    check('material_tree', mt2 is not None)


@section
def test_lights_camera():
    o = geo.empty('looker', (0, -2, 0))
    geo.look_at(o, (0, 0, 0))
    fwd = o.rotation_euler.to_matrix() @ Vector((0, 0, -1))
    check('look_at', fwd.dot(Vector((0, 1, 0))) > 0.999, str(fwd))
    al = geo.area_light('a', (0, 0, 3), (0, 0, 0), 1.0, 30, size_y=0.5)
    check('area_light', al.data.type == 'AREA' and al.data.shape == 'RECTANGLE')
    rig = geo.light_rig((0, 0, 0.5), 3.0)
    check('light_rig', set(rig) == {'key', 'fill', 'rim'} and rig['rim'].location.y > 0)
    cam, tgt, foc = geo.camera('cam', (0, -4, 1), (0, 0, 0.5), 50, fstop=2.8, scene=sc)
    check('camera', sc.camera is cam and cam.data.dof.use_dof and cam.data.dof.focus_object is foc
          and cam.constraints[0].target is tgt)


@section
def test_compat_gn():
    ng = bpy.data.node_groups.new('scale_gn', 'GeometryNodeTree')
    ng.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    ng.interface.new_socket('Size', in_out='INPUT', socket_type='NodeSocketFloat')
    ng.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    gi = ng.nodes.new('NodeGroupInput')
    go = ng.nodes.new('NodeGroupOutput')
    tr = ng.nodes.new('GeometryNodeTransform')
    ng.links.new(gi.outputs['Geometry'], tr.inputs['Geometry'])
    ng.links.new(tr.outputs['Geometry'], go.inputs['Geometry'])
    cmb = ng.nodes.new('ShaderNodeCombineXYZ')
    for i in range(3):
        ng.links.new(gi.outputs['Size'], cmb.inputs[i])
    ng.links.new(cmb.outputs[0], tr.inputs['Scale'])
    ids = compat.gn_inputs(ng)
    check('gn_inputs', set(ids) == {'Geometry', 'Size'})
    obj = geo.sphere('gn_ball', 1.0, level=2)
    mod = obj.modifiers.new('gn', 'NODES')
    mod.node_group = ng
    compat.set_modifier_input(mod, 'Size', 2.0)
    check('get by name', abs(compat.get_modifier_input(mod, 'Size') - 2.0) < 1e-6)
    check('get by identifier', abs(compat.get_modifier_input(mod, ids['Size']) - 2.0) < 1e-6)
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(dg).to_mesh()
    r = max(v.co.length for v in ev.vertices)
    obj.evaluated_get(dg).to_mesh_clear()
    check('gn input applied', abs(r - 2.0) < 1e-4, f'radius {r}')
    try:
        compat.set_modifier_input(mod, 'Nope', 1)
        check('unknown input raises', False)
    except KeyError:
        pass


@section
def test_compat_misc():
    strips = compat.scene_sequences(sc)
    check('scene_sequences', len(strips) == 0)
    check('scene_sequences all', len(compat.scene_sequences(sc, all_levels=True)) == 0)
    compat.set_render_media_video(sc)
    check('video', sc.render.image_settings.file_format == 'FFMPEG' and sc.render.ffmpeg.codec == 'H264')
    compat.set_render_media_image(sc, 'PNG')
    check('image', sc.render.image_settings.file_format == 'PNG')
    check('eevee_engine', compat.eevee_engine() in ('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT'))
    sc.render.engine = compat.eevee_engine()
    me = geo.cylinder('sm', 0.1, 0.2).data
    compat.shade_smooth(me, 30)
    check('shade_smooth', all(p.use_smooth for p in me.polygons))
    check('action_fcurves none', compat.action_fcurves(None) == [])


@section
def test_anim_curves():
    check('clamp01', anim.clamp01(-1) == 0 and anim.clamp01(2) == 1)
    check('smooth', anim.smooth(0.5) == 0.5 and anim.smoother(0.5) == 0.5)
    check('ease', anim.ease_in(0.5) == 0.25 and anim.ease_out(0.5) == 0.75)
    check('ramp', anim.ramp(5, 10, 20) == 0 and anim.ramp(25, 10, 20) == 1 and anim.ramp(15, 10, 20) == 0.5)
    check('lerp', anim.lerp(0, 10, 0.5) == 5 and anim.lerp((0, 0), (2, 4), 0.5) == (1, 2))
    pts = [(1, 0.0), (10, 1.0), (20, 1.0), (30, 0.0)]
    vals = [anim.keys(f, pts) for f in range(0, 32)]
    check('keys no overshoot', min(vals) >= 0 and max(vals) <= 1)
    sv = [anim.spline(f / 4, pts) for f in range(0, 130)]
    check('spline no overshoot', min(sv) >= -1e-9 and max(sv) <= 1 + 1e-9)
    check('spline hits keys', all(abs(anim.spline(f, pts) - v) < 1e-9 for f, v in pts))
    up = [anim.spline(f / 2, [(0, 0), (5, 1), (10, 5), (12, 5.5)]) for f in range(0, 25)]
    check('spline monotone', all(b >= a - 1e-9 for a, b in zip(up, up[1:])))
    v = anim.spline_vec(5, [(0, (0, 0, 0)), (10, (1, 2, 3))])
    check('spline_vec', len(v) == 3 and 0 < v[2] < 3)
    check('spring', anim.spring(0) == 0 and max(anim.spring(t / 24) for t in range(48)) > 1.0
          and abs(anim.spring(5) - 1) < 1e-3)
    ft = anim.follow_through([0.0] * 5 + [1.0] * 60, freq=2.0, damp=0.3)
    check('follow_through lags then settles', ft[5] < 0.5 and max(ft) > 1.0 and abs(ft[-1] - 1) < 0.05)
    check('wobble', -1 <= anim.wobble(3.3, 2) <= 1 and anim.wobble(1, 0) == anim.wobble(1, 0))


@section
def test_anim_keys():
    sc.frame_start, sc.frame_end = 1, 10
    o = geo.empty('mover')
    anim.key(o, 'location', 1, (0, 0, 0))
    anim.key_prop(o, 'fade', 1, 0.5)
    check('key_prop', abs(o['fade'] - 0.5) < 1e-6)
    anim.bake([o], range(1, 11), lambda f: setattr(o, 'location', (anim.ramp(f, 1, 10), 0, 0)))
    fcs = compat.action_fcurves(o.animation_data.action)
    check('action_fcurves', any(fc.data_path == 'location' for fc in fcs))
    check('bake linear', all(kp.interpolation == 'LINEAR' for fc in fcs for kp in fc.keyframe_points))
    sc.frame_set(10)
    check('bake value', abs(o.location.x - 1.0) < 1e-6)
    h = geo.empty('blinker')
    anim.show_between(h, 3, 6)
    sc.frame_set(4)
    vis4 = h.hide_render
    sc.frame_set(7)
    check('show_between', vis4 is False and h.hide_render is True)
    anim.constant([h])
    t = geo.empty('aim_target', (0, 5, 0))
    check('aim_at', anim.aim_at(o, t).type == 'TRACK_TO')
    check('damped_aim', anim.damped_aim(h, t).type == 'DAMPED_TRACK')
    anim.linearize([h])
    sc.frame_set(1)


@section
def test_foot_planter():
    fp = anim.FootPlanter([(0.1, 0), (-0.1, 0)], threshold=0.05, duration=6, lift=0.03)
    res = fp.solve(lambda f: (0.01 * f, 0.0), range(1, 61))
    check('feet frames', len(res) == 60 and len(res[1]) == 2)
    # a foot on the ground (z == 0) must not move between two frames
    slid = [f for f in range(2, 61) for i in range(2)
            if res[f][i][2] == 0 and res[f - 1][i][2] == 0 and res[f][i][:2] != res[f - 1][i][:2]
            and abs(res[f][i][0] - res[f - 1][i][0]) > 1e-9]
    check('feet planted do not slide', not slid, str(slid[:3]))
    check('feet steps happen', any(res[f][0][2] > 0 for f in res) and any(res[f][1][2] > 0 for f in res))
    check('one foot at a time', not any(res[f][0][2] > 0 and res[f][1][2] > 0 for f in res))


@section
def test_audit():
    sc.frame_start, sc.frame_end = 1, 3
    a = geo.rounded_box('A', (0.4, 0.4, 0.4), 0.02)
    b = geo.rounded_box('B', (0.4, 0.4, 0.4), 0.02)
    a.location, b.location = (5, 0, 0.2), (5.2, 0, 0.2)       # overlapping boxes
    a['audit'] = 'solid,visible'
    b['audit'] = 'solid'
    foot = geo.rounded_box('foot', (0.1, 0.2, 0.05), 0.01)
    foot['audit'] = 'contact'
    for f, x, z in ((1, 0, 0.025), (2, 0.05, 0.025), (3, 0.05, 0.015)):   # slides, then sinks
        foot.location = (x, 0, z)
        foot.keyframe_insert('location', frame=f)
    bpy.context.view_layer.update()
    check('world_bbox', len(audit.world_bbox(a)) == 8)
    check('bbox_overlap', audit.bbox_overlap(a, b) and not audit.bbox_overlap(a, foot))
    dg = bpy.context.evaluated_depsgraph_get()
    check('world_verts', len(audit.world_verts(a, dg)[0]) > 8)
    check('mesh_bvh', audit.mesh_bvh(a, dg) is not None)
    check('lowest_z', abs(audit.lowest_z(a, dg)) < 1e-4)
    inter = audit.check_intersections(sc, [a, b], [1])
    check('intersections found', len(inter) == 1 and 'intersect' in inter[0], str(inter))
    check('intersections ignored', not audit.check_intersections(sc, [a, b], [1], ignore=[('A', 'B')]))
    cont = audit.check_contacts(sc, [foot])
    check('slide found', any('slide' in p for p in cont), str(cont))
    check('sink found', any('sink' in p for p in cont), str(cont))
    cam, _, _ = geo.camera('audit_cam', (0, -3, 0.5), (0, 0, 0.2), 50, scene=sc)
    off = audit.check_in_camera(sc, [a, foot], [1])
    check('off camera', len(off) == 1 and 'A' in off[0], str(off))
    check('tagged', {o.name for o in audit.tagged('solid', sc)} == {'A', 'B'})
    probs = audit.audit_scene(sc, [1, 2, 3])
    check('audit_scene', len(probs) >= 4, str(probs))
    s = audit.summary(probs)
    check('summary', 'intersect' in s and 'off-camera' in s and audit.summary([]).endswith('OK: no problem found'))
    check('audit main exit code', audit.main(['blender', '--', '--frames', '1-3']) == 1)
    for o in (a, b, foot, cam):
        o['audit'] = ''


@section
def test_render():
    check('total_ram_gb', render.total_ram_gb() > 0.5)
    check('safe_threads', 1 <= render.safe_threads() <= (os.cpu_count() or 1))
    check('pick_device CPU', render.pick_device('CPU') == 'CPU')
    if 0 < render.total_ram_gb() <= 8.5:   # never touch the GPU on small machines
        check('pick_device auto small', render.pick_device('auto') == 'CPU')
    else:
        check('enable_gpu bool', isinstance(render.enable_gpu(), bool))
    info = render.setup_cycles(sc, 'final', device='CPU', motion_blur=True, threads=4)
    check('setup_cycles', info['device'] == 'CPU' and sc.cycles.samples == 128 and sc.render.use_motion_blur
          and sc.view_settings.view_transform == 'AgX' and sc.render.threads == 4)
    render.setup_cycles(sc, 'preview', device='CPU', threads=4)
    check('setup_cycles preview', sc.cycles.samples == 24)
    sc.render.resolution_x = sc.render.resolution_y = 32
    sc.cycles.use_denoising = False
    sc.cycles.samples = 7
    out = os.path.join(TMP, 'still.png')
    sc.frame_set(1)
    render.preview_still(sc, out, samples=1, threads=4, frame=2)
    check('preview_still file', os.path.getsize(out) > 0)
    check('preview_still restores', sc.cycles.samples == 7 and sc.frame_current == 1)
    sc.cycles.samples = 1
    done = render.render_frames(sc, os.path.join(TMP, 'frames'), 1, 1)
    check('render_frames', len(done) == 1 and os.path.exists(done[0]))
    check('render_frames skips', render.render_frames(sc, os.path.join(TMP, 'frames'), 1, 1) == [])
    check('render main usage', render.main(['blender']) == 2)


print(f'[test] Blender {bpy.app.version_string}, bitpull_film {bitpull_film.__version__}')
if failures:
    print(f'[test] FAILED: {len(failures)}')
    for f in failures:
        print(' -', f)
    sys.exit(1)
print('[test] all checks passed')
sys.exit(0)
