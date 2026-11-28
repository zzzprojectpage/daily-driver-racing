# blender -b --factory-startup -P bl_inspect.py -- <out_dir> <file.glb>
import bpy, sys
from mathutils import Vector
out_dir, path = sys.argv[sys.argv.index("--")+1:][:2]
bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.import_scene.gltf(filepath=path)
meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
tot = 0; rows = []; lo = Vector((1e9,)*3); hi = Vector((-1e9,)*3)
for o in meshes:
    m = o.data; m.calc_loop_triangles(); t = len(m.loop_triangles); tot += t
    ws = [o.matrix_world @ Vector(c) for c in o.bound_box]
    a = Vector([min(v[i] for v in ws) for i in range(3)]); b = Vector([max(v[i] for v in ws) for i in range(3)])
    lo = Vector(map(min, lo, a)); hi = Vector(map(max, hi, b))
    rows.append((o.name, t, [round(x,3) for x in (a+b)/2], [round(x,3) for x in b-a], sorted({s.material.name for s in o.material_slots if s.material})))
print(f"#### {len(meshes)} meshes, {tot} tris, min {[round(x,3) for x in lo]} max {[round(x,3) for x in hi]} size {[round(x,3) for x in hi-lo]}")
print("images:", [(i.name, tuple(i.size)) for i in bpy.data.images])
for r in sorted(rows, key=lambda r: -r[1])[:90]:
    print(f"  {r[0][:40]:40} tris={r[1]:7} c={r[2]} s={r[3]} mats={r[4][:3]}")
sc = bpy.context.scene; sc.render.engine = "BLENDER_WORKBENCH"; sc.display.shading.light = "STUDIO"; sc.display.shading.color_type = "TEXTURE"
sc.render.resolution_x, sc.render.resolution_y = 640, 400
c = (lo+hi)/2; size = (hi-lo).length
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); sc.collection.objects.link(cam); sc.camera = cam
for i, d in enumerate([Vector((1,-1,0.45)), Vector((-1,1,0.45))]):
    cam.location = c + d.normalized()*size*0.95; cam.rotation_euler = (c - cam.location).to_track_quat("-Z","Y").to_euler()
    sc.render.filepath = f"{out_dir}/view_{i}.png"; bpy.ops.render.render(write_still=True)
