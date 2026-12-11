"""Animation as functions of the frame, baked to one LINEAR key per frame.

Why: Bezier keys overshoot between keys (feet sink, hands go through things) and motion blur
samples between frames. Writing the value of every frame and making keys LINEAR gives exact
control of contacts and clean blur.
"""
import math

from . import compat

# ---------------------------------------------------------------- easing (no overshoot)


def clamp01(x):
    """Clamp to [0, 1]."""
    return 0.0 if x < 0 else 1.0 if x > 1 else x


def smooth(x):
    """Smoothstep: eases in and out, never overshoots."""
    x = clamp01(x)
    return x * x * (3 - 2 * x)


def smoother(x):
    """Smootherstep: like smooth, also zero acceleration at the ends."""
    x = clamp01(x)
    return x * x * x * (x * (6 * x - 15) + 10)


def ease_in(x, p=2.0):
    """Starts slow, ends fast."""
    return clamp01(x) ** p


def ease_out(x, p=2.0):
    """Starts fast, ends slow."""
    return 1.0 - (1.0 - clamp01(x)) ** p


def ramp(f, f0, f1, fn=smooth):
    """0 before frame f0, 1 after f1, eased by fn in between."""
    if f1 <= f0:
        return 1.0 if f >= f1 else 0.0
    return fn((f - f0) / (f1 - f0))


def lerp(a, b, t):
    """Linear mix of numbers or same-length tuples/vectors."""
    if isinstance(a, (int, float)):
        return a + (b - a) * t
    return tuple(x + (y - x) * t for x, y in zip(a, b))


def keys(f, pts, fn=smooth):
    """Value at frame f through (frame, value) pairs, eased in/out at each pair (holds at ends)."""
    if f <= pts[0][0]:
        return pts[0][1]
    for (f0, v0), (f1, v1) in zip(pts, pts[1:]):
        if f <= f1:
            return lerp(v0, v1, fn((f - f0) / (f1 - f0)))
    return pts[-1][1]


def spline(f, pts):
    """Monotone cubic (Fritsch-Carlson) through (frame, number) pairs: flows through the
    middle keys without stopping and never overshoots them."""
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    n = len(pts)
    if f <= xs[0]:
        return ys[0]
    if f >= xs[-1]:
        return ys[-1]
    d = [(ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]) for i in range(n - 1)]
    m = [d[0]] + [0.0 if d[i - 1] * d[i] <= 0 else (d[i - 1] + d[i]) / 2 for i in range(1, n - 1)] + [d[-1]]
    for i in range(n - 1):   # limit tangents so the curve stays monotone between keys
        if d[i] == 0:
            m[i] = m[i + 1] = 0.0
        else:
            a, b = m[i] / d[i], m[i + 1] / d[i]
            s = a * a + b * b
            if s > 9:
                t = 3 / math.sqrt(s)
                m[i], m[i + 1] = t * a * d[i], t * b * d[i]
    i = max(k for k in range(n - 1) if xs[k] <= f)
    h = xs[i + 1] - xs[i]
    t = (f - xs[i]) / h
    t2, t3 = t * t, t * t * t
    return ((2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] +
            (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1])


def spline_vec(f, pts):
    """`spline` for tuples: each component separately, e.g. a camera path."""
    dim = len(pts[0][1])
    return tuple(spline(f, [(k, v[c]) for k, v in pts]) for c in range(dim))

# ---------------------------------------------------------------- springs and wobble


def spring(t, freq=2.2, damp=5.0):
    """0 -> 1 with a soft overshoot (pop-in, settling); t in seconds from the start."""
    if t <= 0:
        return 0.0
    return 1.0 - math.exp(-damp * t) * math.cos(2 * math.pi * freq * t)


