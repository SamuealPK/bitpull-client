"""bitpull_film: helpers for short films made by code with Blender (5.3, also 4.2+).

Modules:
- compat: API differences between Blender 4.x and 5.x (Geometry Nodes inputs, sequencer, video output)
- geo:    noise, signed distance functions, clean meshes, materials, lights, cameras
- anim:   easing and splines that never overshoot, springs, baking, constraints, planted feet
- audit:  checks before rendering (intersections, sinking/sliding contacts, off-camera objects)
- render: safe Cycles settings (CPU on 8 GB machines), quick preview stills, frame gaps
- assets: resources reused between videos (assets.use("name")), their files, their preview pictures

Usage from a film's src/ folder (with bitpull_film/ copied inside src/):
    import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from bitpull_film import geo, anim, audit, render, compat
"""
__version__ = "1.0.0"

from . import compat, geo, anim, audit, render, assets  # noqa: E402,F401
