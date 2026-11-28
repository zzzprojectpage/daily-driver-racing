# Make a car GLB game-ready (see AGENTS.md conventions).
# blender -b --factory-startup -P bl_prepare.py -- cars_cfg.json <car_id> <out_root> <preview_dir>
import bpy, bmesh, sys, re, json, math, os
import numpy as np
from mathutils import Vector, Matrix
args = sys.argv[sys.argv.index("--")+1:]
cfg = json.load(open(args[0])); car_id = args[1]; out_root = args[2]; prev_dir = args[3]
c = cfg[car_id]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=c["src"])
scn = bpy.context.scene
for o in list(scn.objects):
    if o.type == "MESH" and o.data.users > 1: o.data = o.data.copy()
for o in list(scn.objects):
    if o.type == "MESH":
        o.data.transform(o.matrix_world); o.parent = None; o.matrix_world = Matrix.Identity(4)
for o in list(scn.objects):
    if o.type != "MESH": bpy.data.objects.remove(o)
meshes = lambda: [o for o in scn.objects if o.type == "MESH"]
base = lambda o: o.name.split("__")[0]
def bb(o):
    if not o.data.vertices: return None
    co = np.empty(len(o.data.vertices)*3, dtype=np.float32); o.data.vertices.foreach_get("co", co); co = co.reshape(-1,3)
    return co.min(0), co.max(0)
def xform_all(M):
    for o in meshes(): o.data.transform(M)
def join(objs, name):
    if not objs: return None
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs: o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1: bpy.ops.object.join()
    j = bpy.context.view_layer.objects.active; j.name = name; j.data.name = name; return j
if c.get("unit", 1.0) != 1.0: xform_all(Matrix.Scale(c["unit"], 4))
dele = re.compile(c["delete_mat"], re.I) if c.get("delete_mat") else None
for o in meshes():
    mats = [s.material.name for s in o.material_slots if s.material]
    if (dele and any(dele.search(m) for m in mats)) or o.name in c.get("delete_obj", []):
        bpy.data.objects.remove(o)
# optional: join several objects into the steering wheel
if c.get("steer_join"):
    join([scn.objects[n] for n in c["steer_join"]], c["steer"])
# split objects holding all four wheels (or one axle) into corners
for name in c.get("wheel_objs", []):
    src = scn.objects.get(name)
    if src is None: print("WARN missing wheel obj", name); continue
    b = bb(src)
    cx, cy = c["split_center"] if c.get("split_center") else ((b[0][0]+b[1][0])/2, (b[0][1]+b[1][1])/2)
    for qx in (False, True):
        for qy in (False, True):
            d = src.copy(); d.data = src.data.copy(); d.name = f"{name}__{int(qx)}{int(qy)}"; scn.collection.objects.link(d)
            bm = bmesh.new(); bm.from_mesh(d.data)
            bad = [v for v in bm.verts if ((v.co.x > cx) != qx) or ((v.co.y > cy) != qy)]
            bmesh.ops.delete(bm, geom=bad, context="VERTS"); bm.to_mesh(d.data); bm.free()
            if not d.data.polygons: bpy.data.objects.remove(d)
    bpy.data.objects.remove(src)
for name, ratio in c.get("decimate", {}).items():
    for o in [o for o in meshes() if base(o) == name]:
        md = o.modifiers.new("dec", "DECIMATE"); md.ratio = ratio
        bpy.context.view_layer.objects.active = o; bpy.ops.object.modifier_apply(modifier=md.name)
        print("DECIMATED", o.name, len(o.data.polygons))
def wheel_like():
    res = []
    for o in meshes():
        b = bb(o)
        if b is None: continue
        s = b[1]-b[0]
        if 0.10 <= s[0] <= 0.42 and 0.40 <= s[1] <= 0.80 and 0.40 <= s[2] <= 0.80 and abs(s[1]-s[2]) < 0.06:
            res.append((len(o.data.polygons), o, (b[0]+b[1])/2, s))
    return res
wl = wheel_like()
mx = (min(r[2][0] for r in wl) + max(r[2][0] for r in wl))/2; my = (min(r[2][1] for r in wl) + max(r[2][1] for r in wl))/2
corners = {}
for t, o, ctr, s in sorted(wl, key=lambda r: (-r[3][1], -r[0])):
    key = (bool(ctr[0] > mx), bool(ctr[1] > my))
    if key not in corners: corners[key] = (o, ctr, s)
