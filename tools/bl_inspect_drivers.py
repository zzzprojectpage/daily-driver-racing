# Inspect driver GLB files in detail: scene hierarchy, meshes, triangles, bounding boxes,
# textures, materials, armatures, bones, bone axes, vertex groups, and rest pose.
# Usage: blender -b --factory-startup -P tools/bl_inspect_drivers.py -- <glb_path> ...
import bpy
import sys
import json
import struct
from mathutils import Vector, Matrix

args = sys.argv[sys.argv.index("--") + 1:]

def read_glb_json(path):
    with open(path, "rb") as f:
        data = f.read(20)
        magic, version, length = struct.unpack("<III", data[:12])
        chunk_len, chunk_type = struct.unpack("<II", data[12:20])
        jbytes = f.read(chunk_len)
    return json.loads(jbytes.decode("utf-8"))

for path in args:
    print("=" * 80)
    print("FILE:", path)
    glb_j = read_glb_json(path)
    print("glTF asset:", glb_j.get("asset"))
    print("glTF nodes count:", len(glb_j.get("nodes", [])),
          "skins:", len(glb_j.get("skins", [])),
          "animations:", len(glb_j.get("animations", [])),
          "materials:", len(glb_j.get("materials", [])),
          "images:", len(glb_j.get("images", [])))
    for idx, anim in enumerate(glb_j.get("animations", [])):
        print(f"  anim[{idx}]: name={anim.get('name')} channels={len(anim.get('channels', []))}")
    for idx, mat in enumerate(glb_j.get("materials", [])):
        pbr = mat.get("pbrMetallicRoughness", {})
        print(f"  gltf_mat[{idx}]: {mat.get('name')} alphaMode={mat.get('alphaMode', 'OPAQUE')} "
              f"alphaCutoff={mat.get('alphaCutoff')} doubleSided={mat.get('doubleSided', False)} "
              f"baseColorFactor={pbr.get('baseColorFactor')} metallic={pbr.get('metallicFactor')} "
              f"roughness={pbr.get('roughnessFactor')}")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    scn = bpy.context.scene

    print("\n--- OBJECTS ---")
    for o in scn.objects:
        parent_name = o.parent.name if o.parent else None
        print(f"  obj: {o.name!r} type={o.type} parent={parent_name!r} "
              f"loc={[round(x,4) for x in o.location]} "
              f"rot_euler={[round(x,4) for x in o.rotation_euler]} "
              f"scale={[round(x,4) for x in o.scale]}")

    print("\n--- IMAGES ---")
    for img in bpy.data.images:
        print(f"  img: {img.name!r} size={tuple(img.size)} channels={img.channels} "
              f"packed={img.packed_file is not None} colorspace={img.colorspace_settings.name} "
              f"file_format={img.file_format}")

    print("\n--- BLENDER MATERIALS ---")
    for mat in bpy.data.materials:
        bsdf = None
        if mat.use_nodes and mat.node_tree:
            bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
            tex_nodes = [n.image.name if n.image else None for n in mat.node_tree.nodes if n.type == "TEX_IMAGE"]
        else:
            tex_nodes = []
        info = ""
        if bsdf:
            m_val = bsdf.inputs["Metallic"].default_value
            r_val = bsdf.inputs["Roughness"].default_value
            a_val = bsdf.inputs["Alpha"].default_value
            a_linked = bool(bsdf.inputs["Alpha"].links)
            bc_val = [round(x,3) for x in bsdf.inputs["Base Color"].default_value]
            bc_linked = bool(bsdf.inputs["Base Color"].links)
            info = (f"baseColor={bc_val}(linked={bc_linked}) metal={round(m_val,3)} "
                    f"rough={round(r_val,3)} alpha={round(a_val,3)}(linked={a_linked})")
        print(f"  mat: {mat.name!r} blend_method={getattr(mat, 'blend_method', '?')} "
              f"backface_culling={mat.use_backface_culling} tex={tex_nodes} {info}")

    print("\n--- MESHES ---")
    lo_all = Vector((1e9, 1e9, 1e9))
    hi_all = Vector((-1e9, -1e9, -1e9))
    total_tris = 0
    for o in scn.objects:
        if o.type != "MESH":
            continue
        m = o.data
        m.calc_loop_triangles()
        tris = len(m.loop_triangles)
        total_tris += tris
        deps = bpy.context.evaluated_depsgraph_get()
        eo = o.evaluated_get(deps)
        em = eo.to_mesh()
        ws = [o.matrix_world @ v.co for v in em.vertices]
        eo.to_mesh_clear()
        if ws:
            a = Vector((min(v.x for v in ws), min(v.y for v in ws), min(v.z for v in ws)))
            b = Vector((max(v.x for v in ws), max(v.y for v in ws), max(v.z for v in ws)))
            lo_all = Vector((min(lo_all.x, a.x), min(lo_all.y, a.y), min(lo_all.z, a.z)))
            hi_all = Vector((max(hi_all.x, b.x), max(hi_all.y, b.y), max(hi_all.z, b.z)))
        else:
            a = b = Vector((0, 0, 0))
        mats = [s.material.name if s.material else None for s in o.material_slots]
        mods = [(md.type, md.name) for md in o.modifiers]
        vgs = [vg.name for vg in o.vertex_groups]
        uv_layers = [uv.name for uv in m.uv_layers]
        print(f"  mesh: {o.name!r} verts={len(m.vertices)} tris={tris} uvs={uv_layers} "
              f"mats={mats} mods={mods}")
        print(f"    world_min={[round(x,4) for x in a]} world_max={[round(x,4) for x in b]} "
              f"size={[round(x,4) for x in (b-a)]}")
        print(f"    vertex_groups ({len(vgs)}): {vgs}")
        # Per-material bounding boxes & triangle counts
        if len(m.materials) > 1:
            mat_tris = {}
            mat_verts = {}
            for p in m.polygons:
                mi = p.material_index
                mname = m.materials[mi].name if mi < len(m.materials) and m.materials[mi] else f"slot_{mi}"
                mat_tris[mname] = mat_tris.get(mname, 0) + max(0, len(p.vertices) - 2)
                s = mat_verts.setdefault(mname, set())
                for vi in p.vertices:
                    s.add(vi)
            for mname, tc in mat_tris.items():
                vs = [o.matrix_world @ m.vertices[vi].co for vi in mat_verts[mname]]
                va = Vector((min(v.x for v in vs), min(v.y for v in vs), min(v.z for v in vs)))
                vb = Vector((max(v.x for v in vs), max(v.y for v in vs), max(v.z for v in vs)))
                print(f"      mat_part {mname!r}: tris={tc} min={[round(x,3) for x in va]} max={[round(x,3) for v in [0] for x in vb]}")

    print(f"\n  TOTAL TRIS={total_tris}, WORLD MIN={[round(x,4) for x in lo_all]}, "
          f"WORLD MAX={[round(x,4) for x in hi_all]}, SIZE={[round(x,4) for x in (hi_all-lo_all)]}")

    print("\n--- ARMATURES & BONES ---")
    for o in scn.objects:
        if o.type != "ARMATURE":
            continue
        arm = o.data
        print(f"  armature: {o.name!r} bones={len(arm.bones)} matrix_world=\n{o.matrix_world}")
        def dump_bone(b, depth=0):
            hw = o.matrix_world @ b.head_local
            tw = o.matrix_world @ b.tail_local
            # local axes in world space
            rot_w = (o.matrix_world.to_3x3() @ b.matrix_local.to_3x3()).normalized()
            ax_x = rot_w @ Vector((1, 0, 0))
            ax_y = rot_w @ Vector((0, 1, 0))
            ax_z = rot_w @ Vector((0, 0, 1))
            indent = "  " * (depth + 2)
            print(f"{indent}{b.name!r} len={round(b.length,4)} "
                  f"head_w={[round(x,4) for x in hw]} tail_w={[round(x,4) for x in tw]} "
                  f"X={[round(x,2) for x in ax_x]} Y={[round(x,2) for x in ax_y]} Z={[round(x,2) for x in ax_z]}")
            for ch in b.children:
                dump_bone(ch, depth + 1)
        for b in arm.bones:
            if b.parent is None:
                dump_bone(b, 0)
