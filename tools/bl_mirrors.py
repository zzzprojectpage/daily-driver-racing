"""Measure each car's mirror glass (plane + outline) and store it in cars.json as "mirrors".

blender -b --factory-startup -P tools/bl_mirrors.py -- assets/cars [preview_dir]

Per mirror: material prefix + region (L/R side mirror, C interior mirror) + optional box
(Blender coords). Rear-facing faces on the dominant plane are kept; their convex hull,
shrunk a little, is the glass outline. Output is in glTF/car coords (x, up, -fwd).
"""
import bpy, bmesh, sys, json, os, numpy as np
from mathutils import Vector

args = sys.argv[sys.argv.index("--") + 1:]
root = args[0]
prev = args[1] if len(args) > 1 else None

def L(m, box=None): return {"id": "L", "mat": m, "box": box}
def R(m, box=None): return {"id": "R", "mat": m, "box": box}
def C(m, box=None, front=False): return {"id": "C", "mat": m, "box": box, "front": front}
# box = (cx, cy, cz, hx, hy, hz) in Blender coords (x right, y forward, z up)
SPECS = {
    "logan":        [L("zerkalo"), R("zerkalo"), C("interior", (0, .276, 1.347, .13, .04, .045))],
    "logan_police": [L("plastics_chrome", (-.868, .654, 1.021, .11, .05, .09)),
                     R("plastics_chrome", (.868, .654, 1.021, .11, .05, .09)),
                     C("interior", (-.006, .382, 1.287, .13, .04, .045))],
    "logan_race":   [L("mirrors_new"), R("mirrors_new"), C("mirrors_new")],
    "mazda3":       [L("mirror"), R("mirror"), C("mirrorB")],
    "megane":       [L("bump_round__spec_"), R("bump_round__spec_"), C("bump_round__spec_")],
    "focus":        [L("gri__env"), R("gri__env"), C("", (0, .326, 1.33, .11, .025, .035), front=True)],
}
SHRINK = {"C": 0.94}   # interior mirrors: the face includes the housing rim

def region(rid, c):
    if rid == "L": return c.x < -0.6 and 0.75 < c.z < 1.3 and -0.2 < c.y < 1.2
    if rid == "R": return c.x > 0.6 and 0.75 < c.z < 1.3 and -0.2 < c.y < 1.2
    return abs(c.x) < 0.3 and 1.15 < c.z < 1.5 and 0.0 < c.y < 1.0

def hull2d(p):
    p = sorted(set(map(tuple, np.round(p, 5))))
    def half(pts):
        h = []
        for q in pts:
            while len(h) >= 2 and np.cross(np.subtract(h[-1], h[-2]), np.subtract(q, h[-2])) <= 0: h.pop()
            h.append(q)
        return h
    lo, hi = half(p), half(p[::-1])
    return np.array(lo[:-1] + hi[:-1])

def to_gl(v): return [round(float(v[0]), 4), round(float(v[2]), 4), round(float(-v[1]), 4)]

