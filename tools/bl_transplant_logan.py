# Blue Logan: take headlights, taillights, brakes, Dacia logos from logan_race and the interior from logan_police.
# blender -b --factory-startup -P bl_transplant_logan.py -- <cars_dir> <out.glb> <info.json> [dz_interior]
import bpy, bmesh, sys, json, numpy as np
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree
a = sys.argv[sys.argv.index("--")+1:]
cars, out_glb, out_info = a[0], a[1], a[2]
DZ_INT = float(a[3]) if len(a) > 3 else 0.05
bpy.ops.wm.read_factory_settings(use_empty=True)
scn = bpy.context.scene

def imp(path):
    before = set(bpy.data.objects); bpy.ops.import_scene.gltf(filepath=path)
    return {o.name.split(".")[0]: o for o in set(bpy.data.objects) - before}
def mat_names(o): return [s.material.name if s.material else "" for s in o.material_slots]
def extract(o, keep, name, world=True, region=None):
    """copy of o holding only faces whose material matches keep(matname) (and centroid in region)"""
    d = o.copy(); d.data = o.data.copy(); d.name = name; scn.collection.objects.link(d)
    d.parent = None
    if world: d.data.transform(o.matrix_world); d.matrix_world = Matrix.Identity(4)
    else: d.matrix_world = Matrix.Identity(4)
    mn = mat_names(d); bm = bmesh.new(); bm.from_mesh(d.data)
    bad = [f for f in bm.faces if not keep(mn[f.material_index] if f.material_index < len(mn) else "") or (region and not region(f.calc_center_median()))]
    bmesh.ops.delete(bm, geom=bad, context="FACES"); bm.to_mesh(d.data); bm.free()
    print("EXTRACT", name, len(d.data.polygons)); return d
def bbox(objs):
    co = np.concatenate([np.array([o.matrix_world @ v.co for v in o.data.vertices]) for o in objs if len(o.data.vertices)])
    return co.min(0), co.max(0)
def fit(objs, src_lo, src_hi, dst_lo, dst_hi):
    s = (dst_hi - dst_lo) / np.maximum(src_hi - src_lo, 1e-6); sc = (src_lo + src_hi)/2; dc = (dst_lo + dst_hi)/2
    M = Matrix.Translation(Vector(dc)) @ Matrix.Diagonal((*s, 1.0)) @ Matrix.Translation(Vector(-sc))
    for o in objs: o.data.transform(M)
    print("FIT scale", np.round(s, 3), "move", np.round(dc - sc, 3))
def cut(o, test, label):
    mn = mat_names(o); bm = bmesh.new(); bm.from_mesh(o.data)
    bad = [f for f in bm.faces if test(mn[f.material_index] if f.material_index < len(mn) else "", f.calc_center_median())]
    used = {}
    for f in bad: m = mn[f.material_index]; used[m] = used.get(m, 0) + 1
    bmesh.ops.delete(bm, geom=bad, context="FACES"); bm.to_mesh(o.data); bm.free()
    print("CUT", label, used)
base = lambda m: m.split(".")[0]
def join(objs, name):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs: o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1: bpy.ops.object.join()
    j = bpy.context.view_layer.objects.active; j.name = name; return j
def remove(objs):
    for o in objs: bpy.data.objects.remove(o)

# ---- the blue Logan first, so its names stay clean
B = imp(f"{cars}/../downloads/logan-tiunov/logan_game_v1_before_parts.glb")  # always start from the pre-swap car
# ---- donor 1: race Logan
R = imp(f"{cars}/logan_race/logan_race.glb")
rb = R["body"]
head = [extract(rb, lambda m, k=k: m.startswith(k), f"g_head_{k}") for k in ("mat_geam", "headlight", "ceva_faruri", "chromatic")]
tail = [extract(rb, lambda m, k=k: m.startswith(k), f"g_tail_{k}") for k in ("taillights_off", "taillights_no_light")]
logo_f = extract(rb, lambda m: m.startswith("dacia_logo"), "g_logo_front", region=lambda c: c.y > 0)
GR_RACE = lambda c: abs(c.x) < 0.45 and c.y > 1.88 and 0.565 < c.z < 0.771
grille = [extract(rb, lambda m: m.startswith("interior"), "g_grille_louvres", region=GR_RACE),
          extract(rb, lambda m: m.startswith("mat_caroserie_chrome"), "g_grille_chrome")]
