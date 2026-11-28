# Build the NYC I-95 driving map from 99.Miles' source .blend (Sketchfab, Free Standard).
#   blender -b "<source>/Highway Interchange.blend" --python tools/maps/bl_build_i95.py -- <out_dir>
# Writes <out_dir>/i95.glb (visual), <out_dir>/i95_collision.glb (ground + walls) and i95_info.json.
import bpy, bmesh, sys, os, json, math
from mathutils import Vector, Matrix
sys.path.insert(0, os.path.dirname(__file__))
from i95_common import relink_images, realize_all

OUT = sys.argv[sys.argv.index("--") + 1]
os.makedirs(OUT, exist_ok=True)

# Source units -> metres. The Bridge Apartments tower (gds.039) is 358 units tall; the real
# towers are ~97 m, and lane dashes / crosswalks / bike lanes give 3-5 units per metre.
SCALE = 0.27
# Spawn on the avenue west of the interchange, heading north (+Y in Blender = -Z in glTF).
SPAWN_SRC = (95.0, 3460.0)

NO_COLLIDE = {"Trees_Sheet", "Water"}
SEE_THROUGH_SOLID = {"fence transparent ", "beams transparent", "Bridge_Fence_Trim_Transparent",
                     "Bridge_Fence_Trim", "Green_Highway_Railing"}
BIG_TEX = {"NYC road 11.png", "hw.png", "Ddetailed road.png", "Cracked_Asphalt_Diffuse.png.001",
           "Asphalt_Intersection_Diffuse.png.001", "official markings.png.001", "Baked_Bridge_Diffuse.png.001"}
BUILDING_HINT = "DIFFUSE.png"

missing = relink_images()
print("missing textures (dropped):", missing)
for mat in bpy.data.materials:
    if not mat.use_nodes:
        continue
    for n in list(mat.node_tree.nodes):
        if n.type == 'TEX_IMAGE' and (n.image is None or n.image.size[0] == 0):
            mat.node_tree.nodes.remove(n)

# Texture budget (GTX 750 Ti): roads and building atlases 2K, everything else 1K.
for im in bpy.data.images:
    if im.size[0] == 0:
        continue
    cap = 2048 if (im.name in BIG_TEX or im.name.startswith(BUILDING_HINT)) else 1024
    w, h = im.size
    if max(w, h) > cap:
        s = cap / max(w, h)
        im.scale(max(1, round(w * s)), max(1, round(h * s)))
        print("scaled", im.name, (w, h), "->", tuple(im.size))

realize_all()

# Ground height at the spawn, in source units (top-most upward face under the point).
def top_z_at(x, y):
    best = None
    origin = Vector((x, y, 5000))
    deps = bpy.context.evaluated_depsgraph_get()
    for ob in bpy.context.scene.objects:
        if ob.type != 'MESH' or not ob.data.materials or ob.data.materials[0] is None:
            continue
        if ob.data.materials[0].name in NO_COLLIDE:
            continue
        inv = ob.matrix_world.inverted()
        o = inv @ origin
        d = (inv.to_3x3() @ Vector((0, 0, -1))).normalized()
        ok, loc, nor, idx = ob.ray_cast(o, d)
        if ok:
            z = (ob.matrix_world @ loc).z
            best = z if best is None else max(best, z)
    return best

z0 = top_z_at(*SPAWN_SRC)
print("spawn ground z (src units):", z0)
# Move the spawn point to the origin, then scale to metres.
T = Matrix.Scale(SCALE, 4) @ Matrix.Translation((-SPAWN_SRC[0], -SPAWN_SRC[1], -z0))
for ob in bpy.context.scene.objects:
    if ob.type == 'MESH':
        ob.data.transform(T @ ob.matrix_world)
        ob.matrix_world = Matrix.Identity(4)
    elif ob.type in ('CAMERA', 'LIGHT', 'EMPTY'):
        bpy.data.objects.remove(ob, do_unlink=True)

# ---- real facades on the apartment buildings (the source's baked atlases smear up close) ----
PF = os.path.expanduser("~/Desktop/DailyDriverRacing/assets/downloads/photo-facades-nyc")
PH = os.path.expanduser("~/Desktop/DailyDriverRacing/assets/downloads/polyhaven-1k")
PHOTO = json.load(open(os.path.join(PF, "photo_facades.json")))
RETEX = {"City_Block_1": "photo_nyc_brick_ornate", "City_Block_2": "photo_nyc_red_brick",
         "City_Block_3": "photo_nyc_brick_ornate", "Tower": "photo_nyc_red_brick", "Garage": "photo_nyc_red_brick"}
