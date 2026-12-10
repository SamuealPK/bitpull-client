"""Checks to run before rendering: they measure what eyes miss on a few preview stills.

- objects that go through each other (evaluated meshes, BVH overlap)
- contacts (feet, wheels, objects on a table) sinking under the floor or sliding while planted
- objects that should be seen but are fully outside the camera frame

Every check returns a list of problems as plain text ('f12 sink: foot_L 4.1 mm under the floor').

As a script, it reads tags from each object's custom property "audit" (comma separated:
"solid", "contact", "visible"), e.g. in the film code `obj["audit"] = "solid,contact"`:
    blender -b shots/s1.blend -P src/bitpull_film/audit.py -- [--frames 1-120] [--step 2] [--floor 0]
Exit code 1 when a problem is found.
"""
import sys
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree


def world_bbox(obj):
    """The 8 corners of an object's bounding box in world space."""
    return [obj.matrix_world @ Vector(c) for c in obj.bound_box]


def bbox_overlap(a, b, margin=0.0):
    """True when the world bounding boxes of two objects overlap (cheap first test)."""
    ca, cb = world_bbox(a), world_bbox(b)
    for i in range(3):
        if max(v[i] for v in ca) + margin < min(v[i] for v in cb):
            return False
        if max(v[i] for v in cb) + margin < min(v[i] for v in ca):
            return False
    return True


def world_verts(obj, depsgraph):
    """Vertices (world space) and faces of the evaluated object (modifiers applied)."""
    ev = obj.evaluated_get(depsgraph)
    me = ev.to_mesh()
    mw = ev.matrix_world
    verts = [mw @ v.co for v in me.vertices]
    faces = [tuple(p.vertices) for p in me.polygons]
    ev.to_mesh_clear()
    return verts, faces


def mesh_bvh(obj, depsgraph):
    """BVH tree of the evaluated mesh in world space (None for objects without faces)."""
    verts, faces = world_verts(obj, depsgraph)
    return BVHTree.FromPolygons(verts, faces) if faces else None


def lowest_z(obj, depsgraph):
    """Lowest world Z of the evaluated mesh (or of the origin for non-mesh objects)."""
    if obj.type != 'MESH':
        return obj.matrix_world.translation.z
    verts, _ = world_verts(obj, depsgraph)
    return min(v.z for v in verts) if verts else obj.matrix_world.translation.z


def _frames(scene, frames):
    """Default frame list: the whole scene range."""
    return list(frames) if frames is not None else list(range(scene.frame_start, scene.frame_end + 1))


def check_intersections(scene, objects, frames=None, ignore=()):
    """Pairs of objects whose surfaces cross each other; ignore = pairs of names allowed to touch."""
    allowed = {frozenset(p) for p in ignore}
    problems = []
    for f in _frames(scene, frames):
        scene.frame_set(f)
        dg = bpy.context.evaluated_depsgraph_get()
        trees = {}
        for i, a in enumerate(objects):
            for b in objects[i + 1:]:
                if frozenset((a.name, b.name)) in allowed or not bbox_overlap(a, b):
                    continue
                for o in (a, b):
                    if o.name not in trees:
                        trees[o.name] = mesh_bvh(o, dg)
                ta, tb = trees[a.name], trees[b.name]
                if ta and tb and ta.overlap(tb):
                    problems.append(f'f{f} intersect: {a.name} and {b.name} go through each other')
    return problems


def check_contacts(scene, objects, frames=None, floor_z=0.0, sink_tol=0.003, slide_tol=0.002,
                   planted_height=0.003):
    """Contacts (feet, wheels...) sinking below floor_z, or sliding while planted on it.

    Planted = lowest point within planted_height of the floor on two frames in a row;
    sliding = the object's origin moved more than slide_tol (metres) in X/Y meanwhile.
    """
    problems, prev = [], {}
    for f in _frames(scene, frames):
        scene.frame_set(f)
        dg = bpy.context.evaluated_depsgraph_get()
        for o in objects:
            low = lowest_z(o, dg)
            pos = o.evaluated_get(dg).matrix_world.translation.copy()
            if low < floor_z - sink_tol:
                problems.append(f'f{f} sink: {o.name} {(floor_z - low) * 1000:.1f} mm under the floor')
            if o.name in prev:
                p_pos, p_low = prev[o.name]
                planted = low - floor_z < planted_height and p_low - floor_z < planted_height
                slide = (pos.xy - p_pos.xy).length
                if planted and slide > slide_tol:
                    problems.append(f'f{f} slide: {o.name} slides {slide * 1000:.1f} mm while planted')
            prev[o.name] = (pos, low)
    return problems


def check_in_camera(scene, objects, frames=None, camera=None, margin=0.0):
    """Objects completely outside the camera frame (or behind it); margin widens the frame (0..1)."""
    from bpy_extras.object_utils import world_to_camera_view
    problems = []
    for f in _frames(scene, frames):
        scene.frame_set(f)
        cam = camera or scene.camera
        if cam is None:
            return ['no camera in the scene']
        for o in objects:
            seen = False
            for c in world_bbox(o) + [o.matrix_world.translation]:
                x, y, z = world_to_camera_view(scene, cam, c)
                if z > 0 and -margin <= x <= 1 + margin and -margin <= y <= 1 + margin:
                    seen = True
                    break
            if not seen:
                problems.append(f'f{f} off-camera: {o.name} is not in the frame of {cam.name}')
    return problems


def tagged(tag, scene=None):
    """Objects of the scene whose custom property "audit" contains tag."""
    scene = scene or bpy.context.scene
    return [o for o in scene.objects
            if tag in [t.strip() for t in str(o.get('audit', '')).split(',')]]


def audit_scene(scene=None, frames=None, floor_z=0.0, ignore=()):
    """Run every check on the objects tagged "solid", "contact" and "visible"."""
    scene = scene or bpy.context.scene
    solid = [o for o in tagged('solid', scene) if o.type == 'MESH']
    problems = check_intersections(scene, solid, frames, ignore) if len(solid) > 1 else []
    problems += check_contacts(scene, tagged('contact', scene), frames, floor_z)
    problems += check_in_camera(scene, tagged('visible', scene), frames)
    return problems


def summary(problems, examples=4):
    """Short text: count per kind of problem with a few examples, or 'OK'."""
    if not problems:
        return '[audit] OK: no problem found'
    kinds = {}
    for p in problems:
        kinds.setdefault(p.split(' ', 2)[1].rstrip(':'), []).append(p)
    lines = [f'[audit] {len(problems)} problems']
    for k, lst in kinds.items():
        lines.append(f'[audit] {k}: {len(lst)}, e.g. ' + '; '.join(lst[:examples]))
    return '\n'.join(lines)


def main(argv):
    """Command line entry: parse --frames a-b, --step n, --floor z after '--'."""
    args = argv[argv.index('--') + 1:] if '--' in argv else []
    opt = dict(zip(args[::2], args[1::2]))
    sc = bpy.context.scene
    a, b = sc.frame_start, sc.frame_end
    if '--frames' in opt:
        a, b = (int(x) for x in opt['--frames'].split('-'))
    frames = range(a, b + 1, int(opt.get('--step', 1)))
    problems = audit_scene(sc, frames, float(opt.get('--floor', 0.0)))
    print(f'[audit] frames {a}-{b}: solid={len(tagged("solid"))} contact={len(tagged("contact"))} '
          f'visible={len(tagged("visible"))}')
    print(summary(problems), flush=True)
    return 1 if problems else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