logo_r = extract(rb, lambda m: m.startswith("dacia_logo"), "g_logo_rear", region=lambda c: c.y < 0)
brakes = {}
for n in ("FL", "FR", "RL", "RR"):
    w = R[f"wheel_{n}"]
    brakes[n] = [extract(w, lambda m: m.startswith("Material_431") or m.startswith("mat_discuri_tamburi"), f"g_brake_{n}", world=False)]
    if f"caliper_{n}" in R: brakes[n].append(extract(R[f"caliper_{n}"], lambda m: True, f"g_cal_{n}", world=False))
remove(R.values())
# ---- donor 2: police Logan, interior only
P = imp(f"{cars}/logan_police/logan_police.glb")
interior = extract(P["body"], lambda m: m == "interior", "g_interior", region=lambda c: -1.80 < c.y < 1.25)
steer_new = extract(P["steering_wheel"], lambda m: True, "g_steer")
remove(P.values())
# split into loose parts; the 2nd-gen headliner, visors and pillar covers do not match the 1st-gen body: drop them
bpy.ops.object.select_all(action="DESELECT"); interior.select_set(True); bpy.context.view_layer.objects.active = interior
bpy.ops.object.mode_set(mode="EDIT"); bpy.ops.mesh.select_all(action="SELECT"); bpy.ops.mesh.separate(type="LOOSE"); bpy.ops.object.mode_set(mode="OBJECT")
keep, mirror, dropped = [], [], 0
for o in list(bpy.context.selected_objects):
    lo, hi = bbox([o]); c = (lo + hi)/2
    is_mirror = abs(c[0]) < 0.13 and 0.3 < c[1] < 0.55 and lo[2] > 1.2
    roof = lo[2] > 1.28 and not is_mirror                                  # headliner, header trim, visors, dome light
    pillar = abs(c[0]) > 0.45 and hi[2] > 1.25 and hi[2] - lo[2] > 0.25    # A / B / C pillar covers
    rear_surround = lo[2] > 1.1 and hi[2] > 1.3 and c[1] < -1.0             # rear window surround
    trunk = c[1] < -1.78
    if roof or pillar or rear_surround or trunk: bpy.data.objects.remove(o); dropped += 1
    elif is_mirror: mirror.append(o)
    else: keep.append(o)
interior = join(keep, "g_interior"); mirror = join(mirror, "g_mirror")
print("INTERIOR parts kept", len(keep), "dropped", dropped)
# fit to the blue cabin: belt line +0.03 m, width of the side glass, windshield base and rear window base
WS_B = lambda z: 1.017 - (z - 1.076) / 0.593        # blue windshield inner line: y at height z
SX = 1.07; SY = (1.11 + 1.691) / (1.174 + 1.678); BY = 1.11 - SY * 1.174
FIT_INT = Matrix.Translation((0, BY, DZ_INT)) @ Matrix.Diagonal((SX, SY, 1.0, 1.0))
interior.data.transform(FIT_INT)
co = np.array([v.co[:] for v in steer_new.data.vertices]); sc0 = Vector((co.min(0) + co.max(0))/2)
steer_new.data.transform(Matrix.Translation(FIT_INT @ sc0 - sc0))           # move only, keep the rim round
ml, mh = bbox([mirror]); target = Vector((0.0, WS_B(1.44) - 0.012, 1.44))
mirror.data.transform(Matrix.Translation(target - Vector((float((ml[0] + mh[0])/2), float(mh[1]), float(mh[2])))))
cut(interior, lambda m, c: (c.z > 0.98 and c.y > WS_B(c.z) - 0.01) or c.y > 1.13, "police dash in front of the blue windshield")
# ---- the blue Logan
body = B["body"]; assert body.matrix_world == Matrix.Identity(4) or np.allclose(np.array(body.matrix_world), np.eye(4), atol=1e-6)
# lamps: blue lenses are material_7 (grey), with material_9 / material / material_6 inside, and fari (glass) at the front
def fit2(objs, src_lo, src_hi, dst_lo, dst_hi, front):
    s = (dst_hi - dst_lo) / np.maximum(src_hi - src_lo, 1e-6); s[1] = (s[0] + s[2]) / 2
    sc = (src_lo + src_hi)/2; dc = (dst_lo + dst_hi)/2
    ya = (src_hi[1], dst_hi[1]) if front else (src_lo[1], dst_lo[1])
    M = Matrix.Diagonal((*s, 1.0)) @ Matrix.Translation(Vector((-sc[0], -ya[0], -sc[2])))
    M = Matrix.Translation(Vector((dc[0], ya[1], dc[2]))) @ M
    for o in objs: o.data.transform(M)
    print("FIT", "front" if front else "rear", "scale", np.round(s, 3))
