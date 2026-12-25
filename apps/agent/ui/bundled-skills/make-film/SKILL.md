---
name: make-film
description: Makes a short animated film in Blender entirely by code (models, rig, animation, lights, cameras, finishing, sound) from the person's description and their reference images and sounds, then renders it on BitPull and puts it together into an MP4. Use in a BitPull video folder (with film.json), or when the person asks to make a video, an animation or a short film, or to change a shot of one.
---
# Making a film by code

The method of the short "Keep Warm": one written brief, no hand-made or downloaded assets, everything built by Python driving Blender, checked with measurements, rendered within a time budget. Work in the video's folder; `film.json` is the source of truth. Everything you need about BitPull for a video is on this page: do not read BitPull's long guide (llms.txt) for it.

## The flow: one approval, then deliver
The person asked for a video: they want the MP4, not a conversation. Ask as little as possible.
1. **Find the resources yourself** (one call): Projects `{"action":"video_resources"}`, other AI apps `bitpull_video` action `video_resources`, terminal `bitpull video resources`. It lists the person's computers that can render and why others cannot, this computer's Blender, a rough render time, and the options.
2. **Read `film.json` and look at the references** (below). If no image is linked but the library has some, the first request lists them: ask which to use in the same message as the plan.
3. **One message to the person, one approval**: the plan (3–8 shots, one line each), the options that really exist (quality, length, their computers only = free, or also other people's = credits and faster), the time estimate, and what you need from them (only if something is missing, e.g. a computer to switch on). Wait for their yes once.
4. **Then work to the end without asking**: build, preview, audit, fix, render, wait, check, deliver. Stop to ask only if something blocks you that only the person can fix (a computer off, too little memory, a choice they must make); say exactly what to do.
5. **Deliver**: the path of the MP4, length and size, the contact sheet, what it cost (0 on their own computers), and anything that could be better.

## Reuse before you write (saves most of the tokens)
- Before writing a character, a creature, a place, an object or a material, look for it (one call each): `video_assets_mine` (the person's own, free), `video_assets_search` (BitPull's shared list: free or for credits, with stars; one line each) and `video_library_search` (Poly Haven and ambientCG: CC0 models, skies that light the scene, materials from photos). In the plan, say which you would use and the price of any that costs credits: that approval covers getting them (`video_asset_get`, `video_library_take`).
- Put one in the video with `video_asset_use` (folder, name), then in the film's code: `from bitpull_film import assets; made = assets.use("name", ...options of its README); assets.place(made, location=(x, y, 0), height=…)`.
- **Write what you make as resources too**: each character, creature or place in `assets/<name>/` with `asset.json` (name, title, description, category, tags, licence `use-only` unless the person says otherwise), `build.py` with `def build(**options)` that makes it and returns the object(s) or material, and a short `README.md` of its options. Its code may use only `bpy` (modelling: `bpy.ops` mesh/object/curve/transform/material/…), `bmesh`, `mathutils`, `math`, `random`, `colorsys`, `itertools`, `functools` and `bitpull_film`; no `open`, `os`, `exec`, `getattr`, `__` names, file paths or drivers; its files (textures, models, skies, sounds in `files/`) only through `assets.file`, `assets.image`, `assets.import_gltf`, `assets.pbr_material`, `assets.world_hdri`. At the end save them for the person's other videos: `video_asset_save` (folder, name). Publish one (`video_asset_publish`) only when the person asks.
- Sounds: `video_sounds_search` (Openverse, CC0 and CC BY: sounds and music) then `video_sound_take` (CC BY ones carry a credit line: put it in the delivery message); a narrator's voice `video_voice` (text); music from a description `video_music`. Each goes into the media library: add its id to `film.json → sounds`. Voice and music are free on the person's computers that have the model, otherwise they cost credits: say so in the plan.

## Long films (over a minute and a half, up to an hour)
- Plan the whole film first: every scene in `film.json → shots` (2 to 8 seconds each; an hour is hundreds), grouped in chapters, with the characters and places they share. The person approves this plan once.
- Build what is shared once (`assets/<name>/`, `src/world.py`, `src/character.py`), then work **a few scenes at a time**: build 4–8, look at their stills in one picture, fix, `video_render` with those shots, wait, go to the next ones. The person sees each finished scene at once, a mistake costs a few scenes, and the disk is never filled. The video is put together by itself after the last scene.
- Keep `NOTES.md` short and always true: decisions (style, palette, names of the shared pieces, how a scene is built), what is finished, what comes next. It is given back to you when the conversation is shortened or BitPull restarts: write it so that you could go on from it alone.
- After a stop, `video_render` without shots makes only the scenes that are missing.
- Say honestly how long it takes: seconds a frame × frames ÷ computers. An hour at 24 images a second is 86,400 images: on one computer that is weeks. Offer the ways to make it shorter (smaller size, more computers, a simpler look) in the plan.

## Read before you build
- `film.json`: `brief`, `format` (size, fps, seconds; a **vertical** video, taller than wide, is for phones: frame for a tall screen, subjects central and close, nothing important in the top and bottom eighth, the camera's `sensor_fit = 'VERTICAL'`), `references` (images with a role: character, setting, style, object, logo), `sounds`, `shots` (each with `id`, `title`, `file`: `shots/<id>.blend`, `seconds`, `status`: `planned`), `changes`.
- Look at every reference image (Projects `{"action":"view_image","path":"...","question":"..."}`; other AI apps open the file): shapes, proportions, colours, materials, light, mood. A **logo** is used exactly as it is (as an image texture or traced faithfully), never redrawn from memory. BitPull's own logo, colours and fonts: https://bitpull.cloud/brand.json.
- A reference **video** comes as pictures taken from it in order: look at them all and follow what its role says (motion: how the subject and the camera move, the timing; style: light and colours). Never copy the footage. A reference with `shot` is only for that shot.
- The person can add or remove references and sounds on the Video page at any time: before each change read `references` and `sounds` in `film.json` again.
- Images the person attaches in the chat: copy them into `~/BitPull Media/images/` (they join the library by themselves) and add them to `film.json → references` with a role, then tell the person.

## Build with the library, not from scratch
- `src/bitpull_film/` is already in the folder (BitPull's tested helpers; read its README.md once: it has every function you need, so do not open the .py files, which are long and cost the person credits; for one signature search its `def`): `compat` (Blender 4.x/5.x differences), `geo` (noise, SDF, meshes, materials, lights, camera), `anim` (easing, springs, aim, feet), `audit` (checks before rendering), `render` (Cycles setup, preview stills). Import it: `import sys, os; sys.path.insert(0, os.path.dirname(__file__)); from bitpull_film import geo, anim, render, compat`.
- Write only the film: `src/film.py` (one function per shot that builds its scene and saves `shots/<id>.blend` with the frame range of that shot, frames numbered across the film: shot 1 frames 1–72, shot 2 frames 73–…), `src/character.py` and `src/world.py` when needed, and `src/build.py` to rebuild one shot: `blender -b --factory-startup -P src/build.py -- s2`.
- **Blender 5.3 API**: Geometry Nodes modifier inputs changed (`modifier["Socket_2"] = v` no longer works): use `compat.set_modifier_input(mod, "Socket_2", v)`. The sequencer's `sequences` became `strips`: `compat.scene_sequences(scene)`. The render image settings need `media_type` for video. BitPull renders with Blender 5.3.1: avoid newer features.
- The person chooses the engine (Eevee, quick, or Cycles, the best picture) on the Video page and BitPull sets it when it renders: save the scenes with Cycles as always, use materials and lights that work in both (no light that only bounces, no node that only Cycles has), and never change the engine yourself. Realism comes from physically sensible materials (subsurface for skin and snow, roughness variation), soft area lights with a strong key/rim contrast, depth of field, motion blur, AgX, a little grain.

## Look, measure, fix (before any long render)
- Light first: before the first still every shot has `geo.light_rig` on its subject, a world colour that is not black and, at night, lit windows and lamps; the camera frames subject **and** place. A black first picture is a paid round for nothing.
- One preview still per shot (16–32 samples, denoised) into `previews/<id>.png`; set `shots[].preview`. **On a computer with 8 GB or less: one Blender at a time, on the processors, 4 threads** (`render.preview_still` does it): two GPU renders at once froze a Mac. Look at the stills **together**: make one picture of them side by side when you can, instead of one view per still.
- Measure what eyes miss with `audit` (parts passing through each other, feet sliding or sinking, contacts that miss). Fix with geometry, not by hiding it.
- Speed: detail only where the camera looks; emission materials must not become lights by accident; fake fog and glow in the material instead of volumetrics; denoise.

## Render, wait, check
- Mark built shots `"status": "built"`. Render on the person's computers: Projects `{"action":"video_render"}` (some shots: `"shots":["s2","s3"]`); other AI apps `bitpull_video` action `video_render`; terminal `bitpull video render`. Shots render two at a time; the video is put together only when every frame is there.
- **Wait with one call, never by asking again and again**: `{"action":"video_wait","minutes":30}` (MCP `video_wait`, terminal `bitpull video wait`). It answers when the render ends or needs attention (a part waiting 10 minutes for a reason). Then act on the reason it gives. `video_status` gives the same few lines at once; `video_stop` stops it.
- **Check the result with one picture**: `{"action":"video_check"}` (MCP `video_check`, terminal `bitpull video check`): length, size and tracks read from the MP4, missing frames, and `output/contact-sheet.png` with 9 frames across all shots: look at that one image.
- To change only the sounds or the order: `make_video` again (no new render). Missing frames are refused with their list; `allowIncomplete` forces it.
- Sound: the person's sounds are in `film.json`. A soundtrack you compose goes in `audio/mix.wav`, starting at frame 1.

## Changes the person asks
They arrive in `film.json → changes` (with `shot` and sometimes `at`: x, y from 0 to 1 on that shot's preview). Change only what the change needs, rebuild that shot, show its new preview, render only that shot, put the video together, mark the change `"done": true`. Never redo shots they did not ask about.

## Spend few tokens (the same quality)
- Every line you read stays in the conversation and is read again at each answer: prefer the short tools above (video_resources, video_status, video_wait, video_check) to long outputs; never print whole logs, JSON files or images you do not need.
- Work in phases and keep the conversation short: after the plan is approved and after the shots are built, write where you are in `film.json` and a few lines in `NOTES.md`, so a fresh session can continue from those files alone.
- If your app lets you pick models or sub-agents, use a cheaper, faster model for waiting, checking status, putting together and writing notes; keep the strongest model for the plan, the scene code and comparing pictures with the references.
- Notes and diaries: add short lines at the end; never rewrite the whole file.

## Limits to say plainly
- **Kaggle is not for ordinary videos**: its rules allow only data science and machine learning, it already ended a Blender work by itself, and the person's account could be closed. Never propose it. The person can choose it in the app, saying that the video is for data science or AI (for example pictures to train a model). If Kaggle ends the work, never send it there again on your own. Making a finished video realistic there is AI work and is allowed.
- Built by code, a character reads like the reference but is not a copy of a photo; realism grows with each round of looking and fixing.
- Rendering takes real time; on a Mac the first use of the graphics card by a Blender version prepares it once (10–30 minutes): `video_resources` says when.
