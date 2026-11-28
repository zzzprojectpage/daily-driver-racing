import bpy, sys, os
sys.path.insert(0, os.path.dirname(__file__))
from i95_common import relink_images
argv = sys.argv[sys.argv.index("--") + 1:]
out, cx, cy, size, res = argv[0], float(argv[1]), float(argv[2]), float(argv[3]), int(argv[4])
print("MISSING", relink_images())
sc = bpy.context.scene
sc.render.engine = 'BLENDER_WORKBENCH'
sc.display.shading.light = 'FLAT'
sc.display.shading.color_type = 'TEXTURE'
sc.view_settings.view_transform = 'Standard'
sc.render.resolution_x = sc.render.resolution_y = res
cam = bpy.data.objects.new("topcam", bpy.data.cameras.new("topcam"))
sc.collection.objects.link(cam)
cam.data.type = 'ORTHO'; cam.data.ortho_scale = size; cam.data.clip_end = 5000
cam.location = (cx, cy, 1500); cam.rotation_euler = (0, 0, 0)
sc.camera = cam
sc.render.filepath = out
bpy.ops.render.render(write_still=True)