FL_MATS = {"material_7", "material_9", "fari"}; RL_MATS = {"material_7", "material_9", "material", "material_6"}
FRONT = lambda c: 0.3 < abs(c.x) < 0.86 and c.y > 1.55 and 0.6 < c.z < 0.9
REAR = lambda c: 0.3 < abs(c.x) < 0.88 and c.y < -1.85 and 0.7 < c.z < 1.15
GLASS = {"stTon", "material_11", "sto1", "zerkalo", "car_paint"}
for objs, mats, reg, front, lab in ((head, FL_MATS, FRONT, True, "head"),):
    if front: t = extract(body, lambda m: base(m) in mats, "tmp_" + lab, region=reg)
    else: t = extract(body, lambda m: base(m) in mats or base(m) == "plast", "tmp_" + lab,
                      region=lambda c: (reg(c) and abs(c.x) > 0.4) or (0.4 < abs(c.x) < 0.9 and c.y < -1.8 and 0.78 < c.z < 1.25))
    bl, bh = bbox([t]); remove([t]); rl, rh = bbox(objs)
    print(lab.upper(), "blue", np.round(bl, 3), np.round(bh, 3), "race", np.round(rl, 3), np.round(rh, 3))
    fit2(objs, rl, rh, bl, bh, front)
    cut(body, lambda m, c: base(m) in mats and reg(c), "old " + lab)
    if not front: tl, th = bl, bh
# taillights: fit each side on its rear-facing lens surface (the race lamp's hidden housing would skew a bbox fit)
def face_stats(objs, keep):
    pts, ys = [], []
    for o in objs:
        mn_ = mat_names(o)
        for p in o.data.polygons:
            if keep(mn_[p.material_index] if p.material_index < len(mn_) else "", p.center, p.normal):
                pts += [o.data.vertices[i].co[:] for i in p.vertices]; ys.append(p.center.y)
    a_ = np.array(pts); return a_.min(0), a_.max(0), float(np.mean(ys))
def split_side(o, side):
    return extract(o, lambda m: True, f"{o.name}_{'L' if side < 0 else 'R'}", region=lambda c: c.x * side > 0.3)  # drops the race car's centre third brake light
tail_sides = []
for side in (-1, 1):
    objs = [split_side(o, side) for o in tail]
    sl, sh, sy = face_stats(objs, lambda m, c, n: n.y < -0.4)
    dl, dh, dy = face_stats([body], lambda m, c, n: base(m) == "material_7" and c.y < -1.8 and c.x * side > 0.3 and n.y < -0.3)
    sc = (dh - dl) / np.maximum(sh - sl, 1e-6); sc[1] = (sc[0] + sc[2]) / 2
    M = Matrix.Translation(Vector(((dl[0] + dh[0])/2, dy - 0.004, (dl[2] + dh[2])/2))) @ Matrix.Diagonal((*sc, 1.0)) @ Matrix.Translation(Vector((-(sl[0] + sh[0])/2, -sy, -(sl[2] + sh[2])/2)))
    for o in objs: o.data.transform(M)
    print("TAIL side", side, "blue lens", np.round(dl, 3), np.round(dh, 3), "race lens", np.round(sl, 3), np.round(sh, 3), "scale", np.round(sc, 3))
    tail_sides += objs
