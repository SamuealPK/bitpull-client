---
name: make-film
description: Makes a short animated film in Blender entirely by code (models, fur, rig, animation, lights, cameras, finishing, sound) from the person's description and their reference images and sounds, then renders it on BitPull and puts it together into an MP4. Use in a BitPull video folder (with film.json), or when the person asks to make a video, an animation or a short film, or to change a shot of one.
---
# Making a film by code

The method of the short "Keep Warm" (github.com/awesomeguy2323/keep-warm): one written brief, no hand-made or downloaded assets, everything built by Python driving Blender, checked with measurements, rendered within a time budget. Work in the video's folder; `film.json` is the source of truth.

## 1. Read before you build
- Read `film.json`: `brief` (what happens), `format` (size, fps, seconds), `references` (images from the person's media library with a role: character, setting, style, object), `sounds`, `shots`, `changes`.
- Look at every reference image (in BitPull Projects `{"action":"view_image","path":"...","question":"..."}`; other AI apps open the file): note shapes, proportions, colours, materials, light, mood. A character image fixes the character's look; a setting image the place and its light; a style image the palette and the grade. You do not copy pixels: you build something that reads like them.
- Find Blender: `blender --version` (or /Applications/Blender.app/Contents/MacOS/Blender). Use the version that renders it: BitPull's image has Blender 5.3; avoid features newer than that.

## 2. Plan and agree
- Write the shots into `film.json` → `shots`: `{ "id": "s1", "title": "...", "file": "shots/s1.blend", "seconds": 3, "status": "planned" }`. Short films: 3 to 8 shots, 2 to 5 seconds each.
- Tell the person the plan in a few lines (what each shot shows, camera, mood) and wait for their yes.

## 3. Build with code, in modules (like Keep Warm)
- `src/geo.py`: helpers — noise, signed distance fields (SDF), quad meshes shrink-wrapped onto SDFs and relaxed, a fur groomer (curves with density, length and clumping maps).
- `src/character.py`: the character sculpted from SDFs to match the reference (proportions first), eyes with a separate cornea, fur or skin material, an armature with simple controls and shape keys for the face.
- `src/world.py`: the setting — terrain with displacement, sky or world light, atmosphere, props, weather.
- `src/anim.py`: animation tools — splines that do not overshoot, spring follow-through, feet that plant, eyes that aim at a target.
- `src/film.py`: one function per shot that builds its scene (character, world, camera, lights, animation) and saves `shots/<id>.blend` with the frame range of that shot (frames numbered across the film: shot 1 frames 1–72, shot 2 frames 73–…).
- A shell or Python entry that rebuilds any shot: `blender -b --factory-startup -P src/build.py -- s2`.
- Cycles. Realism comes from: physically sensible materials (Principled BSDF, subsurface for skin and snow, roughness variation), soft area lights and a strong key/rim contrast, depth of field, motion blur, AgX view transform, a little grain in finishing.

## 4. Look, measure, fix (before any long render)
- Make one preview still per shot at low samples (16–32, denoised) into `previews/<id>.png` and set `shots[].preview`. Look at each next to the references and fix what differs. Show the stills to the person.
- Measure what eyes miss (like Keep Warm's `audit.py`): parts passing through each other, feet sliding or sinking, contacts that miss. Fix with geometry, not by hiding it.
- Speed (a render must fit the computers the person has): detail only where the camera looks; materials with emission must not become lights by accident; heavy shader work only for camera rays; fake fog and glow in the material instead of volumetrics; denoise.

## 5. Render on BitPull and put it together
- Mark built shots `"status": "built"`. Render on the person's own computers (free; Macs too): in BitPull Projects the action `{"action":"video_render"}` (one shot: `"shots":["s2"]`), followed with `{"action":"video_status"}`; from another AI app the `bitpull_video` tool, actions `video_render` and `video_info`.
- When it is done the shots are put together, in order, with the sounds of `film.json` into `output/<name>.mp4`. To change only the sounds or the order, `make_video` again (no new render; in Projects `{"action":"make_video"}`).
- Sound: the person's sounds are already in `film.json`. If you compose a soundtrack or effects yourself (Keep Warm's `audio/score.py`), write `audio/mix.wav` starting at frame 1: it is added at the start.

## 6. Changes the person asks
- They arrive as `film.json` → `changes` (with `shot` and sometimes `at`: x, y from 0 to 1 on that shot's preview, where the person clicked). Change only what the change needs, rebuild only that shot, make its preview again, show it, then render only that shot and put the video together. Mark the change `"done": true`.
- Never redo shots the person did not ask about.

## Limits to say plainly
- Built by code, a character reads like the reference but is not a copy of a photo; realism grows with each round of looking and fixing.
- Rendering takes real time: tell the person roughly how long from the preview's time per frame times the frames, divided by their computers.
