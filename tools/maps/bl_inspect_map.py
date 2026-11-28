# Print a map .blend's objects: type, tris, materials, world-space bounds.
import bpy, sys
from mathutils import Vector
deps = bpy.context.evaluated_depsgraph_get()
tot = 0
print("collections:", [c.name for c in bpy.data.collections])
for ob in sorted(bpy.context.scene.objects, key=lambda o: o.name):
    line = f"{ob.type:8} {ob.name[:40]:40}"
    if ob.type == 'MESH':
        me = ob.evaluated_get(deps).to_mesh()
        me.calc_loop_triangles()
        n = len(me.loop_triangles)
        tot += n
        bb = [ob.matrix_world @ Vector(c) for c in ob.bound_box]
        mn = [min(v[i] for v in bb) for i in range(3)]; mx = [max(v[i] for v in bb) for i in range(3)]
        mats = [m.name for m in ob.data.materials if m][:6]
        line += f" tris={n:7} min=({mn[0]:.0f},{mn[1]:.0f},{mn[2]:.0f}) max=({mx[0]:.0f},{mx[1]:.0f},{mx[2]:.0f}) mods={[m.type for m in ob.modifiers]} mats={mats}"
        ob.evaluated_get(deps).to_mesh_clear()
    print(line)
print("TOTAL tris", tot)
print("images:")
for im in bpy.data.images:
    print("  ", im.name, im.size[:], im.filepath, "packed" if im.packed_file else "")