remove(tail); tail = tail_sides
tl, th = face_stats([body], lambda m, c, n: base(m) == "material_7" and c.y < -1.8)[:2]
cut(body, lambda m, c: base(m) in RL_MATS and REAR(c), "old tail")
# interior: remove blue cabin trim, keep paint, glass and floor
CAB = lambda c: abs(c.x) < 0.80 and -1.15 < c.y < 1.02 and 0.36 < c.z < 1.56
cut(body, lambda m, c: base(m) not in GLASS and CAB(c), "old interior")
# leftovers just outside that box: old dash in front of it, parcel shelf behind it, old carpet under the police floor
DASH = lambda c: abs(c.x) < 0.72 and 1.0 < c.y < 1.16 and 0.36 < c.z < 0.93
SHELF = lambda c: abs(c.x) < 0.80 and ((-1.33 < c.y < -1.1 and 0.36 < c.z < 1.10) or (-1.72 < c.y <= -1.33 and 0.95 < c.z < 1.17))
cut(body, lambda m, c: base(m) in ("plast", "metall") and (DASH(c) or SHELF(c)), "old dash/shelf leftovers")
cut(body, lambda m, c: base(m) == "plast" and abs(c.x) < 0.78 and -1.2 < c.y < 1.05 and 0.25 < c.z < 0.37, "old carpet")
# the paint is double-sided, so pillars, door frames and roof showed blue from inside: add a dark lining
# 4 mm inside the shell, normals flipped, single-sided (invisible from outside)
lin = extract(body, lambda m: base(m) == "car_paint", "lining", world=False,
              region=lambda c: (c.z > 0.95 and abs(c.x) < 0.95 and -1.75 < c.y < 1.25) or (c.z > 0.28 and 0.55 < abs(c.x) < 0.95 and -1.3 < c.y < 1.15))
bm = bmesh.new(); bm.from_mesh(lin.data)
for v in bm.verts: v.co -= v.normal * 0.004
bmesh.ops.reverse_faces(bm, faces=bm.faces[:]); bm.to_mesh(lin.data); bm.free()
lm = bpy.data.materials.new("interior_lining"); lm.use_backface_culling = True
lb = lm.node_tree.nodes.get("Principled BSDF") if lm.use_nodes else None
if lb is None: lm.use_nodes = True; lb = lm.node_tree.nodes["Principled BSDF"]
lb.inputs["Base Color"].default_value = (0.30, 0.30, 0.31, 1); lb.inputs["Roughness"].default_value = 0.85  # light grey trim: pillars + headliner
lin.data.materials.clear(); lin.data.materials.append(lm)
for p in lin.data.polygons: p.material_index = 0
print("LINING faces", len(lin.data.polygons))
# steering wheel: police wheel replaces the blue one
sw = B["steering_wheel"]
co = np.array([v.co[:] for v in steer_new.data.vertices]); pv = (co.min(0) + co.max(0))/2
w_, v_ = np.linalg.eigh(np.cov((co - co.mean(0)).T)); axis = v_[:, 0]
if axis[1] > 0: axis = -axis
steer_new.data.transform(Matrix.Translation(Vector(-pv)))
old = sw.data; sw.data = steer_new.data; sw.data.name = "steering_wheel"; sw.location = Vector(pv); sw.rotation_mode = "QUATERNION"; sw.rotation_quaternion = (1, 0, 0, 0)
bpy.data.objects.remove(steer_new); bpy.data.meshes.remove(old)
# brakes: race parts keep their offset from the wheel centre
root = B["car_root"]; calipers = {}
for n, parts in brakes.items():
    wheel = B[f"wheel_{n}"]; ctr = wheel.matrix_world.translation.copy()
    # flat black backings behind the spokes hid the brakes: the chernot disc and a plate in the tyre mesh (r < 0.2 m)
    cut(wheel, lambda m, c: base(m) == "chernot" or (base(m) == "plast_0" and (c.y**2 + c.z**2) ** 0.5 < 0.2), f"backing {n}")
    disc = parts[0]; disc.matrix_world = Matrix.Translation(ctr)
    bpy.ops.object.select_all(action="DESELECT"); disc.select_set(True); wheel.select_set(True)
    bpy.context.view_layer.objects.active = wheel; bpy.ops.object.join()
    if len(parts) > 1:
        cal = parts[1]; cal.name = f"caliper_{n}"; cal.data.name = cal.name
        cal.parent = root; cal.matrix_world = Matrix.Translation(ctr); calipers[n] = cal.name
