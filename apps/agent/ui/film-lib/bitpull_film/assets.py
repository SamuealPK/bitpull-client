"""Resources: characters, places, objects, materials, skies and sounds made once and reused (BitPull, 2026-12-09).

A resource is a folder (in a video: <video>/assets/<name>/) with asset.json, build.py, README.md, preview/ and
files/. Its build.py defines `build(**options)`, which makes the thing in the open scene and returns what it made
(an object, a list of objects, a material, or None for a sky). Use one in a film's code:

    from bitpull_film import assets
    fox = assets.use("red-fox", color="#d2691e")          # whatever its build() returns
    assets.place(fox, location=(0, 0, 0), height=0.6)      # move and scale what it made

A resource's own code may not open files, import other modules or call Blender's file operators (BitPull checks
it). To read its own files (models, textures, skies, sounds) it calls the helpers below, which only reach its files/:

    assets.file("files/fur.png")          path of one of its files
    assets.image("files/fur.png")         a Blender image
    assets.import_gltf("files/fox.glb")   the objects of a glTF model
    assets.pbr_material("Bark", {"color": "files/bark_diff.jpg", "roughness": "files/bark_rough.jpg", "normal": "files/bark_nor.jpg"})
    assets.world_hdri("files/sky.hdr", strength=1.0)
"""
import importlib.util
import json
import math
import os
import sys

import bpy
from mathutils import Vector

from . import compat

_STACK = []  # folders of the resources being built (one may use another)


def assets_dir():
    """<video>/assets, found from this module (<video>/src/bitpull_film/assets.py) or BITPULL_ASSETS."""
    env = os.environ.get('BITPULL_ASSETS')
    if env:
        return env
    return os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'assets'))


def _root():
    if not _STACK:
        raise RuntimeError('assets.file() and the other loaders work inside a resource\'s build(), called by assets.use()')
    return _STACK[-1]


def file(rel):
    """Absolute path of one of the resource's own files (only inside its files/ folder)."""
    root = _root()
    base = os.path.realpath(os.path.join(root, 'files'))
    p = os.path.realpath(os.path.join(root, rel))
    if not p.startswith(base + os.sep):
        raise ValueError(f'{rel}: a resource reads only its own files/ folder')
    if not os.path.isfile(p):
        raise FileNotFoundError(rel)
    return p


def image(rel, non_color=False):
    """One of its pictures as a Blender image (non_color for roughness, normal and other data maps)."""
    img = bpy.data.images.load(file(rel), check_existing=True)
    if non_color:
        img.colorspace_settings.name = 'Non-Color'
    return img


def import_gltf(rel):
    """Imports one of its glTF models (.glb or .gltf); returns the new objects."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=file(rel))
    return [o for o in bpy.data.objects if o not in before]


def pbr_material(name, maps, scale=1.0):
    """A Principled material from texture maps: keys color, roughness, metallic, normal, ao (paths in files/)."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    coord = nt.nodes.new('ShaderNodeTexCoord')
    mapping = nt.nodes.new('ShaderNodeMapping')
    mapping.inputs['Scale'].default_value = (scale, scale, scale)
    nt.links.new(coord.outputs['UV'], mapping.inputs['Vector'])

    def tex(rel, data):
        t = nt.nodes.new('ShaderNodeTexImage')
        t.image = image(rel, non_color=data)
        nt.links.new(mapping.outputs['Vector'], t.inputs['Vector'])
        return t

    if maps.get('color'):
        c = tex(maps['color'], False)
        if maps.get('ao'):
            ao = tex(maps['ao'], True)
            mix = nt.nodes.new('ShaderNodeMix')
            mix.data_type = 'RGBA'
            mix.blend_type = 'MULTIPLY'
            mix.inputs['Factor'].default_value = 1.0
            nt.links.new(c.outputs['Color'], mix.inputs[6])
            nt.links.new(ao.outputs['Color'], mix.inputs[7])
            nt.links.new(mix.outputs[2], bsdf.inputs['Base Color'])
        else:
            nt.links.new(c.outputs['Color'], bsdf.inputs['Base Color'])
    if maps.get('roughness'):
        nt.links.new(tex(maps['roughness'], True).outputs['Color'], bsdf.inputs['Roughness'])
    if maps.get('metallic'):
        nt.links.new(tex(maps['metallic'], True).outputs['Color'], bsdf.inputs['Metallic'])
    if maps.get('normal'):
        nm = nt.nodes.new('ShaderNodeNormalMap')
        nt.links.new(tex(maps['normal'], True).outputs['Color'], nm.inputs['Color'])
        nt.links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
    return mat


