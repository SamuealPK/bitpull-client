/**
 * scripts/blender/renderall.py and scripts/trainer/realistic.py, the same the images of rented machines carry, for the
 * person's own Kaggle and computer (2026-12-16). A test checks that they never differ.
 */
export const RENDERALL_SCRIPT = `# Renders whole scenes with the graphics cards of one machine (2026-12-16): the person's own Kaggle, or a GPU BitPull
# rents for this render. Plain Python: it starts Blender with render.py, a few frames at a time on each card.
#   BP_BLENDER  Blender's program            BP_RENDER  render.py
#   BP_IN       folder with job.json: {"scenes": [{"file": "0.blend", "ranges": [[1, 48]]}], "hours": 8}
#   BP_WORK     a folder for the frames      BP_OUT     where frames.tar and result.json go
# frames.tar holds <scene number>/frame_0001.png…; what is missing when the time is over is said in result.json.
import json
import os
import queue
import subprocess
import tarfile
import threading
import time

BLENDER, RENDER = os.environ["BP_BLENDER"], os.environ["BP_RENDER"]
IN, WORK, OUT = os.environ["BP_IN"], os.environ["BP_WORK"], os.environ["BP_OUT"]
AT_ONCE = 12
job = json.load(open(os.path.join(IN, "job.json")))
began = time.time()
deadline = began + float(job.get("hours", 8)) * 3600
os.makedirs(OUT, exist_ok=True)

try:
    cards = [l for l in subprocess.run(["nvidia-smi", "-L"], capture_output=True, text=True).stdout.splitlines() if l.startswith("GPU ")]
except OSError:
    cards = []
print("BITPULL cards:", len(cards), flush=True)

todo = queue.Queue()
total = 0
for n, scene in enumerate(job["scenes"]):
    os.makedirs(os.path.join(WORK, str(n)), exist_ok=True)
    for a, b in scene["ranges"]:
        total += b - a + 1
        for s in range(a, b + 1, AT_ONCE):
            todo.put((n, s, min(b, s + AT_ONCE - 1), 0))

lock = threading.Lock()
problems = []
speeds = []


def have(n):
    return {int(f[6:].split(".")[0]) for f in os.listdir(os.path.join(WORK, str(n))) if f.startswith("frame_")}


def worker(card):
    env = dict(os.environ, HOME=os.path.join(WORK, "home%s" % card))
    os.makedirs(env["HOME"], exist_ok=True)
    if cards:
        env["CUDA_VISIBLE_DEVICES"] = str(card)
    while True:
        try:
            n, a, b, tries = todo.get_nowait()
        except queue.Empty:
            return
        out = os.path.join(WORK, str(n))
        t = time.time()
        cmd = [BLENDER, "-b", "--factory-startup", "--disable-autoexec", os.path.join(IN, job["scenes"][n]["file"]), "-P", RENDER, "--", "--start", str(a), "--end", str(b), "--out", out]
        left = deadline - t
        if left < 60:
            return
        try:
            r = subprocess.run(cmd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace", timeout=left)
            said = r.stdout
        except subprocess.TimeoutExpired:
            return
        missing = [f for f in range(a, b + 1) if f not in have(n)]
        with lock:
            if missing:
                tail = " ".join(said.strip().splitlines()[-4:])[-400:]
                print("BITPULL problem: scene %d frames %d-%d: %s" % (n, a, b, tail), flush=True)
                if tries < 1:
                    todo.put((n, missing[0], b, tries + 1))
                else:
                    problems.append(tail)
            else:
                speeds.append((time.time() - t) / (b - a + 1))
            print("BITPULL frames %d of %d" % (sum(len(have(i)) for i in range(len(job["scenes"]))), total), flush=True)


threads = [threading.Thread(target=worker, args=(i,)) for i in range(max(1, len(cards)))]
for t in threads:
    t.start()
for t in threads:
    t.join()

done = 0
with tarfile.open(os.path.join(OUT, "frames.tar"), "w") as tar:
    for n in range(len(job["scenes"])):
        folder = os.path.join(WORK, str(n))
        for f in sorted(os.listdir(folder)):
            if f.startswith("frame_"):
                tar.add(os.path.join(folder, f), arcname="%d/%s" % (n, f))
                done += 1
result = {"frames": done, "wanted": total, "cards": len(cards), "seconds": round(time.time() - began), "secondsPerFrame": round(sum(speeds) / len(speeds), 2) if speeds else None, "timeOver": time.time() > deadline - 60, "problem": problems[0] if problems else None}
with open(os.path.join(OUT, "result.json"), "w") as f:
    json.dump(result, f)
print("BITPULL result " + json.dumps(result), flush=True)
if not done:
    raise SystemExit("No frame was rendered: " + (problems[0] if problems else "no time left"))
`;

