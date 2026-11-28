# Render scanned CC0 trees (Poly Haven) from two sides with a transparent background into one
# 2x2 atlas for cross-plane "impostor" trees in the game: row 0 = tree 1 (front, side),
# row 1 = tree 2 (front, side).
#   blender -b --factory-startup --python tools/maps/bl_tree_impostor.py -- <out.png> <out.json> <tree1.gltf> <tree2.gltf>
# out.json: per tree, the size in metres one atlas tile covers and the tree's height/width.
import bpy, bmesh, json, math, os, sys
import numpy as np
from mathutils import Vector
args = sys.argv[sys.argv.index("--") + 1:]
out_png, out_json, trees = args[0], args[1], args[2:4]
sc = bpy.context.scene
for o in list(sc.objects):   # factory startup scene: default cube, light, camera
    bpy.data.objects.remove(o)
engines = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items]
sc.render.engine = 'BLENDER_EEVEE' if 'BLENDER_EEVEE' in engines else 'BLENDER_EEVEE_NEXT'
sc.render.film_transparent = True
sc.render.resolution_x = 1024; sc.render.resolution_y = 1024
sc.view_settings.view_transform = 'Standard'
sc.render.image_settings.file_format = 'PNG'; sc.render.image_settings.color_mode = 'RGBA'
sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", 'SUN')); sc.collection.objects.link(sun); sun.data.energy = 3.5
world = bpy.data.worlds.new("w"); sc.world = world; world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (0.55, 0.62, 0.7, 1); world.node_tree.nodes["Background"].inputs[1].default_value = 0.9
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); sc.collection.objects.link(cam); sc.camera = cam
cam.data.type = 'ORTHO'
atlas = np.zeros((2048, 2048, 4), np.float32)
meta = []
for t, src in enumerate(trees):
    before = set(bpy.context.scene.objects)
    bpy.ops.import_scene.gltf(filepath=src)
    objs = [o for o in bpy.context.scene.objects if o not in before and o.type == 'MESH']
    # drop planter boxes some scans stand in: islands of <= 24 vertices taller than 1 m
    for o in objs:
        bm = bmesh.new(); bm.from_mesh(o.data); bm.verts.ensure_lookup_table()
        seen = set(); kill = []
        for v in bm.verts:
            if v.index in seen:
                continue
            isl = []; stack = [v]; seen.add(v.index)
            while stack:
                a = stack.pop(); isl.append(a)
                for e in a.link_edges:
                    b = e.other_vert(a)
                    if b.index not in seen:
                        seen.add(b.index); stack.append(b)
            if len(isl) <= 24:
                zs = [(o.matrix_world @ a.co).z for a in isl]
                if max(zs) - min(zs) > 1.0:
                    kill += isl
        if kill:
            bmesh.ops.delete(bm, geom=kill, context='VERTS'); bm.to_mesh(o.data)
        bm.free(); o.data.update()
    bpy.context.view_layer.update()
    co = np.concatenate([np.array([(o.matrix_world @ v.co)[:] for v in o.data.vertices]) for o in objs])
    mn, mx = co.min(0), co.max(0)
    H = float(mx[2] - mn[2]); W = float(max(mx[0] - mn[0], mx[1] - mn[1]))
    cx, cy = float(mn[0] + mx[0]) / 2, float(mn[1] + mx[1]) / 2
    S = max(W, H) * 1.02
    cam.data.ortho_scale = S
    print("tree", t, "size", round(W, 2), round(H, 2))
    for k in range(2):
        a = k * math.pi / 2
        d = S * 3
        cam.location = (cx + math.sin(a) * d, cy - math.cos(a) * d, float(mn[2]) + S / 2)
        cam.rotation_euler = (math.pi / 2, 0, a)
        sun.rotation_euler = (math.radians(45), 0, a + math.radians(30))
        path = out_png.replace(".png", f"_{t}{k}.png")
        sc.render.filepath = path
        bpy.ops.render.render(write_still=True)
        im = bpy.data.images.load(path); px = np.array(im.pixels[:], np.float32).reshape(1024, 1024, 4)
        atlas[(1 - t) * 1024:(2 - t) * 1024, k * 1024:(k + 1) * 1024] = px   # Blender rows start at the bottom
        bpy.data.images.remove(im); os.remove(path)
    for o in objs:
        bpy.data.objects.remove(o)
    meta.append({"tile_m": S, "height_m": H, "width_m": W})
img = bpy.data.images.new("atlas", 2048, 2048, alpha=True)
img.pixels = atlas.ravel(); img.filepath_raw = out_png; img.file_format = 'PNG'; img.save()
json.dump({"trees": meta}, open(out_json, "w"), indent=1)
print("DONE")