def world_hdri(rel, strength=1.0, rotation_deg=0.0, scene=None):
    """Lights the scene with one of its HDR skies; returns the world."""
    scene = scene or bpy.context.scene
    world = bpy.data.worlds.new('Sky')
    world.use_nodes = True
    nt = world.node_tree
    bg = next(n for n in nt.nodes if n.type == 'BACKGROUND')
    env = nt.nodes.new('ShaderNodeTexEnvironment')
    env.image = image(rel)
    coord = nt.nodes.new('ShaderNodeTexCoord')
    mapping = nt.nodes.new('ShaderNodeMapping')
    mapping.inputs['Rotation'].default_value[2] = math.radians(rotation_deg)
    nt.links.new(coord.outputs['Generated'], mapping.inputs['Vector'])
    nt.links.new(mapping.outputs['Vector'], env.inputs['Vector'])
    nt.links.new(env.outputs['Color'], bg.inputs['Color'])
    bg.inputs['Strength'].default_value = strength
    scene.world = world
    return world


def sound(rel):
    """Path of one of its sounds (for the video's sounds, or compat's sequencer helpers)."""
    return file(rel)


def folder(name):
    """The folder of a resource of this video."""
    d = os.path.join(assets_dir(), name)
    if not os.path.isfile(os.path.join(d, 'asset.json')):
        raise FileNotFoundError(f'resource "{name}" is not in {assets_dir()}: add it with BitPull (video_asset_use)')
    return d


def info(name):
    """A resource's asset.json."""
    with open(os.path.join(folder(name), 'asset.json'), encoding='utf-8') as f:
        return json.load(f)


def build_from(d, **options):
    """Runs the build() of the resource in folder d; returns what it returns."""
    with open(os.path.join(d, 'asset.json'), encoding='utf-8') as f:
        manifest = json.load(f)
    entry = os.path.join(d, manifest.get('entry', 'build.py'))
    local = [f[:-3] for f in os.listdir(d) if f.endswith('.py')]
    saved = {m: sys.modules.pop(m) for m in local if m in sys.modules}
    sys.path.insert(0, d)
    _STACK.append(d)
    try:
        spec = importlib.util.spec_from_file_location(f'bitpull_asset_{manifest["name"].replace("-", "_")}', entry)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        if not hasattr(mod, 'build'):
            raise AttributeError(f'{entry} has no build()')
        return mod.build(**options)
    finally:
        _STACK.pop()
        sys.path.remove(d)
        for m in local:
            sys.modules.pop(m, None)
        sys.modules.update(saved)


def use(name, **options):
    """Builds a resource of this video in the open scene; returns what its build() returns."""
    return build_from(folder(name), **options)


def objects_of(made):
    """The objects a build() returned (an object, a list, or anything else: none)."""
    if isinstance(made, bpy.types.Object):
        return [made]
    if isinstance(made, (list, tuple)):
        return [o for o in made if isinstance(o, bpy.types.Object)]
    return []


def bounds(objs):
    """World-space (min, max) corners of the objects and their children, or None."""
    pts = []
    seen = set()
    stack = list(objs)
    while stack:
        o = stack.pop()
        if o.name in seen:
            continue
        seen.add(o.name)
        stack.extend(o.children)
        if o.type in {'MESH', 'CURVE', 'SURFACE', 'META', 'FONT', 'CURVES', 'POINTCLOUD', 'VOLUME', 'GREASEPENCIL', 'EMPTY', 'ARMATURE'}:
            pts.extend(o.matrix_world @ Vector(c) for c in o.bound_box)
    if not pts:
        return None
    return (Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts))),
            Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts))))


def place(made, location=(0, 0, 0), height=None, rotation_deg=0.0):
    """Moves what a resource made so its base sits at `location`, optionally scaled to `height` metres."""
    objs = [o for o in objects_of(made) if o.parent is None]
    if not objs:
        return made
    bpy.context.view_layer.update()
    b = bounds(objs)
    if b is None:
        return made
    lo, hi = b
    s = (height / max(1e-6, hi.z - lo.z)) if height else 1.0
    base = Vector(((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, lo.z))
    for o in objs:
        o.location = (o.location - base) * s + Vector(location)
        o.scale = o.scale * s
        o.rotation_euler.z += math.radians(rotation_deg)
    return made


# ---------------------------------------------------------------- pictures and facts for publishing


def _clear():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)


def _stats(objs, before_actions, scene):
    deps = bpy.context.evaluated_depsgraph_get()
    polys = 0
    mats = set()
    meshes = 0
    for o in scene.objects:
        if o.type == 'MESH':
            meshes += 1
            ev = o.evaluated_get(deps)
            try:
                polys += len(ev.data.polygons)
            except Exception:  # noqa: BLE001
                pass
            for s in o.material_slots:
                if s.material:
                    mats.add(s.material.name)
    actions = [a for a in bpy.data.actions if a.name not in before_actions]
    frames = 0
    for a in actions:
        frames = max(frames, int(a.frame_range[1] - a.frame_range[0]))
    return {'objects': len(scene.objects), 'polygons': polys, 'materials': len(mats), 'animations': len(actions), 'frames': frames}