assert len(corners) == 4, f"wheel corners found: {len(corners)} {[(k, v[0].name) for k, v in corners.items()]}"
axle_a = float(np.mean([v[1][1] for k, v in corners.items() if not k[1]])); axle_b = float(np.mean([v[1][1] for k, v in corners.items() if k[1]])); xmid = float(np.mean([v[1][0] for v in corners.values()]))
radius = float(np.mean([v[2][1] for v in corners.values()]))/2
ground = float(np.mean([v[1][2] for v in corners.values()])) - radius
def find_steer():
    if c.get("steer"):
        o = scn.objects.get(c["steer"]); assert o, "steer object missing"; return o
    best = None
    for o in meshes():
        b = bb(o)
        if b is None: continue
        s = np.sort(b[1]-b[0]); ctr = (b[0]+b[1])/2; h = ctr[2]-ground
        if 0.26 <= s[1] <= 0.50 and 0.28 <= s[2] <= 0.55 and s[0] <= 0.30 and 0.62 <= h <= 1.20 and 0.22 <= abs(ctr[0]-xmid) <= 0.55 and min(axle_a, axle_b) < ctr[1] < max(axle_a, axle_b):
            if best is None or len(o.data.polygons) > len(best.data.polygons): best = o
    return best
steer = find_steer()
print("STEER", steer.name if steer else None)
if steer is not None:
    sb = bb(steer); sctr = (sb[0]+sb[1])/2
    front_is_pos = abs(sctr[1]-axle_b) < abs(sctr[1]-axle_a)
else:
    front_is_pos = c.get("front_is_pos", True)
M = Matrix.Translation((-xmid, -(axle_a+axle_b)/2, -ground))
if not front_is_pos: M = Matrix.Rotation(math.pi, 4, "Z") @ M
wb_meas = float(abs(axle_b-axle_a))
k = float(c["target_wheelbase"]/wb_meas) if c.get("target_wheelbase") else 1.0
print("WHEELBASE measured", wb_meas, "scale", k)
M = Matrix.Scale(k, 4) @ M
xform_all(M)
zmax = c.get("zmax", 1.62); L = c.get("half_len", 2.6)
for o in meshes():
    bm = bmesh.new(); bm.from_mesh(o.data)
    bad = [v for v in bm.verts if v.co.z < -0.08 or v.co.z > zmax or abs(v.co.x) > 1.15 or abs(v.co.y) > L]
    if bad: bmesh.ops.delete(bm, geom=bad, context="VERTS"); bm.to_mesh(o.data)
    bm.free()
    if not o.data.polygons: bpy.data.objects.remove(o)
wl = wheel_like(); corners = {}
for t, o, ctr, s in sorted(wl, key=lambda r: (-r[3][1], -r[0])):
    key = (bool(ctr[0] > 0), bool(ctr[1] > 0))
    if key not in corners: corners[key] = (o, ctr, s)
names = {(False, True): "FL", (True, True): "FR", (False, False): "RL", (True, False): "RR"}
calip = re.compile(r"calip|zacisk", re.I)
is_cal = lambda o: base(o) in c.get("caliper_objs", []) or any(calip.search(sl.material.name) for sl in o.material_slots if sl.material)
root = bpy.data.objects.new("car_root", None); scn.collection.objects.link(root)
info = {"wheels": {}}; used = set()
steer_name = steer.name if steer else None
for key, (wo, ctr, s) in corners.items():
    lo = ctr - s/2 - np.array([0.06, 0.03, 0.03]); hi = ctr + s/2 + np.array([0.06, 0.03, 0.03])
    parts, cal = [], []
    for o in meshes():
        if o.name == steer_name or o.name in used: continue
        b = bb(o)
        if b is None: continue
        if np.all(b[0] >= lo) and np.all(b[1] <= hi): (cal if is_cal(o) else parts).append(o)
    for o in parts + cal: used.add(o.name)
    n = names[key]
    w = join(parts, f"wheel_{n}")
    for o in [w] + ([join(cal, f"caliper_{n}")] if cal else []):
        o.data.transform(Matrix.Translation(Vector(-ctr))); o.location = Vector(ctr); o.parent = root
    info["wheels"][n] = {"center": [round(float(x), 4) for x in ctr], "radius": round(float(max(s[1], s[2])/2), 4), "width": round(float(s[0]), 4), "parts": len(parts), "calipers": len(cal)}
steer = scn.objects[steer_name] if steer_name else None
if steer is None:
    sc = np.array([-0.37, 0.55, 0.95]); axis = np.array([0.0, -0.9, 0.42])