def img_mat(name, path, rough=0.85):
    m = bpy.data.materials.new(name); m.use_nodes = True
    nt = m.node_tree; b = nt.nodes["Principled BSDF"]; b.inputs["Roughness"].default_value = rough
    t = nt.nodes.new("ShaderNodeTexImage"); t.image = bpy.data.images.load(path)
    nt.links.new(t.outputs["Color"], b.inputs["Base Color"])
    return m
roof_mat = img_mat("nyc_roof", os.path.join(PH, "rough_concrete_diff_1k.jpg"), 0.95)
photo_mats = {}
for ob in [o for o in bpy.context.scene.objects if o.type == 'MESH']:
    mname = ob.data.materials[0].name if ob.data.materials and ob.data.materials[0] else ""
    if mname not in RETEX:
        continue
    pname = RETEX[mname]
    if pname not in photo_mats:
        photo_mats[pname] = img_mat(pname, os.path.join(PF, pname + ".jpg"))
    tw, th = PHOTO[pname]["tile_m"]
    me = ob.data
    me.materials.clear(); me.materials.append(photo_mats[pname]); me.materials.append(roof_mat)
    bm = bmesh.new(); bm.from_mesh(me)
    uvl = bm.loops.layers.uv.active or bm.loops.layers.uv.new("UVMap")
    zmin = min(v.co.z for v in bm.verts)
    for f in bm.faces:
        n = f.normal
        if n.z > 0.6 or n.z < -0.6:
            f.material_index = 1
            for l in f.loops:
                l[uvl].uv = (l.vert.co.x / 6.0, l.vert.co.y / 6.0)
        else:
            f.material_index = 0
            L = math.hypot(n.x, n.y) or 1
            tx, ty = -n.y / L, n.x / L
            for l in f.loops:
                co = l.vert.co
                l[uvl].uv = ((co.x * tx + co.y * ty) / tw, (co.z - zmin) / th)
    bm.to_mesh(me); bm.free()
    print("retextured", ob.name, mname, "->", pname)

# ---- collision meshes ----
ground = bmesh.new()
walls = bmesh.new()
mesh_objs = [o for o in bpy.context.scene.objects if o.type == 'MESH']
for ob in mesh_objs:
    mname = ob.data.materials[0].name if ob.data.materials and ob.data.materials[0] else ""
    if mname in NO_COLLIDE:
        continue
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    for f in bm.faces:
        nz = f.normal.z
        vs = [v.co.copy() for v in f.verts]
        if f.calc_area() < 1e-6:
            continue
        if nz > 0.35 and mname not in SEE_THROUGH_SOLID:
            target = ground
        elif abs(nz) < 0.7:
            target = walls
        else:
            continue
        nv = [target.verts.new(v) for v in vs]
        try:
            target.faces.new(nv)
        except ValueError:
            pass
    bm.free()

def bm_to_obj(bm, name):
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=0.005)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob

g_ob = bm_to_obj(ground, "collider_ground")
w_ob = bm_to_obj(walls, "collider_walls")
print("ground tris", len(g_ob.data.polygons), "wall tris", len(w_ob.data.polygons))

# bounds in metres (Blender coords)
xs, ys, zs = [], [], []
for v in g_ob.data.vertices:
    xs.append(v.co.x); ys.append(v.co.y); zs.append(v.co.z)
info = {
    "scale": SCALE,
    "ground_min_y": min(zs), "ground_max_y": max(zs),
    # glTF/three: x = blender x, y = blender z, z = -blender y
    "bounds_xz": [min(xs), -max(ys), max(xs), -min(ys)],
}
print("INFO", json.dumps(info))
json.dump(info, open(os.path.join(OUT, "i95_info.json"), "w"), indent=1)

def export(objs, path, materials):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', use_selection=True, export_apply=True,
        export_yup=True, export_materials='EXPORT' if materials else 'NONE',
        export_image_format='AUTO', export_texcoords=materials, export_normals=True,
        export_attributes=False, export_cameras=False, export_lights=False,
        export_animations=False)

visual = [o for o in mesh_objs]
for o in visual:
    o.name = "map_" + (o.data.materials[0].name.strip().replace(" ", "_") if o.data.materials and o.data.materials[0] else o.name)
export(visual, os.path.join(OUT, "i95.glb"), True)
export([g_ob, w_ob], os.path.join(OUT, "i95_collision.glb"), False)
print("DONE")