def preview(asset_folder, out_dir, size=512, samples=16):
    """Builds the resource in an empty scene and renders up to 4 pictures of it into out_dir (front, side, back,
    three-quarter), with stats.json. A material is shown on a sphere, a sky on two spheres, a sound as its title."""
    os.makedirs(out_dir, exist_ok=True)
    _clear()
    scene = bpy.context.scene
    before_actions = {a.name for a in bpy.data.actions}
    world_before = scene.world
    made = build_from(asset_folder)
    with open(os.path.join(asset_folder, 'asset.json'), encoding='utf-8') as f:
        manifest = json.load(f)
    objs = objects_of(made)
    if isinstance(made, bpy.types.Material):
        bpy.ops.mesh.primitive_uv_sphere_add(radius=1, segments=64, ring_count=32)
        s = bpy.context.active_object
        bpy.ops.object.shade_smooth()
        s.data.materials.append(made)
        objs = [s]
    elif not objs and scene.world is not world_before:
        for x, metal in ((-1.2, 1.0), (1.2, 0.0)):
            bpy.ops.mesh.primitive_uv_sphere_add(radius=1, location=(x, 0, 0), segments=64, ring_count=32)
            o = bpy.context.active_object
            bpy.ops.object.shade_smooth()
            m = bpy.data.materials.new('probe')
            m.use_nodes = True
            b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
            b.inputs['Metallic'].default_value = metal
            b.inputs['Roughness'].default_value = 0.05 if metal else 0.5
            o.data.materials.append(m)
            objs.append(o)
    elif not objs:
        objs = [o for o in scene.objects if o.type not in {'CAMERA', 'LIGHT'}]
    if not objs:
        bpy.ops.object.text_add()
        t = bpy.context.active_object
        t.data.body = manifest.get('title', manifest.get('name', ''))[:40]
        t.data.align_x = 'CENTER'
        t.data.align_y = 'CENTER'
        t.rotation_euler.x = math.radians(90)
        objs = [t]
    bpy.context.view_layer.update()
    b = bounds(objs) or (Vector((-1, -1, -1)), Vector((1, 1, 1)))
    centre = (b[0] + b[1]) / 2
    radius = max(0.05, (b[1] - b[0]).length / 2)
    stats = _stats(objs, before_actions, scene)
    if scene.world is None or scene.world is world_before:
        w = scene.world or bpy.data.worlds.new('Preview')
        w.use_nodes = True
        bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
        bg.inputs['Color'].default_value = (0.18, 0.19, 0.21, 1)
        bg.inputs['Strength'].default_value = 1.0
        scene.world = w
        for loc, energy in (((3, -3, 4), 800), ((-4, -2, 2), 300), ((0, 4, 3), 400)):
            ld = bpy.data.lights.new('key', 'AREA')
            ld.energy = energy * radius * radius
            ld.size = radius * 2
            lo = bpy.data.objects.new('key', ld)
            lo.location = centre + Vector(loc) * radius
            lo.rotation_euler = (centre - lo.location).to_track_quat('-Z', 'Y').to_euler()
            scene.collection.objects.link(lo)
    cam_data = bpy.data.cameras.new('cam')
    cam_data.lens = 50
    cam = bpy.data.objects.new('cam', cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    r = scene.render
    r.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = samples
    try:
        scene.cycles.use_denoising = True
    except Exception:  # noqa: BLE001
        pass
    r.resolution_x = r.resolution_y = size
    r.resolution_percentage = 100
    r.image_settings.file_format = 'PNG'
    r.film_transparent = False
    frame = scene.frame_start
    if stats['frames']:
        frame = int(scene.frame_start + stats['frames'] / 3)
    scene.frame_set(frame)
    dist = radius / math.tan(cam_data.angle / 2) * 1.15
    written = []
    for i, (yaw, pitch) in enumerate(((0, 8), (90, 8), (180, 8), (35, 25))):
        d = Vector((math.sin(math.radians(yaw)) * math.cos(math.radians(pitch)), -math.cos(math.radians(yaw)) * math.cos(math.radians(pitch)), math.sin(math.radians(pitch))))
        cam.location = centre + d * dist
        cam.rotation_euler = (centre - cam.location).to_track_quat('-Z', 'Y').to_euler()
        out = os.path.join(out_dir, f'{i + 1}.png')
        r.filepath = out
        bpy.ops.render.render(write_still=True)
        written.append(out)
    with open(os.path.join(out_dir, 'stats.json'), 'w', encoding='utf-8') as f:
        json.dump(stats, f)
    return written, stats


def main(argv):
    """blender -b --factory-startup -P runner.py -- '{"asset": "...", "out": "..."}' (see BitPull's assets.ts)."""
    args = json.loads(argv[argv.index('--') + 1])
    preview(args['asset'], args['out'], size=int(args.get('size', 512)), samples=int(args.get('samples', 16)))


_ = compat  # the module is imported for its side effect of loading compat first
