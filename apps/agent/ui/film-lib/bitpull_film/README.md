# bitpull_film 1.0.0

Helpers for short films made by code in Blender 5.3 (also 4.2+). Write only the film: story,
characters, shots. Use these for the rest. Only bpy, mathutils, bmesh and the standard library.

## Set up
Copy the `bitpull_film/` folder into your film's `src/`. In `src/build.py`:

```python
import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bitpull_film import geo, anim, audit, render, compat
geo.clear_scene()   # --factory-startup adds a cube, a camera and a light
```

## geo: shapes, materials, lights, cameras
- `geo.sdf_mesh('head', lambda p: geo.smin(geo.sd_sphere(p, (0,0,1), .2), geo.sd_capsule(p, (0,0,.6), (0,0,.9), .08), .05), (0,0,.9), (.3,.3,.5))` clean quad mesh on any SDF (`sd_sphere/ellipsoid/box/capsule/torus/cylinder`, `smin`, `smax`)
- `geo.rounded_box('desk', (1.2, .6, .05), .01, mat)`, `geo.sphere`, `geo.cylinder`, `geo.plane`, `geo.empty`, `geo.mesh_obj`
- `geo.displace_noise(obj, .01, 4)`, `geo.noise3(p)`, `geo.fbm(p, 3, 4)` organic surfaces
- `geo.pbr('skin', geo.hexcol('#E0AC8A'), rough=.45, rough_var=.1, subsurface=.3)` Principled BSDF with variation, bump, coat
- `geo.emissive('screen', color, 4)` glow that is not a light (no noise); `geo.world_color(scene, (.01,.01,.02))`
- `geo.light_rig(target=(0,0,.5), distance=3)` warm key, fill, cool rim; `geo.area_light(...)`, `geo.look_at(obj, target)`
- `cam, target, focus = geo.camera('cam_s1', (0,-3,1), (0,0,.5), lens=35, fstop=2.8, scene=scene)` animate the empties
- `geo.node / sock / link / set_in / new_material` short node-tree building

## anim: motion that never overshoots
Write each value as a function of the frame, then bake one LINEAR key per frame:
```python
anim.bake([cube], range(1, 121), lambda f: setattr(cube, 'location', anim.spline_vec(f, path)))
```
- `anim.keys(f, [(1, 0), (24, 1)])` eased between keys; `anim.spline(f, pts)` monotone cubic, flows through keys
- `anim.ramp(f, 10, 30)`, `smooth`, `smoother`, `ease_in`, `ease_out`, `lerp`
- `anim.spring(t)` pop-in with one soft overshoot; `anim.follow_through(values, freq=2, damp=.3)` lagging tails/antennas; `anim.wobble(t, seed)` handheld/idle
- `anim.key`, `key_prop(obj, 'fade', f, v)`, `show_between(obj, 10, 40)`, `linearize`, `constant`
- `anim.aim_at(head, target)`, `anim.damped_aim(...)` constraints
- `anim.FootPlanter([(.1, 0), (-.1, 0)]).solve(root_xy, frames)` feet stay planted, step one at a time
- `anim.lipsync(head, "//audio/line1.mp3", start_frame=48)` a talking character: give its mesh a shape key
  "mouth_open" (the mouth fully open) and it follows the voice's loudness; without it a separate mouth/jaw object is
  scaled on Z. Use it for every voice a character speaks (also in dubbed copies)

## audit: check before rendering
Tag objects in the film code: `obj["audit"] = "solid"` (must not go through others), `"contact"` (feet: no
sinking, no sliding), `"visible"` (must be in frame). Then:
```
blender -b shots/s1.blend -P src/bitpull_film/audit.py -- --frames 1-120 --step 2
```
Exit code 1 lists the problems. In code: `audit.check_intersections / check_contacts / check_in_camera`.

## render: safe settings
- `render.setup_cycles(scene, "preview"|"final", device="auto", motion_blur=True)` uses the CPU on machines with
  8 GB or less (GPU renders froze 8 GB Macs; the first Metal compile takes 20+ minutes), threads = cores - 2, AgX, denoise
