/**
 * scripts/blender/render.py, the same script BitPull's Blender image carries, for renders that run with the Blender
 * installed on the person's own computer (2026-12-08). A test checks that the two never differ.
 */
export const RENDER_SCRIPT = `# Renders frames of the open Blender scene for BitPull (2026-12-06), inside the bitpull-blender image.
#   blender -b --factory-startup /work/scene.blend -P /opt/bitpull/render.py -- --start 1 --end 48 [--device auto|cpu]
# Each frame is written to /work/out/frame_NNNN.<ext> as soon as it is done; /work/out/render-report.json says how it
# went (device, seconds per frame), so the person's app can show it and BitPull can learn real speeds.
import json
import os
import sys
import time

import bpy

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def arg(name, default=None):
    return argv[argv.index(name) + 1] if name in argv and argv.index(name) + 1 < len(argv) else default


OUT = arg("--out", "/work/out")
os.makedirs(OUT, exist_ok=True)
scene = bpy.context.scene
start = int(arg("--start", scene.frame_start))
end = int(arg("--end", scene.frame_end))
want = arg("--device", "auto")
report = {"blender": bpy.app.version_string, "engine": scene.render.engine, "frames": [], "device": "CPU"}

# The scene carries the number of processors of the computer that made it: here, what this one gives to the render
# (in a container its quota, otherwise the -t of the command line, which Blender puts before this).
def quota():
    try:
        with open("/sys/fs/cgroup/cpu.max") as f:
            most, period = f.read().split()[:2]
        return max(1, int(most) // int(period))
    except (OSError, ValueError):
        return None


given = quota()
if given:
    scene.render.threads_mode = "FIXED"
    scene.render.threads = given

# The strongest GPU kind the computer has (OptiX, then CUDA, HIP, oneAPI; Metal on a Mac running its own Blender),
# all its cards; otherwise the processor.
if scene.render.engine == "CYCLES" and want != "cpu":
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("OPTIX", "CUDA", "HIP", "ONEAPI", "METAL"):
        try:
            prefs.compute_device_type = kind
            prefs.get_devices()
        except Exception:
            continue
        gpus = [d for d in prefs.devices if d.type == kind]
        if gpus:
            for d in prefs.devices:
                d.use = d.type == kind
            scene.cycles.device = "GPU"
            report["device"] = kind
            report["gpus"] = [d.name for d in gpus]
            break

# Images, never a movie file: the parts are put together into a video afterwards.
if scene.render.image_settings.file_format in ("FFMPEG", "AVI_JPEG", "AVI_RAW"):
    scene.render.image_settings.file_format = "PNG"
ext = scene.render.file_extension

for frame in range(start, end + 1):
    t = time.time()
    scene.frame_set(frame)
    scene.render.filepath = os.path.join(OUT, "frame_%04d%s" % (frame, ext))
    bpy.ops.render.render(write_still=True)
    report["frames"].append({"frame": frame, "seconds": round(time.time() - t, 2)})
    # Read by BitPull to show how far the part is (2026-12-08).
    print("BITPULL_FRAME_DONE %d %.2f" % (frame, time.time() - t), flush=True)
    with open(os.path.join(OUT, "render-report-%d.json" % start), "w") as f:
        json.dump(report, f)
`;
