import bpy,sys,mathutils
p=sys.argv[sys.argv.index('--')+1]
bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.import_scene.gltf(filepath=p)
ms=[o for o in bpy.data.objects if o.type=='MESH']
tris=sum(sum(len(pl.vertices)-2 for pl in o.data.polygons) for o in ms)
pts=[o.matrix_world@mathutils.Vector(c) for o in ms for c in o.bound_box]
mn=[min(v[i] for v in pts) for i in range(3)]; mx=[max(v[i] for v in pts) for i in range(3)]
print('CHECK meshes',len(ms),'tris',tris,'images',[tuple(i.size) for i in bpy.data.images])
print('CHECK size m (x,y,z blender)',[round(mx[i]-mn[i],3) for i in range(3)])
