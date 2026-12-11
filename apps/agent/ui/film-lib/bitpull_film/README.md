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
- `render.preview_still(scene, "previews/s1_120.png", samples=24, threads=4, frame=120)`
- `blender -b shots/s1.blend -t 4 -P src/bitpull_film/render.py -- preview 120 out.png` or `-- frames 57 60`
- Run one Blender at a time on small machines.
- Resources by other people (assets/ taken from BitPull's shared resources) contain their Python code: build with
  `bitpull blender …` instead of `blender …` (same arguments, paths inside this folder). It runs Blender in
  BitPull's sandbox, without network, when such resources are there; otherwise it is the normal Blender.

## compat: Blender 4.x / 5.x
- `compat.set_modifier_input(mod, "Radius", .02)` / `get_modifier_input` (5.x removed `mod["Socket_2"] = v`)
- `compat.scene_sequences(scene)`, `set_render_media_video(scene)`, `set_render_media_image`, `action_fcurves(action)`, `eevee_engine()`

Test: `blender -b --factory-startup -t 4 -P tests/test_bitpull_film.py` (from this folder).