else:
    co = np.empty(len(steer.data.vertices)*3, dtype=np.float64); steer.data.vertices.foreach_get("co", co); co = co.reshape(-1,3)
    sb = (co.min(0), co.max(0)); sc = (sb[0]+sb[1])/2
    w_, v_ = np.linalg.eigh(np.cov((co-co.mean(0)).T)); axis = v_[:, 0]
    if axis[1] > 0: axis = -axis
    steer.data.transform(Matrix.Translation(Vector(-sc))); steer.location = Vector(sc); steer.name = "steering_wheel"; steer.data.name = "steering_wheel"; steer.parent = root
rest = [o for o in meshes() if o.parent is None]
body = join(rest, "body"); body.parent = root
paint = None
for m in bpy.data.materials:
    if m.name == c.get("paint"): paint = m
if paint is None and c.get("paint") == "auto":
    area = {}
    for p in body.data.polygons:
        if p.material_index < len(body.material_slots) and body.material_slots[p.material_index].material:
            n = body.material_slots[p.material_index].material.name; area[n] = area.get(n, 0) + p.area
    paint = bpy.data.materials[max(area, key=area.get)]
if paint and paint.use_nodes:
    bsdf = next((n for n in paint.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf:
        if c.get("color"):
            for l in list(bsdf.inputs["Base Color"].links): paint.node_tree.links.remove(l)
            bsdf.inputs["Base Color"].default_value = (*c["color"], 1.0)
        bsdf.inputs["Metallic"].default_value = c.get("metallic", 0.5)
        bsdf.inputs["Roughness"].default_value = 0.3
        for nm, v in (("Coat Weight", 1.0), ("Coat Roughness", 0.03)):
            if nm in bsdf.inputs: bsdf.inputs[nm].default_value = v
    paint.name = "car_paint"
for img in bpy.data.images:
    w, h = img.size
    if max(w, h) > 2048: f = 2048/max(w, h); img.scale(int(w*f), int(h*f))
eye = Vector(sc) + Vector((0, -0.50, 0.27))
for o in meshes(): o.data.calc_loop_triangles()
tris = sum(len(o.data.loop_triangles) for o in meshes())
allb = [(bb(o)[0] + np.array(o.location), bb(o)[1] + np.array(o.location)) for o in meshes()]
lo = np.min([b[0] for b in allb], 0); hi = np.max([b[1] for b in allb], 0)
to_gl = lambda v: [round(float(v[0]), 4), round(float(v[2]), 4), round(float(-v[1]), 4)]
fl, rl = info["wheels"]["FL"]["center"], info["wheels"]["RL"]["center"]
info.update({
  "id": car_id, "triangles": int(tris), "scale_applied": round(k, 4),
  "size_m": {"length": round(float(hi[1]-lo[1]), 3), "width_incl_mirrors": round(float(hi[0]-lo[0]), 3), "height_incl_antenna": round(float(hi[2]-lo[2]), 3)},
  "wheelbase_m": round(float(fl[1]-rl[1]), 3),
  "track_front_m": round(float(info["wheels"]["FR"]["center"][0]-fl[0]), 3), "track_rear_m": round(float(info["wheels"]["RR"]["center"][0]-rl[0]), 3),
  "steering_wheel": {"pivot_gltf": to_gl(sc), "axis_gltf": to_gl(axis), "driver_side": "left" if sc[0] < 0 else "right", "separate_node": steer_name is not None},
  "driver_eye_gltf": to_gl(eye), "paint_material": paint.name if paint else None,
})
for n, wv in info["wheels"].items(): wv["center_gltf"] = to_gl(wv.pop("center"))
os.makedirs(f"{out_root}/{car_id}", exist_ok=True)
bpy.ops.export_scene.gltf(filepath=f"{out_root}/{car_id}/{car_id}.glb", export_format="GLB", export_yup=True)
json.dump(info, open(f"{out_root}/{car_id}.info.json", "w"), indent=1, default=float)
print("INFO", json.dumps(info, default=float))
scn.render.engine = "BLENDER_WORKBENCH"; scn.display.shading.light = "STUDIO"; scn.display.shading.color_type = "TEXTURE"
scn.render.resolution_x, scn.render.resolution_y = 800, 500
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); scn.collection.objects.link(cam); scn.camera = cam
ctr = Vector(((lo+hi)/2).tolist())
for tag, loc, tgt, lens in (("ext", ctr + Vector((-4.2, 4.6, 1.6)), ctr, 40), ("cockpit", eye, eye + Vector((0, 1, -0.12)), 18)):
    cam.location = loc; cam.data.lens = lens; cam.rotation_euler = (tgt - loc).to_track_quat("-Z", "Y").to_euler()
    scn.render.filepath = f"{prev_dir}/{car_id}_{tag}.png"; bpy.ops.render.render(write_still=True)
