"""Safe Cycles settings and quick stills.

On small machines (8 GB of RAM) a GPU render can freeze the whole computer: the screen stops
responding while the GPU compiles kernels (the first Metal compile can take 20+ minutes) and
memory runs out. So `device="auto"` uses the CPU there, and threads are kept below the core count.

As a script:
    blender -b shots/s1.blend -t 4 -P src/bitpull_film/render.py -- preview 120 previews/s1_120.png [samples]
    blender -b shots/s1.blend -t 4 -P src/bitpull_film/render.py -- frames 57 60 [out_dir]
"""
import os
import sys
import time
import bpy


def total_ram_gb():
    """Physical memory in GB (macOS, Linux, Windows), without psutil; 0 if unknown."""
    try:
        return os.sysconf('SC_PAGE_SIZE') * os.sysconf('SC_PHYS_PAGES') / 1024 ** 3
    except (ValueError, OSError, AttributeError):
        pass
    try:   # Windows
        import ctypes

        class MemStatus(ctypes.Structure):
            _fields_ = [('dwLength', ctypes.c_ulong), ('dwMemoryLoad', ctypes.c_ulong)] + \
                       [(n, ctypes.c_ulonglong) for n in ('total', 'avail', 'tpage', 'apage', 'tvirt',
                                                          'avirt', 'aext')]
        ms = MemStatus()
        ms.dwLength = ctypes.sizeof(ms)
        ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(ms))
        return ms.total / 1024 ** 3
    except Exception:
        return 0.0


def safe_threads(leave_free=2):
    """Render threads: all cores but `leave_free` (keeps the computer usable), at least 1."""
    return max(1, (os.cpu_count() or 2) - leave_free)


def enable_gpu():
    """Turn on every GPU Cycles can use (OptiX, CUDA, HIP, oneAPI, Metal); False if none."""
    try:
        prefs = bpy.context.preferences.addons['cycles'].preferences
    except KeyError:
        return False
    for kind in ('OPTIX', 'CUDA', 'HIP', 'ONEAPI', 'METAL'):
        try:
            prefs.compute_device_type = kind
            prefs.get_devices()
        except (TypeError, ValueError, AttributeError):
            continue
        gpus = [d for d in prefs.devices if d.type == kind]
        if gpus:
            for d in prefs.devices:
                d.use = d.type == kind
            return True
    return False


def pick_device(device='auto', ram_limit_gb=8.5):
    """'CPU' or 'GPU'. auto = CPU on machines with <= ram_limit_gb of RAM or without a GPU."""
    device = device.upper()
    if device == 'CPU':
        return 'CPU'
    if device == 'AUTO' and 0 < total_ram_gb() <= ram_limit_gb:
        return 'CPU'
    return 'GPU' if enable_gpu() else 'CPU'


QUALITY = {   # samples, adaptive noise threshold, max bounces
    'preview': (24, 0.05, 4),
    'final': (128, 0.02, 8),
}


def setup_cycles(scene, quality='preview', device='auto', motion_blur=False, threads=None,
                 samples=None, look='AgX - Medium High Contrast'):
    """Cycles with denoising, AgX colour, no caustics, threads = cores - 2 (a final scene: each computer's own); returns what was chosen."""
    spp, thr, bounces = QUALITY[quality]
    scene.render.engine = 'CYCLES'
    c = scene.cycles
    c.device = pick_device(device)
    c.samples = samples or spp
    c.use_adaptive_sampling = True
    c.adaptive_threshold = thr
    c.use_denoising = True
    try:
        c.denoiser = 'OPENIMAGEDENOISE'   # works on every CPU
    except TypeError:
        pass
    c.max_bounces = bounces
    c.diffuse_bounces = min(3, bounces)
    c.glossy_bounces = min(3, bounces)
    c.transparent_max_bounces = 16
    c.caustics_reflective = c.caustics_refractive = False
    c.sample_clamp_indirect = 10.0
    # A final scene is rendered on other computers too: this one's number of processors must not travel with it
    # (a laptop with 16 used 6). BitPull says on each computer how many to use.
    if quality == 'final' and not threads:
        scene.render.threads_mode = 'AUTO'
    else:
        scene.render.threads_mode = 'FIXED'
        scene.render.threads = threads or safe_threads()
    scene.render.use_motion_blur = motion_blur
    scene.render.motion_blur_shutter = 0.5
    scene.render.use_persistent_data = quality == 'final'
    scene.view_settings.view_transform = 'AgX'
    try:
        scene.view_settings.look = look
    except TypeError:
        scene.view_settings.look = 'None'
    ims = scene.render.image_settings   # same as compat.set_render_media_image (this file runs alone)
    if hasattr(ims, 'media_type'):
        ims.media_type = 'IMAGE'
    ims.file_format = 'PNG'
    return {'device': c.device, 'threads': scene.render.threads, 'samples': c.samples,
            'ram_gb': round(total_ram_gb(), 1)}


def preview_still(scene, out_png, samples=24, threads=4, frame=None, percent=100):
    """Quick CPU still of one frame to out_png; the scene's render settings are restored after."""
    r, c = scene.render, scene.cycles
    saved = (r.engine, c.device, c.samples, r.threads_mode, r.threads, r.filepath,
             r.resolution_percentage, scene.frame_current)
    r.engine = 'CYCLES'
    c.device, c.samples = 'CPU', samples
    r.threads_mode, r.threads = 'FIXED', threads
    r.resolution_percentage = percent
    r.filepath = os.path.abspath(out_png)
    if frame is not None:
        scene.frame_set(frame)
    t = time.time()
    bpy.ops.render.render(write_still=True, scene=scene.name)
    print(f'[preview] frame {scene.frame_current} -> {out_png} in {time.time() - t:.1f}s', flush=True)
    (r.engine, c.device, c.samples, r.threads_mode, r.threads, r.filepath,
     r.resolution_percentage) = saved[:7]
    scene.frame_set(saved[7])
    return out_png


def render_frames(scene, out_dir, first, last, skip_existing=True):
    """Render frames first..last as out_dir/frame_####.png (BitPull's names); fills gaps."""
    os.makedirs(out_dir, exist_ok=True)
    done = []
    for f in range(first, last + 1):
        path = os.path.join(out_dir, f'frame_{f:04d}.png')
        if skip_existing and os.path.exists(path):
            continue
        scene.frame_set(f)
        scene.render.filepath = path
        t = time.time()
        bpy.ops.render.render(write_still=True, scene=scene.name)
        print(f'[frames] frame {f} in {time.time() - t:.1f}s', flush=True)
        done.append(path)
    return done


def main(argv):
    """Command line: 'preview <frame> <out.png> [samples]' or 'frames <first> <last> [out_dir]'."""
    a = argv[argv.index('--') + 1:] if '--' in argv else []
    sc = bpy.context.scene
    if len(a) >= 3 and a[0] == 'preview':
        preview_still(sc, a[2], int(a[3]) if len(a) > 3 else 24, frame=int(a[1]))
    elif len(a) >= 3 and a[0] == 'frames':
        shot = os.path.splitext(os.path.basename(bpy.data.filepath))[0] or 'shot'
        out = a[3] if len(a) > 3 else os.path.join(os.path.dirname(bpy.data.filepath),
                                                   f'{shot}-render', 'frames')
        render_frames(sc, out, int(a[1]), int(a[2]))
    else:
        print(__doc__)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