def follow_through(values, freq=2.0, damp=0.35, fps=24):
    """Damped spring that chases a list of per-frame values (antennas, tails, hair lag).

    freq = natural frequency in Hz, damp = damping ratio (0.2 bouncy, 1.0 no bounce).
    Returns a list of the same length.
    """
    w, dt = 2 * math.pi * freq, 1.0 / fps
    x, v, out = float(values[0]), 0.0, []
    for target in values:
        for _ in range(4):   # 4 sub-steps per frame keep it stable
            a = w * w * (target - x) - 2 * damp * w * v
            v += a * dt / 4
            x += v * dt / 4
        out.append(x)
    return out


def wobble(t, seed=0.0):
    """Smooth deterministic noise in [-1, 1] (handheld camera, idle sway); t in any unit."""
    return (math.sin(2.1 * t + seed * 1.7) * 0.5 + math.sin(3.7 * t + seed * 3.1) * 0.3 +
            math.sin(7.3 * t + seed * 5.3) * 0.2)

# ---------------------------------------------------------------- keys and baking


def key(obj, path, frame, value=None, index=-1):
    """Optionally set obj.<path> = value, then insert a key at frame."""
    if value is not None:
        setattr(obj, path, value)
    obj.keyframe_insert(path, frame=frame, index=index)


def key_prop(obj, prop, frame, value):
    """Key a custom property (e.g. obj['fade'] read by a material Attribute node)."""
    obj[prop] = float(value)
    obj.keyframe_insert(f'["{prop}"]', frame=frame)


def bake(objects, frames, update, paths=('location', 'rotation_euler')):
    """For each frame: call update(f) (which sets values), then key `paths` on `objects`;
    finally make every key LINEAR."""
    for f in frames:
        update(f)
        for o in objects:
            for p in paths:
                o.keyframe_insert(p, frame=f)
    linearize(objects)


def linearize(objects):
    """Make all keys of these objects LINEAR (no overshoot between baked frames)."""
    for o in objects:
        ad = o.animation_data
        for fc in compat.action_fcurves(ad.action if ad else None):
            for kp in fc.keyframe_points:
                kp.interpolation = 'LINEAR'


def constant(objects, paths=('hide_render', 'hide_viewport')):
    """Make keys of on/off properties CONSTANT (switch, never blend)."""
    for o in objects:
        ad = o.animation_data
        for fc in compat.action_fcurves(ad.action if ad else None):
            if fc.data_path in paths:
                for kp in fc.keyframe_points:
                    kp.interpolation = 'CONSTANT'


def show_between(obj, f_on, f_off):
    """Object visible (render and viewport) only from f_on to f_off - 1."""
    for f, hidden in ((f_on - 1, True), (f_on, False), (f_off, True)):
        for p in ('hide_render', 'hide_viewport'):
            key(obj, p, f, hidden)
    constant([obj])

# ---------------------------------------------------------------- constraints


def aim_at(obj, target, track='TRACK_NEGATIVE_Z', up='UP_Y', influence=1.0):
    """Track To constraint: obj always faces target (eyes, heads, spotlights)."""
    c = obj.constraints.new('TRACK_TO')
    c.target = target
    c.track_axis = track
    c.up_axis = up
    c.influence = influence
    return c


def damped_aim(obj, target, track='TRACK_NEGATIVE_Z', influence=1.0):
    """Damped Track constraint: turns the shortest way, no up axis (good for heads)."""
    c = obj.constraints.new('DAMPED_TRACK')
    c.target = target
    c.track_axis = track
    c.influence = influence
    return c

# ---------------------------------------------------------------- feet that stay planted


