# Shared helpers for the NYC I-95 map (99.Miles source .blend).
import bpy, os
SRC = os.path.expanduser("~/Desktop/DailyDriverRacing/assets/downloads/nyc-i95-99miles/extracted")
TEX_DIRS = [os.path.join(SRC, "rar/HIGHWAY_INTERSTATE_SOURCE"), os.path.join(SRC, "ziptex")]
# The building atlases all share the file name DIFFUSE.png; pick by the folder the .blend expects.
BUILDING_TEX = {
    "City_Block1": "ziptex/RECOVERED_CITYBLOCK1_DIFFUSE.png",
    "City_Block2": "ziptex/RECOVERED_CITYBLOCK2_DIFFUSE.png",
    "City_Block3": "ziptex/RECOVERED_CITYBLOCK3_DIFFUSE.png",
    "TALL_BUILD": "ziptex/DIFFUSE.png",
    "GARAGE": "ziptex/DIFFUSE__1.png",
}

def relink_images():
    missing = []
    for im in bpy.data.images:
        if im.source != 'FILE' or im.packed_file:
            continue
        fp = im.filepath.replace("\\", "/")
        base = os.path.basename(fp)
        found = None
        for folder, rel in BUILDING_TEX.items():
            if f"/{folder}/" in fp:
                found = os.path.join(SRC, rel)
        if not found:
            cands = [base, base.replace(".jpg", ".jpeg"), os.path.splitext(base)[0] + ".png", os.path.splitext(base)[0] + ".jpg"]
            for d in TEX_DIRS:
                for c in cands:
                    p = os.path.join(d, c)
                    if os.path.exists(p):
                        found = p; break
                if found: break
        if found:
            im.filepath = found
            im.reload()
        else:
            missing.append(base)
    return missing

def realize_all():
    """Apply geometry-node modifiers so every object is a plain mesh."""
    bpy.ops.object.select_all(action='DESELECT')
    for ob in bpy.context.scene.objects:
        if ob.type == 'MESH':
            ob.select_set(True)
            bpy.context.view_layer.objects.active = ob
    bpy.ops.object.convert(target='MESH')