cars_path = os.path.join(root, "cars.json")
cars = json.load(open(cars_path))
for car in cars["cars"]:
    cid = car["id"]
    if cid not in SPECS: continue
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=f"{root}/{cid}/{cid}.glb")
    o = bpy.data.objects["body"]
    bm = bmesh.new(); bm.from_mesh(o.data); bm.transform(o.matrix_world)
    bm.normal_update()
    mats = [m.name for m in o.data.materials]
    out = []
    for sp in SPECS[cid]:
        box = sp["box"]
        def ok(f):
            c = f.calc_center_median()
            if not mats[f.material_index].startswith(sp["mat"]) or f.normal.y > -0.5: return False
            if box: return all(abs(c[i] - box[i]) < box[3 + i] for i in range(3))
            return region(sp["id"], c)
        faces = [f for f in bm.faces if ok(f)]
        if not faces: print(f"!! {cid} {sp['id']}: no faces"); continue
        # dominant plane: area-weighted normal of the biggest faces
        areas = np.array([f.calc_area() for f in faces])
        nrm = sum((f.normal * a for f, a in zip(faces, areas)), Vector()).normalized()
        cen = sum((f.calc_center_median() * a for f, a in zip(faces, areas)), Vector()) / areas.sum()
        if sp.get("front"):   # glass is the rear-most layer (housing sits behind it)
            cen = cen + nrm * max((f.calc_center_median() - cen).dot(nrm) for f in faces)
        keep = [f for f in faces if f.normal.dot(nrm) > 0.95 and abs((f.calc_center_median() - cen).dot(nrm)) < 0.006]
        pts = np.array([v.co[:] for f in keep for v in f.verts])
        d = float(np.max((pts - np.array(cen[:])) @ np.array(nrm[:])))      # front-most layer
        org = np.array(cen[:]) + np.array(nrm[:]) * d
        upw = np.array([0, 0, 1.0]); n = np.array(nrm[:])
        vax = upw - upw.dot(n) * n; vax /= np.linalg.norm(vax); uax = np.cross(n, vax)
        uv = np.stack([(pts - org) @ uax, (pts - org) @ vax], 1)
        h = hull2d(uv)
        mid = (h.max(0) + h.min(0)) / 2
        h = mid + (h - mid) * SHRINK.get(sp["id"], 1.0)
        org2 = org + uax * mid[0] + vax * mid[1]
        h = h - mid
        outline = [to_gl(org2 + uax * a + vax * b) for a, b in h]
        area = 0.5 * abs(np.dot(h[:, 0], np.roll(h[:, 1], 1)) - np.dot(h[:, 1], np.roll(h[:, 0], 1)))
        out.append({"id": sp["id"], "center": to_gl(org2), "normal": to_gl(n), "outline": outline})
        print(f"OK {cid} {sp['id']}: {len(keep)}/{len(faces)} faces, {len(h)} pts, {area*1e4:.0f} cm2, "
              f"size {np.ptp(h,0).round(3)} m, ctr {to_gl(org2)} n {to_gl(n)}")
        # preview marker: red outline object
        if prev:
            me = bpy.data.meshes.new("mk"); vs = [tuple(org2 + uax * a + vax * b + n * 0.003) for a, b in h]
            me.from_pydata(vs, [], [list(range(len(vs)))]); ob = bpy.data.objects.new("mk_" + sp["id"], me)
            bpy.context.scene.collection.objects.link(ob)
            mat = bpy.data.materials.new("mk"); mat.use_nodes = True
            bsdf = mat.node_tree.nodes["Principled BSDF"]; bsdf.inputs["Base Color"].default_value = (1, 0, 0, 1)
            bsdf.inputs["Emission Color"].default_value = (1, 0, 0, 1); bsdf.inputs["Emission Strength"].default_value = 3
            me.materials.append(mat)
    car["mirrors"] = out
    if prev:
        scn = bpy.context.scene
        scn.render.engine = "BLENDER_EEVEE"; scn.render.resolution_x = 900; scn.render.resolution_y = 600
        w = bpy.data.worlds.new("w"); scn.world = w; w.use_nodes = True
        w.node_tree.nodes["Background"].inputs[1].default_value = 1.0
        cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); scn.collection.objects.link(cam); scn.camera = cam
        ey = Vector((car["driver_eye"][0], -car["driver_eye"][2], car["driver_eye"][1]))
        for name, pos, tgt, lens in [("rear", (0.0, -4.5, 1.6), (0, 0.4, 1.0), 40), ("eye", ey, ey + Vector((0, 1, -0.15)), 14)]:
            cam.location = pos; cam.data.lens = lens
            cam.rotation_euler = (Vector(tgt) - Vector(pos)).to_track_quat("-Z", "Y").to_euler()
            scn.render.filepath = f"{prev}/{cid}_{name}.png"; bpy.ops.render.render(write_still=True)

json.dump(cars, open(cars_path, "w"), indent=2)
print("wrote", cars_path)