export const REALISTIC_SCRIPT = `# "Make it realistic" with an open model (2026-12-16): Wan 2.1 VACE (Apache-2.0) makes each scene again, photorealistic,
# following the Blender render: the depth of every rendered frame (Depth Anything V2 Small, Apache-2.0) keeps the camera,
# the places and the movements. Runs on the person's own NVIDIA computer, their Kaggle, or a GPU BitPull rents.
#   BP_MODEL  the model (folder or Hugging Face name)     BP_DEPTH  the depth model
#   BP_IN     folder with job.json: {"fps", "width", "height", "steps", "area", "scenes": [{"clip", "frames", "prompt"}], "references": ["r0.png"]}
#   BP_WORK   a folder for what is in between             BP_OUT    where <scene number>.mp4 go, 16 frames a second
import gc
import json
import os
import subprocess
import sys

import imageio.v3 as iio
import numpy as np
import torch
from PIL import Image

MODEL, DEPTH = os.environ["BP_MODEL"], os.environ["BP_DEPTH"]
IN, WORK, OUT = os.environ["BP_IN"], os.environ["BP_WORK"], os.environ["BP_OUT"]
FPS, WINDOW, KEEP = 16, 81, 5
NEGATIVE = "3d render, cgi, cartoon, animation, plastic skin, toy, flat lighting, low quality, blurry, distorted, deformed, extra limbs, text, watermark, static picture, added people, extra person, extra objects, different background"
job = json.load(open(os.path.join(IN, "job.json")))
cuda = torch.cuda.is_available()
if not cuda:
    raise SystemExit("realistic_needs_nvidia")
gb = torch.cuda.get_device_properties(0).total_memory / 1e9
dtype = torch.bfloat16 if torch.cuda.is_bf16_supported(including_emulation=False) else torch.float16
at = {"revision": os.environ["BP_REVISION"]} if os.environ.get("BP_REVISION") else {}


def say(*a):
    print("BITPULL", *a, flush=True)


def size():
    """The picture the model makes: the video's shape, sides in steps of 16, about the area it works best at."""
    k = (job.get("area", 832 * 480) / (job["width"] * job["height"])) ** 0.5
    return max(16, round(job["width"] * k / 16) * 16), max(16, round(job["height"] * k / 16) * 16)


W, H = size()


def clip(n):
    """The render's frames, taken 16 times a second, at the model's size."""
    scene = job["scenes"][n]
    frames = iio.imread(os.path.join(IN, scene["clip"]), plugin="pyav")
    count = max(1, round(scene["frames"] / job["fps"] * FPS))
    pick = [min(len(frames) - 1, int(i / FPS * job["fps"])) for i in range(count)]
    return [Image.fromarray(frames[i]).convert("RGB").resize((W, H), Image.LANCZOS) for i in pick]


def words():
    """The descriptions read once, then the (large) text model leaves the memory."""
    from diffusers import WanVACEPipeline
    from transformers import AutoTokenizer, UMT5EncoderModel

    say("reading the descriptions")
    where = "cuda" if gb > 14 else "cpu"
    enc = UMT5EncoderModel.from_pretrained(MODEL, subfolder="text_encoder", torch_dtype=dtype if where == "cuda" else torch.bfloat16, low_cpu_mem_usage=True, **at).to(where)
    tok = AutoTokenizer.from_pretrained(MODEL, subfolder="tokenizer", **at)
    pipe = WanVACEPipeline(tokenizer=tok, text_encoder=enc, vae=None, scheduler=None, transformer=None)
    out = []
    with torch.no_grad():
        for s in job["scenes"]:
            p, n = pipe.encode_prompt(s["prompt"], NEGATIVE, True, device=torch.device(where))
            out.append((p.cpu(), n.cpu()))
    torch.save(out, os.path.join(WORK, "words.pt"))


def depths():
    """How far everything is, in every frame, on one scale for the whole scene so it does not flicker."""
    from transformers import AutoImageProcessor, AutoModelForDepthEstimation

    say("measuring the scenes")
    proc = AutoImageProcessor.from_pretrained(DEPTH)
    net = AutoModelForDepthEstimation.from_pretrained(DEPTH, torch_dtype=torch.float32).to("cuda").eval()
    for n in range(len(job["scenes"])):
        maps = []
        with torch.no_grad():
            for im in clip(n):
                d = net(**proc(images=im, return_tensors="pt").to("cuda")).predicted_depth
                maps.append(torch.nn.functional.interpolate(d[:, None], size=(H, W), mode="bicubic")[0, 0].cpu().numpy())
        a = np.stack(maps)
        lo, hi = np.percentile(a, 0.5), np.percentile(a, 99.5)
        np.save(os.path.join(WORK, "depth%d.npy" % n), (np.clip((a - lo) / max(1e-6, hi - lo), 0, 1) * 255).astype(np.uint8))


def make(which):
    from diffusers import AutoencoderKLWan, WanVACEPipeline
    from diffusers.schedulers.scheduling_unipc_multistep import UniPCMultistepScheduler

    vae = AutoencoderKLWan.from_pretrained(MODEL, subfolder="vae", torch_dtype=torch.float32, **at)
    pipe = WanVACEPipeline.from_pretrained(MODEL, vae=vae, text_encoder=None, tokenizer=None, torch_dtype=dtype, **at)
    pipe.scheduler = UniPCMultistepScheduler.from_config(pipe.scheduler.config, flow_shift=5.0 if H * W > 600_000 else 3.0)
    vae.enable_tiling()
    if gb < 14:
        pipe.enable_model_cpu_offload()
    else:
        pipe.to("cuda")
    text = torch.load(os.path.join(WORK, "words.pt"))
    refs = [Image.open(os.path.join(IN, r)).convert("RGB") for r in job.get("references", [])]
    white, black = Image.new("L", (W, H), 255), Image.new("L", (W, H), 0)
    for n in which:
        depth = np.load(os.path.join(WORK, "depth%d.npy" % n))
        total, made = len(depth), []
        # The look comes from the person's pictures of the characters, or from the render itself.
        look = refs or [clip(n)[0]]
        while len(made) < total:
            # Longer than five seconds: the next piece starts from the last pictures of the one before.
            back = made[-KEEP:] if made else []
            start = len(made) - len(back)
            length = min(WINDOW, total - start)
            frames = (length - 1 + 3) // 4 * 4 + 1
            guide = back + [Image.fromarray(np.repeat(depth[min(total - 1, start + i)][..., None], 3, 2)) for i in range(len(back), frames)]
            mask = [black] * len(back) + [white] * (frames - len(back))
            p, neg = text[n]
            out = pipe(video=guide, mask=mask, reference_images=look, prompt_embeds=p.to("cuda", dtype), negative_prompt_embeds=neg.to("cuda", dtype), height=H, width=W, num_frames=frames, num_inference_steps=int(job.get("steps", 30)), guidance_scale=5.0, conditioning_scale=0.9, generator=torch.Generator("cpu").manual_seed(7 + n), output_type="np").frames[0]
            made += [Image.fromarray((np.clip(f, 0, 1) * 255).astype(np.uint8)) for f in out[len(back):length]]
            say("scene %d: %d of %d" % (n, len(made), total))
            gc.collect()
            torch.cuda.empty_cache()
        iio.imwrite(os.path.join(OUT, "%d.mp4" % n), np.stack([np.asarray(f) for f in made]), plugin="pyav", codec="libx264", fps=FPS, out_pixel_format="yuv420p")
        say("scene %d ready" % n)


if __name__ == "__main__":
    os.makedirs(WORK, exist_ok=True)
    os.makedirs(OUT, exist_ok=True)
    if len(sys.argv) > 1:
        # One step in a program of its own: its memory is given back when it ends.
        step = sys.argv[1]
        words() if step == "words" else depths() if step == "depths" else make([int(x) for x in step.split(",")])
        raise SystemExit(0)
    for step in ("words", "depths"):
        subprocess.run([sys.executable, __file__, step], check=True)
    cards = torch.cuda.device_count()
    shares = [s for s in (list(range(i, len(job["scenes"]), cards)) for i in range(cards)) if s]
    running = [subprocess.Popen([sys.executable, __file__, ",".join(map(str, s))], env=dict(os.environ, CUDA_VISIBLE_DEVICES=str(i))) for i, s in enumerate(shares)]
    if any([p.wait() for p in running]):
        raise SystemExit("realistic_failed")
    say("done")
`;