# logos: front logo replaces the round grille badge, rear logo sits on the boot lid
bm = bmesh.new(); bm.from_mesh(body.data); bm.faces.ensure_lookup_table(); tree = BVHTree.FromBMesh(bm); bm.free()
mn = mat_names(body)
badge = [p for p in body.data.polygons if mn[p.material_index] == "hrom" and abs(p.center.x) < 0.07 and p.center.y > 1.6]
bz = np.array([p.center.z for p in badge]); print("BADGE faces", len(badge), "z", np.round([bz.min(), bz.max()], 3) if len(bz) else None)
def place(logo, z, front):
    lo, hi = bbox([logo]); c = (lo + hi)/2
    org = Vector((0, 3 if front else -3, z)); d = Vector((0, -1 if front else 1, 0))
    hit = tree.ray_cast(org, d); assert hit[0] is not None, "no surface for logo"
    y_back = lo[1] if front else hi[1]
    dy = (hit[0].y + (0.004 if front else -0.004)) - y_back
    logo.data.transform(Matrix.Translation((-c[0], dy, z - c[2])))
    print("LOGO", logo.name, "surface y", round(hit[0].y, 3), "z", round(z, 3))
# one grille opening like the real phase-1 Logan: remove the centre divider, bars, black backing and old badge,
# then black backing + race louvres (trimmed to the outline) + race chrome bar under the bonnet + shield in the middle
VPTS = [(0.0, 0.668), (0.30, 0.692), (0.40, 0.688), (0.50, 0.674)]   # bottom edge: V up from the shield, down to the headlight corner
VZ = lambda ax: float(np.interp(ax, [p[0] for p in VPTS], [p[1] for p in VPTS]))
TOPZ, SIDEX = 0.744, 0.50
INSIDE = lambda x, z, m=0.0: VZ(abs(x)) + m < z < TOPZ + 0.006 - m and abs(x) < SIDEX - m
bmg = bmesh.new(); bmg.from_mesh(body.data); bmg.faces.ensure_lookup_table(); gtree = BVHTree.FromBMesh(bmg)
def hit_y(x, z):
    loc, n_, idx, d_ = gtree.ray_cast(Vector((x, 4.0, z)), Vector((0, -1, 0)))
    return loc.y if loc is not None else None
XS = np.linspace(-0.46, 0.46, 47)
lip = np.array([hit_y(x, 0.758) for x in XS]); bump = np.array([hit_y(x, 0.660) for x in XS])
surf = (lip + bump) / 2                       # grille face line between bonnet lip and bumper top
SURF = lambda x: float(np.interp(x, XS, surf))
print("GRILLE face y: centre", round(SURF(0), 3), "x=0.4", round(SURF(0.4), 3), "lip", round(float(lip[23]), 3), "bumper", round(float(bump[23]), 3))
bmg.free()
# clean cut of the nose panel (divider + the arms beside the headlights): bisect along the V, the top line and the sides first
bm2 = bmesh.new(); bm2.from_mesh(body.data); mn2 = mat_names(body)
NOSE = lambda f: mn2[f.material_index] == "car_paint" and (lambda c: c.y > 1.80 and abs(c.x) < SIDEX + 0.03 and 0.65 < c.z < 0.76)(f.calc_center_median())
PLANES = [((0, 0, TOPZ), (0, 0, 1), None), ((SIDEX, 0, 0), (1, 0, 0), None), ((-SIDEX, 0, 0), (1, 0, 0), None)]
for side in (-1, 1):
    for (x0, z0), (x1, z1) in zip(VPTS[:-1], VPTS[1:]):
        PLANES.append(((side * x0, 0, z0), (-(z1 - z0) * side, 0, x1 - x0), (side, x0 - 0.02, x1 + 0.02)))
