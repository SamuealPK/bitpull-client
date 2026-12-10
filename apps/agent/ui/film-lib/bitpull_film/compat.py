"""Small helpers that hide API changes between Blender 4.2+ and 5.x.

Checked on Blender 5.3. What changed and is handled here:
- Geometry Nodes modifier inputs: `mod["Socket_2"] = v` (4.x) became
  `mod.properties.inputs.Socket_2.value = v` (5.x); the old way raises an error in 5.x.
- Video sequencer: `sequence_editor.sequences` (4.x) became `.strips` (4.4+, only name in 5.x).
- Video output: 5.x needs `image_settings.media_type = 'VIDEO'` before `file_format = 'FFMPEG'`.
- Actions: `action.fcurves` is gone in 5.x (layered actions: layers -> strips -> channelbags).
- Materials: in 5.x a new material already has a node tree and `use_nodes` is deprecated.
- EEVEE engine id: 'BLENDER_EEVEE_NEXT' in 4.2-4.4, 'BLENDER_EEVEE' again in 5.x.
- Transparent EEVEE materials: `blend_method` became `surface_render_method` (4.2+).
"""
import bpy

VERSION = bpy.app.version


def is_blender5():
    """True on Blender 5.0 or newer."""
    return VERSION >= (5, 0, 0)


def gn_inputs(node_group):
    """Map input socket name -> identifier ('Radius' -> 'Socket_2') of a Geometry Nodes group."""
    return {i.name: i.identifier for i in node_group.interface.items_tree
            if getattr(i, 'item_type', 'SOCKET') == 'SOCKET' and i.in_out == 'INPUT'}


def _identifier(mod, key):
    """Accept a socket name or identifier and return the identifier."""
    if mod.node_group is None:
        raise ValueError(f'modifier {mod.name} has no node group')
    names = gn_inputs(mod.node_group)
    if key in names:
        return names[key]
    if key in names.values():
        return key
    raise KeyError(f'{key!r} is not an input of {mod.node_group.name}: {sorted(names)}')


def set_modifier_input(mod, name_or_identifier, value):
    """Set a Geometry Nodes modifier input by socket name or identifier (4.x and 5.x)."""
    ident = _identifier(mod, name_or_identifier)
    props = getattr(mod, 'properties', None)
    if props is not None and hasattr(props, 'inputs'):
        getattr(props.inputs, ident).value = value
    else:
        mod[ident] = value
    mod.id_data.update_tag()   # 4.x does not re-evaluate by itself after mod[id] = v


def get_modifier_input(mod, name_or_identifier):
    """Read a Geometry Nodes modifier input by socket name or identifier (4.x and 5.x)."""
    ident = _identifier(mod, name_or_identifier)
    props = getattr(mod, 'properties', None)
    if props is not None and hasattr(props, 'inputs'):
        return getattr(props.inputs, ident).value
    return mod[ident]


def scene_sequences(scene, all_levels=False):
    """The strips of the video sequencer (creates the editor); `sequences` or `strips`."""
    ed = scene.sequence_editor or scene.sequence_editor_create()
    if hasattr(ed, 'strips'):
        return ed.strips_all if all_levels else ed.strips
    return ed.sequences_all if all_levels else ed.sequences


def set_render_media_video(scene, container='MPEG4', codec='H264', audio=True):
    """Make the scene render an MP4 (H.264, AAC audio) on 4.x and 5.x."""
    ims = scene.render.image_settings
    if hasattr(ims, 'media_type'):
        ims.media_type = 'VIDEO'
    ims.file_format = 'FFMPEG'
    ff = scene.render.ffmpeg
    ff.format = container
    ff.codec = codec
    if hasattr(ff, 'constant_rate_factor'):
        ff.constant_rate_factor = 'HIGH'
    ff.audio_codec = 'AAC' if audio else 'NONE'


def set_render_media_image(scene, file_format='PNG', color_mode='RGB'):
    """Make the scene render still images (PNG by default) on 4.x and 5.x."""
    ims = scene.render.image_settings
    if hasattr(ims, 'media_type'):
        ims.media_type = 'IMAGE'
    ims.file_format = file_format
    ims.color_mode = color_mode


def action_fcurves(action):
    """All F-curves of an action: `action.fcurves` (old) or layered channelbags (4.4+/5.x)."""
    if action is None:
        return []
    out = []
    for layer in getattr(action, 'layers', []):
        for strip in layer.strips:
            for bag in getattr(strip, 'channelbags', []):
                out += list(bag.fcurves)
    if not out and hasattr(action, 'fcurves'):
        out = list(action.fcurves)
    return out


def eevee_engine():
    """The EEVEE engine id for this Blender version."""
    items = bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items.keys()
    return 'BLENDER_EEVEE_NEXT' if 'BLENDER_EEVEE_NEXT' in items else 'BLENDER_EEVEE'


def material_tree(mat):
    """The node tree of a material, turning nodes on only where still needed (4.x)."""
    if mat.node_tree is None:
        mat.use_nodes = True
    return mat.node_tree


def set_blended(mat):
    """Let EEVEE draw a material see-through (Cycles needs nothing)."""
    if hasattr(mat, 'surface_render_method'):
        mat.surface_render_method = 'BLENDED'
    elif hasattr(mat, 'blend_method'):
        mat.blend_method = 'BLEND'


def shade_smooth(mesh, sharp_angle_deg=None):
    """Smooth shading, optionally keeping edges sharper than an angle (4.1+ API)."""
    import math
    mesh.shade_smooth()
    if sharp_angle_deg is not None and hasattr(mesh, 'set_sharp_from_angle'):
        mesh.set_sharp_from_angle(angle=math.radians(sharp_angle_deg))
