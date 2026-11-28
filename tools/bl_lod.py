"""Low-poly copies of the cars for the AI racers and police in race mode.

The full cars are 200k-990k triangles; race mode can show 13 AI cars at once on a GTX 750 Ti,
so each AI car uses a decimated copy: one joined body mesh + four wheel meshes named like the
original wheel nodes (origin at the hub), textures scaled down to 512 px. The source GLB is
only read, never written.

Usage: blender -b -P tools/bl_lod.py -- <car id> [<car id> ...]
Writes assets/cars/<id>/<id>_lod.glb
"""
import os
import sys

import bmesh  # noqa: F401  (keeps Blender's mesh module loaded for the modifiers)
import bpy
import mathutils

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
BODY_TRIS = 26000
WHEEL_TRIS = 1400
TEX_MAX = 512
WHEELS = ["wheel_FL", "wheel_FR", "wheel_RL", "wheel_RR"]


def tris(o):
    return sum(len(p.vertices) - 2 for p in o.data.polygons)


def descendants(o):
    out = [o]
    for c in o.children:
        out += descendants(c)
    return out


def join_world(objs, name, origin):
    """New mesh object from objs, vertices in world space minus origin, no parent."""
    objs = [o for o in objs if o.type == "MESH" and len(o.data.polygons)]
    if not objs:
        return None
    copies = []
    for o in objs:
        me = o.data.copy()
        me.transform(o.matrix_world)
        me.transform(mathutils.Matrix.Translation(-origin))
        c = bpy.data.objects.new(o.name + "_c", me)
        bpy.context.collection.objects.link(c)
        copies.append(c)
    bpy.ops.object.select_all(action="DESELECT")
    for c in copies:
        c.select_set(True)
    bpy.context.view_layer.objects.active = copies[0]
    if len(copies) > 1:
        bpy.ops.object.join()
    j = bpy.context.view_layer.objects.active
    j.name = name
    j.data.name = name
    j.location = origin
    return j


def decimate(o, target):
    n = tris(o)
    if n <= target:
        return
    bpy.context.view_layer.objects.active = o
    m = o.modifiers.new("dec", "DECIMATE")
    m.ratio = max(0.005, target / n)
    m.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier=m.name)


def build(car_id):
    src = os.path.join(ROOT, "assets", "cars", car_id, f"{car_id}.glb")
    dst = os.path.join(ROOT, "assets", "cars", car_id, f"{car_id}_lod.glb")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=src)
    bpy.context.view_layer.update()
    orig = [o for o in bpy.data.objects]
    in_wheel = set()
    parts = []
    for wn in WHEELS:
        w = bpy.data.objects.get(wn)
        if w is None:
            raise SystemExit(f"{car_id}: no {wn}")
        d = descendants(w)
        in_wheel.update(x.name for x in d)
        hub = w.matrix_world.translation.copy()
        parts.append((wn, d, hub))
    body_src = [o for o in orig if o.type == "MESH" and o.name not in in_wheel]
    new = []
    b = join_world(body_src, "body", mathutils.Vector((0, 0, 0)))
    new.append(b)
    for wn, d, hub in parts:
        new.append(join_world(d, wn, hub))
    for o in orig:
        bpy.data.objects.remove(o, do_unlink=True)
    # the joined copies were made while the originals still held the names ("body.001"): rename now
    for o, nm in zip(new, ["body"] + [wn for wn, _d, _h in parts]):
        if o:
            o.name = nm
            o.data.name = nm
    decimate(b, BODY_TRIS)
    for o in new[1:]:
        if o:
            decimate(o, WHEEL_TRIS)
    for img in bpy.data.images:
        w, h = img.size
        if max(w, h) > TEX_MAX:
            s = TEX_MAX / max(w, h)
            img.scale(max(1, int(w * s)), max(1, int(h * s)))
            img.pack()
    total = sum(tris(o) for o in new if o)
    bpy.ops.export_scene.gltf(filepath=dst, export_format="GLB", export_yup=True, export_apply=True,
                              export_image_format="JPEG", export_jpeg_quality=85)
    print(f"LOD {car_id}: {total} tris -> {dst} ({os.path.getsize(dst) // 1024} KB)")


for cid in sys.argv[sys.argv.index("--") + 1:]:
    build(cid)
