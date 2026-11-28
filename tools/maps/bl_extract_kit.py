# Pull the individual buildings out of a scattered "city pack" scene (e.g. Pasha's City Pack 3,
# Sketchfab, Free Standard) into a building kit: one object per building, scaled to metres, origin at
# the centre of its footprint on the ground, facing -Y (its widest side).
#   blender -b --factory-startup --python tools/maps/bl_extract_kit.py -- <pack.glb> <scale> <out.glb> <out.json>
# scale: source units -> metres (City Pack 3 is in inches: 0.0254).
# Big flat pieces (ground plates, street strips) are dropped.
import bpy, bmesh, json, math, sys
from mathutils import Vector, Matrix
src, scale, out_glb, out_json = sys.argv[sys.argv.index("--") + 1:][:4]
scale = float(scale)
for o in list(bpy.context.scene.objects):
    bpy.data.objects.remove(o)
bpy.ops.import_scene.gltf(filepath=src)
meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH' and len(o.data.polygons)]
# bake transforms + scale into the mesh data, then split every mesh into loose parts
for o in meshes:
    o.data = o.data.copy()
    o.data.transform(Matrix.Scale(scale, 4) @ o.matrix_world)
    o.parent = None
    o.matrix_world = Matrix.Identity(4)
for o in [o for o in bpy.context.scene.objects if o.type != 'MESH']:
    bpy.data.objects.remove(o)
bpy.ops.object.select_all(action='DESELECT')
for o in meshes:
    o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
bpy.ops.mesh.separate(type='LOOSE')
parts = [o for o in bpy.context.scene.objects if o.type == 'MESH']
print("loose parts", len(parts))

def bbox(o):
    vs = [v.co for v in o.data.vertices]
    mn = Vector((min(v.x for v in vs), min(v.y for v in vs), min(v.z for v in vs)))
    mx = Vector((max(v.x for v in vs), max(v.y for v in vs), max(v.z for v in vs)))
    return mn, mx
info = []
for o in parts:
    mn, mx = bbox(o)
    info.append((o, mn, mx))
# drop ground plates / street strips: wide and flat, or anything wider than 150 m
keep = []
for o, mn, mx in info:
    w, d, h = mx.x - mn.x, mx.y - mn.y, mx.z - mn.z
    if max(w, d) > 150 or (h < 1.5 and max(w, d) > 8):
        bpy.data.objects.remove(o); continue
    keep.append((o, mn, mx))
# cluster parts whose footprints overlap (one building = shell + windows + roof parts)
n = len(keep); parent = list(range(n))
def find(i):
    while parent[i] != i:
        parent[i] = parent[parent[i]]; i = parent[i]
    return i
for i in range(n):
    _, a0, a1 = keep[i]
    for j in range(i + 1, n):
        _, b0, b1 = keep[j]
        if a0.x <= b1.x + 0.3 and b0.x <= a1.x + 0.3 and a0.y <= b1.y + 0.3 and b0.y <= a1.y + 0.3:
            parent[find(i)] = find(j)
groups = {}
for i in range(n):
    groups.setdefault(find(i), []).append(keep[i][0])
kit = []
k = 0
for objs in groups.values():
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    mn, mx = bbox(o)
    w, d, h = mx.x - mn.x, mx.y - mn.y, mx.z - mn.z
    if h < 4 or w < 4 or d < 4 or sum(len(p.vertices) - 2 for p in o.data.polygons) < 6:
        bpy.data.objects.remove(o); continue
    c = Vector(((mn.x + mx.x) / 2, (mn.y + mx.y) / 2, mn.z))
    o.data.transform(Matrix.Translation(-c))
    if d > w:  # widest side along X, so the long facade faces the street (-Y)
        o.data.transform(Matrix.Rotation(math.pi / 2, 4, 'Z'))
        w, d = d, w
    o.name = f"bld_{k:02d}"
    o.location = (k * 400.0, 0, 0)   # spread out in the kit file; the map builder places copies
    kit.append({"name": o.name, "w": round(w, 2), "d": round(d, 2), "h": round(h, 2),
                "tris": sum(len(p.vertices) - 2 for p in o.data.polygons)})
    k += 1
print("buildings", len(kit))
for b in sorted(kit, key=lambda b: b["h"]):
    print(b)
json.dump({"scale": scale, "buildings": kit}, open(out_json, "w"), indent=1)
bpy.ops.object.select_all(action='SELECT')
bpy.ops.export_scene.gltf(filepath=out_glb, export_format='GLB', use_selection=True, export_apply=True, export_yup=True,
                          export_image_format='AUTO', export_cameras=False, export_lights=False, export_animations=False)
print("DONE")