class FootPlanter:
    """Feet stay fixed on the ground until the body has moved too far from them; then one foot
    at a time steps (on a lifted arc) to where it will be needed.

    rest_offsets: [(dx, dy), ...] of each foot from the body root, in metres.
    """

    def __init__(self, rest_offsets, threshold=0.07, duration=6, lift=0.035):
        """threshold: distance that triggers a step; duration: frames per step; lift: step height."""
        self.rest = rest_offsets
        self.th = threshold
        self.dur = duration
        self.lift = lift

    def solve(self, root_xy, frames, lead_frames=4):
        """root_xy(f) -> (x, y) of the body. Returns {frame: [(x, y, z_lift), ...] per foot}."""
        n = len(self.rest)
        planted, step, out = None, [None] * n, {}
        for f in frames:
            rx, ry = root_xy(f)
            want = [(rx + dx, ry + dy) for dx, dy in self.rest]
            planted = planted or list(want)
            res = []
            for i in range(n):
                if step[i] is not None:
                    f0, a, b = step[i]
                    t = (f - f0) / self.dur
                    if t >= 1:
                        planted[i], step[i] = b, None
                    else:
                        tt = smooth(t)
                        res.append((a[0] + (b[0] - a[0]) * tt, a[1] + (b[1] - a[1]) * tt,
                                    self.lift * math.sin(math.pi * t)))
                        continue
                res.append((planted[i][0], planted[i][1], 0.0))
            if all(s is None for s in step):   # one foot at a time: the farthest one steps
                far = [math.dist(planted[i], want[i]) for i in range(n)]
                i = max(range(n), key=lambda k: far[k])
                if far[i] > self.th:
                    rx2, ry2 = root_xy(f + lead_frames + self.dur)
                    step[i] = (f, planted[i], (rx2 + self.rest[i][0], ry2 + self.rest[i][1]))
            out[f] = res
        return out


def mouth_levels(samples, rate, fps, smooth_frames=1):
    """How open a mouth is on each video frame (0..1), from the loudness of a voice's samples (a list or array of
    floats, mono or the first channel). Quiet parts close it; the loudest frames open it fully."""
    per = max(1, int(rate / fps))
    n = len(samples) // per
    levels = []
    for i in range(n):
        chunk = samples[i * per:(i + 1) * per]
        s = 0.0
        for v in chunk:
            x = float(v[0]) if hasattr(v, '__len__') else float(v)
            s += x * x
        levels.append((s / max(1, len(chunk))) ** 0.5)
    top = sorted(levels)[int(len(levels) * 0.95)] if levels else 1.0
    top = top or 1.0
    out = [min(1.0, l / top) for l in levels]
    # Below a whisper the mouth stays closed; a little smoothing so it does not flicker.
    out = [0.0 if v < 0.08 else v for v in out]
    if smooth_frames > 0:
        out = [sum(out[max(0, i - smooth_frames):i + smooth_frames + 1]) / len(out[max(0, i - smooth_frames):i + smooth_frames + 1]) for i in range(len(out))]
    return out


def lipsync(obj, sound_path, start_frame=1, key_name='mouth_open', gain=1.0, fps=None):
    """Moves a character's mouth with a voice (no AI): the shape key `key_name` of `obj` (made by the modeller: the
    mouth fully open) follows the voice's loudness frame by frame, from `start_frame`. Without that shape key the
    object itself (a separate mouth or jaw) is scaled on its Z axis instead. Returns the number of frames keyed."""
    import bpy
    import aud
    scene = bpy.context.scene
    fps = fps or scene.render.fps
    sound = aud.Sound(bpy.path.abspath(sound_path))
    data = sound.data()
    rate = sound.specs[0]
    levels = mouth_levels(data, rate, fps)
    keys_ = getattr(getattr(obj, 'data', None), 'shape_keys', None)
    block = keys_.key_blocks.get(key_name) if keys_ else None
    base_scale = obj.scale[2]
    for i, v in enumerate(levels):
        f = start_frame + i
        if block is not None:
            block.value = min(1.0, v * gain)
            block.keyframe_insert('value', frame=f)
        else:
            obj.scale[2] = base_scale * (1.0 + 0.6 * min(1.0, v * gain))
            obj.keyframe_insert('scale', index=2, frame=f)
    return len(levels)