- `render.preview_still(scene, "previews/s1_120.png", samples=24, threads=4, frame=120)` uses the engine chosen for the video
- `blender -b shots/s1.blend -t 4 -P src/bitpull_film/render.py -- preview 120 out.png` or `-- frames 57 60`
- Run one Blender at a time on small machines.
- Resources by other people (assets/ taken from BitPull's shared resources) contain their Python code: build with
  `bitpull blender …` instead of `blender …` (same arguments, paths inside this folder). It runs Blender in
  BitPull's sandbox, without network, when such resources are there; otherwise it is the normal Blender.

## compat: Blender 4.x / 5.x
- `compat.set_modifier_input(mod, "Radius", .02)` / `get_modifier_input` (5.x removed `mod["Socket_2"] = v`)
- `compat.scene_sequences(scene)`, `set_render_media_video(scene)`, `set_render_media_image`, `action_fcurves(action)`, `eevee_engine()`

## Every function, with its options
Nothing else is needed from the .py files: do not open them.
```
geo.srgb_to_linear(c)
geo.hexcol(h, alpha=1.0)
geo.noise3(p, scale=1.0, seed=0)
geo.fbm(p, scale=1.0, octaves=4, gain=0.5, seed=0)
geo.sd_sphere(p, c, r)
geo.sd_ellipsoid(p, c, r)
geo.sd_box(p, c, half, r=0.0)
geo.sd_capsule(p, a, b, r)
geo.sd_torus(p, c, major, minor)
geo.sd_cylinder(p, c, r, half_h, round_r=0.0)
geo.smin(a, b, k)
geo.smax(a, b, k)
geo.link_obj(obj, coll=None)
geo.clear_scene()
geo.empty(name, loc=(0, 0, 0), parent=None, size=0.05, coll=None)
geo.mesh_obj(name, verts, faces, mat=None, smooth=False, coll=None)
geo.bm_to_obj(name, bm, mat=None, smooth=True, coll=None)
geo.quad_sphere_bm(level=8)
geo.sphere(name, radius, mat=None, level=8, coll=None)
geo.rounded_box(name, size, radius, mat=None, segments=4, coll=None)
geo.cylinder(name, r, h, mat=None, verts=32, coll=None, r_top=None)
geo.plane(name, w, h, mat=None, coll=None, facing='Z')
geo.sdf_mesh(name, sdf, center, radius, level=10, iters=25, relax=0.5, mat=None, coll=None)
geo.displace_noise(obj, amount=0.01, scale=4.0, seed=0, octaves=3)
geo.node(tree, kind, loc=(0, 0), **props)
geo.sock(n, key, out=False)
geo.link(tree, a, b)
geo.set_in(n, key, value)
geo.new_material(name)
geo.pbr(name, color, rough=0.5, metal=0.0, rough_var=0.0, color_var=0.0, var_scale=8.0, bump=0.0, bump_scale=40.0, coat=0.0, subsurface=0.0, sss_radius=(1.0, 0.4, 0.25), sss_scale=0.02, emission=None, emission_strength=0.0)
geo.emissive(name, color, strength=5.0)
geo.no_light(mat)
geo.world_color(scene, color=(0.01, 0.012, 0.02), strength=1.0)
geo.look_at(obj, target, up='Y')
geo.area_light(name, loc, target, size=1.0, energy=50.0, color=(1, 1, 1), size_y=None, coll=None)
geo.light_rig(target=(0, 0, 0.5), distance=3.0, key_energy=80.0, warm=(1.0, 0.78, 0.6), cool=(0.6, 0.75, 1.0), coll=None)
geo.camera(name, loc, target, lens=35.0, fstop=None, focus=None, coll=None, scene=None)
anim.clamp01(x)
anim.smooth(x)
anim.smoother(x)
anim.ease_in(x, p=2.0)
anim.ease_out(x, p=2.0)
anim.ramp(f, f0, f1, fn=smooth)
anim.lerp(a, b, t)
anim.keys(f, pts, fn=smooth)
anim.spline(f, pts)
anim.spline_vec(f, pts)
anim.spring(t, freq=2.2, damp=5.0)
anim.follow_through(values, freq=2.0, damp=0.35, fps=24)
anim.wobble(t, seed=0.0)
anim.key(obj, path, frame, value=None, index=-1)
anim.key_prop(obj, prop, frame, value)
anim.bake(objects, frames, update, paths=('location', 'rotation_euler'))
anim.linearize(objects)
anim.constant(objects, paths=('hide_render', 'hide_viewport'))
anim.show_between(obj, f_on, f_off)
anim.aim_at(obj, target, track='TRACK_NEGATIVE_Z', up='UP_Y', influence=1.0)
anim.damped_aim(obj, target, track='TRACK_NEGATIVE_Z', influence=1.0)
anim.mouth_levels(samples, rate, fps, smooth_frames=1)
anim.lipsync(obj, sound_path, start_frame=1, key_name='mouth_open', gain=1.0, fps=None)
render.total_ram_gb()
render.safe_threads(leave_free=2)
render.enable_gpu()
render.pick_device(device='auto', ram_limit_gb=8.5)
render.setup_cycles(scene, quality='preview', device='auto', motion_blur=False, threads=None, samples=None, look='AgX - Medium High Contrast')
render.film_engine()
render.preview_still(scene, out_png, samples=24, threads=4, frame=None, percent=100, engine='auto')
render.render_frames(scene, out_dir, first, last, skip_existing=True)
compat.is_blender5()
compat.gn_inputs(node_group)
compat.set_modifier_input(mod, name_or_identifier, value)
compat.get_modifier_input(mod, name_or_identifier)
compat.scene_sequences(scene, all_levels=False)
compat.set_render_media_video(scene, container='MPEG4', codec='H264', audio=True)
compat.set_render_media_image(scene, file_format='PNG', color_mode='RGB')
compat.action_fcurves(action)
compat.eevee_engine()
compat.material_tree(mat)
compat.set_blended(mat)
compat.shade_smooth(mesh, sharp_angle_deg=None)
assets.assets_dir()
assets.file(rel)
assets.image(rel, non_color=False)
assets.import_gltf(rel)
assets.pbr_material(name, maps, scale=1.0)
assets.world_hdri(rel, strength=1.0, rotation_deg=0.0, scene=None)
assets.sound(rel)
assets.folder(name)
assets.info(name)
assets.build_from(d, **options)
assets.use(name, **options)
assets.objects_of(made)
assets.bounds(objs)
assets.place(made, location=(0, 0, 0), height=None, rotation_deg=0.0)
assets.preview(asset_folder, out_dir, size=512, samples=16)
audit.world_bbox(obj)
audit.bbox_overlap(a, b, margin=0.0)
audit.world_verts(obj, depsgraph)
audit.mesh_bvh(obj, depsgraph)
audit.lowest_z(obj, depsgraph)
audit.check_intersections(scene, objects, frames=None, ignore=())
audit.check_contacts(scene, objects, frames=None, floor_z=0.0, sink_tol=0.003, slide_tol=0.002, planted_height=0.003)
audit.check_in_camera(scene, objects, frames=None, camera=None, margin=0.0)
audit.tagged(tag, scene=None)
audit.audit_scene(scene=None, frames=None, floor_z=0.0, ignore=())
audit.summary(problems, examples=4)
```

Test: `blender -b --factory-startup -t 4 -P tests/test_bitpull_film.py` (from this folder).