for co_, no_, rng in PLANES:
    fs = [f for f in bm2.faces if NOSE(f) and (rng is None or rng[1] <= f.calc_center_median().x * rng[0] <= rng[2])]
    geom = list({v for f in fs for v in f.verts}) + list({e for f in fs for e in f.edges}) + fs
    bmesh.ops.bisect_plane(bm2, geom=geom, dist=1e-6, plane_co=co_, plane_no=Vector(no_).normalized())
bm2.to_mesh(body.data); bm2.free()
cut(body, lambda m, c: c.y > 1.80 and ((base(m) in ("hrom", "chern") and abs(c.x) < 0.47 and 0.64 < c.z < 0.75)
                     or (base(m) == "plast" and INSIDE(c.x, c.z))
                     or (base(m) in ("plast", "chern", "hrom", "metall") and abs(c.x) < 0.075 and 0.735 < c.z < 0.80)   # top arc of the old round badge
                     or (base(m) == "car_paint" and VZ(abs(c.x)) < c.z < TOPZ and abs(c.x) < SIDEX)),   # paint: divider + arms
    "old grille divider, bars, backing, round badge")
# backing: curved black panel 4.5 cm behind the grille face, slightly larger than the outline
verts, faces = [], []
ZS = np.linspace(0.655, 0.762, 7); XB = np.linspace(-0.465, 0.465, 25)
for z in ZS:
    for x in XB: verts.append((x, SURF(x) - 0.045, z))
for i in range(len(ZS) - 1):
    for j in range(len(XB) - 1):
        k = i * len(XB) + j; faces.append((k, k + 1, k + 1 + len(XB), k + len(XB)))
me = bpy.data.meshes.new("g_grille_backing"); me.from_pydata(verts, [], faces); me.update()
backing = bpy.data.objects.new("g_grille_backing", me); scn.collection.objects.link(backing)
bk = bpy.data.materials.new("grille_black"); bk.use_nodes = True
bkb = bk.node_tree.nodes["Principled BSDF"]; bkb.inputs["Base Color"].default_value = (0.01, 0.01, 0.01, 1); bkb.inputs["Roughness"].default_value = 0.7
me.materials.append(bk)
# louvres: four dark slats like the real phase-1 grille (the race car's slats are mostly texture and read as flat black)
louv, chrome = grille
remove([louv])
sv, sf = [], []
XL = np.linspace(-0.455, 0.455, 92)
for zk in (0.680, 0.698, 0.716, 0.734):
    run = []
    for x in list(XL) + [None]:
        if x is not None and VZ(abs(x)) + 0.004 < zk and abs(x) > 0.05:    # gap behind the shield
            run.append(x); continue
        if len(run) >= 2:
            base_i = len(sv)
            for x_ in run:
                yf = SURF(x_) - 0.012
                sv += [(x_, yf, zk), (x_, yf - 0.026, zk + 0.010)]
            for i in range(len(run) - 1):
                a_ = base_i + 2 * i; sf.append((a_, a_ + 2, a_ + 3, a_ + 1))
        run = []
me = bpy.data.meshes.new("g_grille_slats"); me.from_pydata(sv, [], sf); me.update()
louv = bpy.data.objects.new("g_grille_slats", me); scn.collection.objects.link(louv)
sm = bpy.data.materials.new("grille_slats"); sm.use_nodes = True
smb = sm.node_tree.nodes["Principled BSDF"]; smb.inputs["Base Color"].default_value = (0.035, 0.035, 0.038, 1); smb.inputs["Roughness"].default_value = 0.45
me.materials.append(sm); print("SLATS faces", len(sf))
# chrome bar along the top edge, under the bonnet lip
cl, ch = bbox([chrome])
M = Matrix.Translation((0, SURF(0) + 0.003, 0.746)) @ Matrix.Diagonal((0.447 / 0.429, 1.0, 1.0, 1.0)) @ Matrix.Translation((0, -float(ch[1]), -float((cl[2] + ch[2]) / 2)))
chrome.data.transform(M)
# shield centred in the opening, 1 cm proud of the grille face
gl_, gh_ = bbox([logo_f]); lc = (gl_ + gh_) / 2; u = 1.0
logo_f.data.transform(Matrix.Translation((0, SURF(0) + 0.010 - u * (float(gh_[1]) - float(lc[1])), 0.708)) @ Matrix.Scale(u, 4) @ Matrix.Translation(Vector(-lc)))
remove([chrome])                      # no chrome bar across the top (owner's choice: it covered the shield)
grille = [louv, backing]
# the shield is taller than the opening: cut the blue paint (bonnet-edge strip above, V below) wherever it sits in front of it
bml = bmesh.new(); bml.from_mesh(logo_f.data); ltree = BVHTree.FromBMesh(bml); bml.free()
def covers(m, c):
    if base(m) != "car_paint" or abs(c.x) > 0.06 or not (0.62 < c.z < 0.80) or c.y < 1.9: return False
    hit = ltree.ray_cast(Vector((c.x, c.y + 0.001, c.z)), Vector((0, -1, 0)), 0.12)
    return hit[0] is not None
cut(body, covers, "blue paint in front of the shield")
place(logo_r, float((tl[2] + th[2])/2) + 0.02, False)
# join grafts into the body
grafts = head + tail + grille + [logo_f, logo_r, interior, mirror, lin]
bpy.ops.object.select_all(action="DESELECT")
for o in grafts + [body]: o.select_set(True)
bpy.context.view_layer.objects.active = body; bpy.ops.object.join(); body.name = "body"
# windshield + both front door windows (material_11): clear glass; rear doors + rear window (stTon) stay black
g = bpy.data.materials["material_11"]; g.name = "glass_front_clear"
gb = next(n for n in g.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
for l in list(gb.inputs["Base Color"].links) + list(gb.inputs["Alpha"].links): g.node_tree.links.remove(l)
gb.inputs["Base Color"].default_value = (0.72, 0.80, 0.82, 1.0); gb.inputs["Alpha"].default_value = 0.18
gb.inputs["Metallic"].default_value = 0.0; gb.inputs["Roughness"].default_value = 0.03
if hasattr(g, "surface_render_method"): g.surface_render_method = "BLENDED"
for img in bpy.data.images:
    w, h = img.size
    if max(w, h) > 2048: f = 2048/max(w, h); img.scale(int(w*f), int(h*f))
bpy.ops.export_scene.gltf(filepath=out_glb, export_format="GLB", export_yup=True)
to_gl = lambda v: [round(float(v[0]), 4), round(float(v[2]), 4), round(float(-v[1]), 4)]
eye = Vector(pv) + Vector((0, -0.50, 0.27))
for o in scn.objects:
    if o.type == "MESH": o.data.calc_loop_triangles()
info = {"triangles": sum(len(o.data.loop_triangles) for o in scn.objects if o.type == "MESH"),
        "steering_wheel": {"pivot": to_gl(pv), "axis": to_gl(axis)}, "driver_eye": to_gl(eye), "calipers": calipers}
json.dump(info, open(out_info, "w"), indent=1); print("INFO", info)
# previews
scn.render.engine = "BLENDER_WORKBENCH"; scn.display.shading.light = "STUDIO"; scn.display.shading.color_type = "TEXTURE"
scn.render.resolution_x, scn.render.resolution_y = 700, 440
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); scn.collection.objects.link(cam); scn.camera = cam
views = {"front": ((0.9, 4.6, 0.9), (0, 2.0, 0.6), 50), "rear": ((-0.9, -4.6, 1.0), (0, -2.0, 0.75), 50),
         "fwheel": ((-2.2, 1.6, 0.4), (-0.75, 1.32, 0.33), 50), "cockpit": (tuple(eye), tuple(eye + Vector((0, 1, -0.12))), 18),
         "ext": ((-4.2, 4.6, 2.2), (0, 0, 0.7), 40), "side_in": ((2.6, 0.2, 1.25), (0, 0.2, 0.9), 26)}
for k, (loc, tgt, lens) in views.items():
    cam.location = Vector(loc); cam.data.lens = lens; cam.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    scn.render.filepath = out_glb.rsplit("/", 1)[0] + f"/prev_{k}.png"; bpy.ops.render.render(write_still=True)
