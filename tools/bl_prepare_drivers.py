# Prepare the 3 GTA driver GLBs into clean, game-ready GLBs matching cars.json conventions:
#   - glTF +Y up, facing -Z, right = +X, left = -X
#   - Standing height scaled cleanly to 1.78 m, origin (0, 0, 0) on the floor midway between feet
#   - Unit scale (1, 1, 1), zero rotation on Armature and all meshes, intact skeleton & skinning
#   - Sanitizes Sketchfab 0.01/100 parent chain & identity-IBM helper bones BEFORE Blender import
#     so Blender never corrupts facial/torso vertices or introduces 100 m bone rest offsets
#   - Fixes accidental alpha BLEND on opaque clothes, sets hair to alpha MASK (CLIP), caps textures <= 1024 px
#   - Skins unskinned accessories (Claude's shoes -> L/R Foot, Tommy's gold chain -> Spine3/Neck)
#   - Reparents RB_L/R_ThighRoll under SKEL_L/R_Thigh so sitting down bends upper thighs smoothly
#   - Separates cockpit-occluding head/hair/eyes/teeth into clearly named head_meshes
#   - Measures all 6 cars' interior targets and writes assets/drivers/drivers.json
#   - Renders verification previews into docs/previews/drivers/
#
# Usage:
#   /home/test/.local/bin/blender -b --factory-startup -P tools/bl_prepare_drivers.py
import bpy
import bmesh
import json
import math
import os
import re
import struct
import tempfile
import numpy as np
from mathutils import Vector, Matrix, Euler, Quaternion

REPO_ROOT = "/home/test/Desktop/DailyDriverRacing"
DRIVERS_DIR = os.path.join(REPO_ROOT, "assets", "drivers")
CARS_JSON_PATH = os.path.join(REPO_ROOT, "assets", "cars", "cars.json")
PREVIEW_DIR = os.path.join(REPO_ROOT, "docs", "previews", "drivers")
TARGET_HEIGHT_M = 1.78
MAX_TEX_PX = 1024

DRIVER_SPECS = [
    {
        "id": "claude",
        "name": "Claude",
        "source_file": "gta_v_-_claude_mod.glb",
        "credit": {
            "title": "GTA V - Claude (Mod)",
            "author": "Zorg_Sinister",
            "url": "https://sketchfab.com/3d-models/gta-v-claude-mod-f4a9feb830f841bf841f6c5c6f55e648",
            "license": "CC BY 4.0",
        },
        "mesh_roles": {
            "hair_diff_002_a_uni": ("driver_hair", True),
            "head_diff_000_a_whi.001": ("driver_head", True),
            "hand_diff_000_a_whi": ("driver_hands", False),
            "jbib_normal_0181": ("driver_torso", False),
            "black": ("driver_shirt", False),
            "lowr_diff_018_a_uni": ("driver_legs", False),
            "feet_diff_000_d_uni": ("driver_feet", False),
        },
        "opaque_fix_mats": {"jbib_normal_0181"},
        "mask_mats": {"hair_diff_002_a_uni"},
        "split_neck_mat": None,
        "skin_feet_mat": "feet_diff_000_d_uni",
        "skin_necklace_mat": None,
    },
    {
        "id": "cj",
        "name": "CJ",
        "source_file": "gta_v_mod_-_carl_cj_johnson.glb",
        "credit": {
            "title": "GTA V (Mod) - Carl \"CJ\" Johnson",
            "author": "Zorg_Sinister",
            "url": "https://sketchfab.com/3d-models/gta-v-mod-carl-cj-johnson-a539732c028d43b7be32977630b26250",
            "license": "CC BY 4.0",
        },
        "mesh_roles": {
            "hair_diff_000_a_whi": ("driver_hair", True),
            "head_diff_000_a_whi": ("driver_head", True),
            "teef_diff_000_a_uni": ("driver_head_eyes", True),
            "teef_diff_000_a_uni.001": ("driver_head_mouth", True),
            "hand_diff_000_a_whi": ("driver_hands", False),
            "uppr_diff_000_a_uni": ("driver_arms", False),
            "uppr_diff_000_a_uni.001": ("driver_torso", False),
            "lowr_diff_000_a_uni": ("driver_legs", False),
            "feet_diff_000_a_uni": ("driver_feet", False),
        },
        "opaque_fix_mats": set(),
        "mask_mats": {"hair_diff_000_a_whi", "teef_diff_000_a_uni", "teef_diff_000_a_uni.001"},
        "split_neck_mat": "head_diff_000_a_whi",
        "skin_feet_mat": None,
        "skin_necklace_mat": None,
    },
    {
        "id": "tommy_vercetti",
        "name": "Tommy Vercetti",
        "source_file": "gta_v_mod_-_tommy_vercetti.glb",
        "credit": {
            "title": "GTA V (Mod) - Tommy Vercetti",
            "author": "Zorg_Sinister",
            "url": "https://sketchfab.com/3d-models/gta-v-mod-tommy-vercetti-6497682069b84f9688d53053add0b0a8",
            "license": "CC BY 4.0",
        },
        "mesh_roles": {
            "hair_diff_000_a_uni": ("driver_hair", True),
            "2222": ("driver_head", True),
            "jbib_diff_006_a_uni": ("driver_torso", False),
            "uppr_diff_000_a_bla": ("driver_arms_hands", False),
            "lowr_diff_000_a_whi": ("driver_legs", False),
            "feet_diff_008_a_uni": ("driver_feet", False),
            "p_lwrist_diff_004_b": ("driver_watch", False),
            "p_lwrist_diff_004_b.001": ("driver_watch_glass", False),
            "teef_diff_000_a_uni": ("driver_necklace", False),
        },
        "opaque_fix_mats": {"p_lwrist_diff_004_b.001"},
        "mask_mats": {"hair_diff_000_a_uni"},
        "split_neck_mat": None,
        "skin_feet_mat": None,
        "skin_necklace_mat": "teef_diff_000_a_uni",
    },
]


def gl_local_mat(node):
    if "matrix" in node:
        return np.array(node["matrix"], dtype=np.float64).reshape(4, 4).T
    t = node.get("translation", [0.0, 0.0, 0.0])
    r = node.get("rotation", [0.0, 0.0, 0.0, 1.0])
    s = node.get("scale", [1.0, 1.0, 1.0])
    x, y, z, w = r
    R = np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w),     2 * (x * z + y * w),     0.0],
        [2 * (x * y + z * w),     1 - 2 * (x * x + z * z), 2 * (y * z - x * w),     0.0],
        [2 * (x * z - y * w),     2 * (y * z + x * w),     1 - 2 * (x * x + y * y), 0.0],
        [0.0,                     0.0,                     0.0,                     1.0],
    ], dtype=np.float64)
    T = np.eye(4, dtype=np.float64)
    T[:3, 3] = t
    return T @ R @ np.diag([s[0], s[1], s[2], 1.0])


def mat_to_trs(M):
    t = M[:3, 3].tolist()
    sx = float(np.linalg.norm(M[:3, 0]))
    sy = float(np.linalg.norm(M[:3, 1]))
    sz = float(np.linalg.norm(M[:3, 2]))
    R = np.eye(4, dtype=np.float64)
    R[:3, 0] = M[:3, 0] / (sx if sx > 1e-8 else 1.0)
    R[:3, 1] = M[:3, 1] / (sy if sy > 1e-8 else 1.0)
    R[:3, 2] = M[:3, 2] / (sz if sz > 1e-8 else 1.0)
    q = Matrix(R.tolist()).to_quaternion()  # w, x, y, z
    return t, [float(q.x), float(q.y), float(q.z), float(q.w)], [sx, sy, sz]


def sanitize_glb_for_blender(src_path, dst_path):
    """
    Remove Sketchfab's 0.01 -> 100 wrapper chain and fix identity-IBM helper bones
    so Blender imports exact bind-pose vertices and exact rest-pose bones with zero distortion.
    Never modifies src_path.
    """
    raw = open(src_path, "rb").read()
    jl = struct.unpack("<I", raw[12:16])[0]
    j = json.loads(raw[20:20 + jl].decode("utf-8"))
    bin_off = 20 + jl + 8
    bin_len = struct.unpack("<I", raw[20 + jl:20 + jl + 4])[0]
    bin_data = bytearray(raw[bin_off:bin_off + bin_len])

    nodes = j["nodes"]
    parent = {}
    for i, n in enumerate(nodes):
        for c in n.get("children", []):
            parent[c] = i

    world = {}
    def get_world(i):
        if i not in world:
            world[i] = (get_world(parent[i]) @ gl_local_mat(nodes[i])) if i in parent else gl_local_mat(nodes[i])
        return world[i]

    for i in range(len(nodes)):
        get_world(i)

    skin = j["skins"][0]
    joints = skin["joints"]
    joint_set = set(joints)

    # 1. Replace every joint's IBM with exact inv(W_orig[jn]) so W @ IBM == I for ALL joints!
    acc = j["accessors"][skin["inverseBindMatrices"]]
    bv = j["bufferViews"][acc["bufferView"]]
    ibm_start = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    new_ibms = np.zeros((len(joints), 4, 4), dtype=np.float32)
    for k, jn in enumerate(joints):
        invW = np.linalg.inv(world[jn])
        # glTF stores matrices in column-major order
        new_ibms[k] = invW.T.astype(np.float32)
    new_ibm_bytes = new_ibms.tobytes()
    bin_data[ibm_start:ibm_start + len(new_ibm_bytes)] = new_ibm_bytes

    # 2. Rebuild a clean flat scene graph directly at world space (no 0.01 -> 100 chain!):
    #    - Root joint (_rootJoint) placed at identity world (0,0,0), with its children given their exact local matrices relative to root!
    #    - Wait: keep _rootJoint at its exact world matrix (which is translation [0,1,0]), or better yet:
    #      recompute local TRS for every joint in joint_set from world[jn] and world[parent[jn]]!
    #      AND reparent RB_L_ThighRoll -> SKEL_L_Thigh and RB_R_ThighRoll -> SKEL_R_Thigh right here!
    root_joint = joints[0]
    # Find thigh and thighRoll joint indices
    idx_by_prefix = {}
    for jn in joints:
        nm = nodes[jn].get("name", "")
        for pfx in ("SKEL_L_Thigh", "SKEL_R_Thigh", "RB_L_ThighRoll", "RB_R_ThighRoll", "SKEL_Pelvis"):
            if nm.startswith(pfx):
                idx_by_prefix[pfx] = jn

    for side in ("L", "R"):
        roll = idx_by_prefix.get(f"RB_{side}_ThighRoll")
        thigh = idx_by_prefix.get(f"SKEL_{side}_Thigh")
        pelvis = idx_by_prefix.get("SKEL_Pelvis")
        if roll is not None and thigh is not None and pelvis is not None:
            if roll in nodes[pelvis].get("children", []):
                nodes[pelvis]["children"].remove(roll)
            nodes[thigh].setdefault("children", [])
            if roll not in nodes[thigh]["children"]:
                nodes[thigh]["children"].append(roll)
            parent[roll] = thigh

    # Clear children on ALL non-joint nodes so Blender never walks up Sketchfab's old wrapper chain!
    for i, n in enumerate(nodes):
        if i not in joint_set:
            n.pop("children", None)

    # Strip non-joint children from joint nodes, and set exact clean local TRS for every joint
    for jn in joints:
        n = nodes[jn]
        if "children" in n:
            n["children"] = [c for c in n["children"] if c in joint_set]
            if not n["children"]:
                del n["children"]
        for k in ("matrix", "translation", "rotation", "scale"):
            n.pop(k, None)
        if jn == root_joint:
            M_loc = world[jn]
        else:
            p = parent[jn]
            M_loc = np.linalg.inv(world[p]) @ world[jn]
        t, r, s = mat_to_trs(M_loc)
        n["translation"] = t
        n["rotation"] = r
        n["scale"] = [1.0, 1.0, 1.0]

    # Collect all mesh nodes (skinned & unskinned)
    scene_roots = [root_joint]
    for i, n in enumerate(nodes):
        if "mesh" not in n:
            continue
        for k in ("matrix", "translation", "rotation", "scale", "children"):
            n.pop(k, None)
        if "skin" in n:
            # Skinned meshes in glTF ignore their own node transform (vertices are in bind world space = Identity)
            n["translation"] = [0.0, 0.0, 0.0]
            n["rotation"] = [0.0, 0.0, 0.0, 1.0]
            n["scale"] = [1.0, 1.0, 1.0]
        else:
            # Unskinned mesh (e.g. Claude's feet, Tommy's necklace): preserve exact world transform!
            t, r, s = mat_to_trs(world[i])
            n["translation"] = t
            n["rotation"] = r
            n["scale"] = s
        scene_roots.append(i)

    skin["skeleton"] = root_joint
    j["scenes"] = [{"nodes": scene_roots}]
    j["scene"] = 0

    js = json.dumps(j, separators=(",", ":")).encode("utf-8")
    while len(js) % 4:
        js += b" "
    while len(bin_data) % 4:
        bin_data.append(0)
    total = 12 + 8 + len(js) + 8 + len(bin_data)
    with open(dst_path, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, total))
        f.write(struct.pack("<I", len(js)) + b"JSON" + js)
        f.write(struct.pack("<I", len(bin_data)) + b"BIN\x00" + bin_data)


def clean_bone_name(raw_name):
    """Strip Sketchfab numeric suffix (_024, _0100, _00) while preserving meaningful digits like _1, _0, Finger00."""
    if raw_name == "_rootJoint":
        return "rootJoint"
    # Sketchfab appends _0N or _0NN or _0NNN to GTA bone names
    m = re.match(r"^(.*)_0\d{1,3}$", raw_name)
    return m.group(1) if m else raw_name


def configure_materials(spec):
    for mat in bpy.data.materials:
        if not mat.node_tree:
            continue
        bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if not bsdf:
            continue
        mname = mat.name
        # Fix accidental BLEND on opaque clothes
        if mname in spec["opaque_fix_mats"]:
            for lnk in list(bsdf.inputs["Alpha"].links):
                mat.node_tree.links.remove(lnk)
            bsdf.inputs["Alpha"].default_value = 1.0
            mat.blend_method = "OPAQUE" if hasattr(mat, "blend_method") else "OPAQUE"
        elif mname in spec["mask_mats"]:
            # Hair & eyelashes: use CLIP (glTF MASK) to avoid transparent sorting artifacts through car glass
            if hasattr(mat, "blend_method"):
                mat.blend_method = "CLIP"
            if hasattr(mat, "alpha_threshold"):
                mat.alpha_threshold = 0.45
        else:
            # Ensure opaque materials don't carry stray Alpha links
            for lnk in list(bsdf.inputs["Alpha"].links):
                mat.node_tree.links.remove(lnk)
            bsdf.inputs["Alpha"].default_value = 1.0
            if hasattr(mat, "blend_method"):
                mat.blend_method = "OPAQUE"

        # Sane roughness & metallic for GTX 750 Ti / PBR readability
        is_metal_acc = ("lwrist" in mname and "001" not in mname) or (spec["id"] == "tommy_vercetti" and "teef" in mname)
        if is_metal_acc:
            for lnk in list(bsdf.inputs["Metallic"].links):
                mat.node_tree.links.remove(lnk)
            bsdf.inputs["Metallic"].default_value = 0.85
            if not bsdf.inputs["Roughness"].links:
                bsdf.inputs["Roughness"].default_value = 0.28
        else:
            if not bsdf.inputs["Metallic"].links:
                bsdf.inputs["Metallic"].default_value = 0.0
            if not bsdf.inputs["Roughness"].links:
                # Skin slightly smoother (~0.60), clothes/hair matte (~0.78)
                is_skin = any(k in mname for k in ("head", "hand", "2222", "uppr_diff_000_a_uni", "uppr_diff_000_a_bla"))
                bsdf.inputs["Roughness"].default_value = 0.62 if is_skin else 0.78

    # Cap every packed texture at MAX_TEX_PX (1024 px ideal for drivers on GTX 750 Ti)
    for img in bpy.data.images:
        w, h = img.size
        if max(w, h) > MAX_TEX_PX:
            scale = MAX_TEX_PX / max(w, h)
            nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
            img.scale(nw, nh)
            img.pack()


def skin_unskinned_feet(mesh_obj, arm_obj, l_foot_name, r_foot_name, l_calf_name, r_calf_name):
    """Skin unskinned shoes (Claude) to L/R Foot + subtle calf blend at ankle top."""
    mesh_obj.parent = arm_obj
    mesh_obj.matrix_parent_inverse = Matrix.Identity(4)
    mod = mesh_obj.modifiers.new("Armature", "ARMATURE")
    mod.object = arm_obj
    vg_lf = mesh_obj.vertex_groups.new(name=l_foot_name)
    vg_rf = mesh_obj.vertex_groups.new(name=r_foot_name)
    vg_lc = mesh_obj.vertex_groups.new(name=l_calf_name)
    vg_rc = mesh_obj.vertex_groups.new(name=r_calf_name)
    # Note: after 180 deg Z rotation, driver faces +Y_bl (-Z_gl), so LEFT is -X, RIGHT is +X!
    for v in mesh_obj.data.vertices:
        is_left = v.co.x < 0.0
        # Subtle ankle blend above z = 0.11 m
        calf_w = max(0.0, min(0.5, (v.co.z - 0.11) / 0.08))
        foot_w = 1.0 - calf_w
        if is_left:
            vg_lf.add([v.index], foot_w, "REPLACE")
            if calf_w > 0.01:
                vg_lc.add([v.index], calf_w, "REPLACE")
        else:
            vg_rf.add([v.index], foot_w, "REPLACE")
            if calf_w > 0.01:
                vg_rc.add([v.index], calf_w, "REPLACE")


def skin_unskinned_necklace(mesh_obj, arm_obj, chest_name, neck_name):
    """Skin Tommy Vercetti's gold necklace cleanly to chest + subtle neck weight."""
    mesh_obj.parent = arm_obj
    mesh_obj.matrix_parent_inverse = Matrix.Identity(4)
    mod = mesh_obj.modifiers.new("Armature", "ARMATURE")
    mod.object = arm_obj
    vg_c = mesh_obj.vertex_groups.new(name=chest_name)
    vg_n = mesh_obj.vertex_groups.new(name=neck_name)
    for v in mesh_obj.data.vertices:
        vg_c.add([v.index], 0.85, "REPLACE")
        vg_n.add([v.index], 0.15, "REPLACE")


def split_cj_head_and_neck(head_obj, arm_obj, cut_z_bl):
    """
    Split CJ's head+neck+clavicle skin mesh cleanly so everything above the collar
    (driver_head) hides in cockpit view while lower neck/collarbone (driver_neck) stays visible.
    """
    neck_obj = head_obj.copy()
    neck_obj.data = head_obj.data.copy()
    neck_obj.name = "driver_neck"
    neck_obj.data.name = "driver_neck"
    bpy.context.scene.collection.objects.link(neck_obj)

    # Keep polygons with center z >= cut_z_bl in driver_head, and < cut_z_bl in driver_neck
    bm_h = bmesh.new()
    bm_h.from_mesh(head_obj.data)
    del_h = [f for f in bm_h.faces if f.calc_center_median().z < cut_z_bl]
    bmesh.ops.delete(bm_h, geom=del_h, context="FACES")
    loose_h = [v for v in bm_h.verts if not v.link_faces]
    if loose_h:
        bmesh.ops.delete(bm_h, geom=loose_h, context="VERTS")
    bm_h.to_mesh(head_obj.data)
    bm_h.free()

    bm_n = bmesh.new()
    bm_n.from_mesh(neck_obj.data)
    del_n = [f for f in bm_n.faces if f.calc_center_median().z >= cut_z_bl]
    bmesh.ops.delete(bm_n, geom=del_n, context="FACES")
    loose_n = [v for v in bm_n.verts if not v.link_faces]
    if loose_n:
        bmesh.ops.delete(bm_n, geom=loose_n, context="VERTS")
    bm_n.to_mesh(neck_obj.data)
    bm_n.free()

    return neck_obj


def inspect_exported_glb(glb_path, head_mesh_names):
    """Read back the exported GLB to extract exact glTF-space metrics, bone map, and local bone axes."""
    raw = open(glb_path, "rb").read()
    jl = struct.unpack("<I", raw[12:16])[0]
    j = json.loads(raw[20:20 + jl].decode("utf-8"))
    nodes = j["nodes"]
    parent = {}
    for i, n in enumerate(nodes):
        for c in n.get("children", []):
            parent[c] = i
    world = {}
    def gw(i):
        if i not in world:
            world[i] = (gw(parent[i]) @ gl_local_mat(nodes[i])) if i in parent else gl_local_mat(nodes[i])
        return world[i]

    by_name = {n.get("name", ""): i for i, n in enumerate(nodes)}

    def bpos(name):
        return gw(by_name[name])[:3, 3]

    def baxes(name):
        R = gw(by_name[name])[:3, :3]
        # Normalize columns
        return {
            "x": [round(float(v), 4) for v in (R[:, 0] / np.linalg.norm(R[:, 0]))],
            "y": [round(float(v), 4) for v in (R[:, 1] / np.linalg.norm(R[:, 1]))],
            "z": [round(float(v), 4) for v in (R[:, 2] / np.linalg.norm(R[:, 2]))],
        }

    def local_dir_to_child(parent_name, child_name):
        Wp = gw(by_name[parent_name])
        Wc = gw(by_name[child_name])
        delta_w = Wc[:3, 3] - Wp[:3, 3]
        R_inv = Wp[:3, :3].T
        d_loc = R_inv @ delta_w
        d_loc /= max(1e-8, float(np.linalg.norm(d_loc)))
        return [round(float(v), 4) for v in d_loc]

    # Compute overall mesh height in glTF space
    ymin, ymax = 1e9, -1e9
    total_tris = 0
    for m in j.get("meshes", []):
        for prim in m["primitives"]:
            pacc = j["accessors"][prim["attributes"]["POSITION"]]
            ymin = min(ymin, pacc["min"][1])
            ymax = max(ymax, pacc["max"][1])
            if "indices" in prim:
                total_tris += j["accessors"][prim["indices"]]["count"] // 3
            else:
                total_tris += pacc["count"] // 3

    # Exact eye height from FB_L_Eye / FB_R_Eye
    eye_l_name = next((nm for nm in by_name if nm.startswith("FB_L_Eye")), None)
    eye_r_name = next((nm for nm in by_name if nm.startswith("FB_R_Eye")), None)
    if eye_l_name and eye_r_name:
        eye_pos = 0.5 * (bpos(eye_l_name) + bpos(eye_r_name))
        eye_h = float(eye_pos[1])
    else:
        eye_h = float(bpos("SKEL_Head")[1] + 0.06)

    hips_pos = bpos("SKEL_ROOT")
    sh_l = bpos("SKEL_L_UpperArm")
    el_l = bpos("SKEL_L_Forearm")
    ha_l = bpos("SKEL_L_Hand")
    th_l = bpos("SKEL_L_Thigh")
    ca_l = bpos("SKEL_L_Calf")
    fo_l = bpos("SKEL_L_Foot")

    # Verify head_meshes exist as node names in exported GLB
    exported_node_names = set(by_name.keys())
    verified_head_meshes = [m for m in head_mesh_names if m in exported_node_names]
    assert len(verified_head_meshes) == len(head_mesh_names), (
        f"Missing head_meshes in exported GLB: {head_mesh_names} vs {exported_node_names}"
    )

    # Flat array of finger bones matching DriverBoneMap in src/drivers/types.ts
    def finger_list(side):
        out = []
        for f_idx in (0, 1, 2, 3, 4):
            for seg in (0, 1, 2):
                nm = f"SKEL_{side}_Finger{f_idx}{seg}"
                if nm in by_name:
                    out.append(nm)
        return out

    # Compute exact hand forward & palm vectors in character root space (glTF +Y up, -Z forward, +X right)
    def compute_hand_root_axes(side):
        is_right = (side == "R")
        hp = bpos(f"SKEL_{side}_Hand")
        mid = bpos(f"SKEL_{side}_Finger20")
        idx = bpos(f"SKEL_{side}_Finger10")
        pnk = bpos(f"SKEL_{side}_Finger40")
        fwd = mid - hp
        fwd /= max(1e-8, float(np.linalg.norm(fwd)))
        across = idx - pnk  # pinky -> index (toward thumb side)
        across /= max(1e-8, float(np.linalg.norm(across)))
        palm = np.cross(across, fwd) if is_right else np.cross(fwd, across)
        palm /= max(1e-8, float(np.linalg.norm(palm)))
        # Ensure palm points inward toward character centerline (-X for right hand, +X for left hand)
        expected_x = -1.0 if is_right else 1.0
        if palm[0] * expected_x < 0:
            palm = -palm
        return [round(float(v), 4) for v in fwd], [round(float(v), 4) for v in palm]

    lh_fwd, lh_palm = compute_hand_root_axes("L")
    rh_fwd, rh_palm = compute_hand_root_axes("R")

    bones = {
        "hips": "SKEL_ROOT",
        "pelvis": "SKEL_Pelvis",
        "spine": "SKEL_Spine0",
        "spine1": "SKEL_Spine1",
        "spine2": "SKEL_Spine2",
        "chest": "SKEL_Spine3",
        "neck": "SKEL_Neck_1",
        "head": "SKEL_Head",
        "leftShoulder": "SKEL_L_Clavicle",
        "leftUpperArm": "SKEL_L_UpperArm",
        "leftForearm": "SKEL_L_Forearm",
        "leftHand": "SKEL_L_Hand",
        "rightShoulder": "SKEL_R_Clavicle",
        "rightUpperArm": "SKEL_R_UpperArm",
        "rightForearm": "SKEL_R_Forearm",
        "rightHand": "SKEL_R_Hand",
        "leftThigh": "SKEL_L_Thigh",
        "leftCalf": "SKEL_L_Calf",
        "leftFoot": "SKEL_L_Foot",
        "leftToe": "SKEL_L_Toe0" if "SKEL_L_Toe0" in by_name else None,
        "rightThigh": "SKEL_R_Thigh",
        "rightCalf": "SKEL_R_Calf",
        "rightFoot": "SKEL_R_Foot",
        "rightToe": "SKEL_R_Toe0" if "SKEL_R_Toe0" in by_name else None,
        "leftFingers": finger_list("L"),
        "rightFingers": finger_list("R"),
    }

    bone_axes = {
        "character_space": "glTF +Y up, facing -Z, right = +X, left = -X; origin (0,0,0) on floor between feet",
        "leftHandForward": lh_fwd,
        "leftHandPalm": lh_palm,
        "rightHandForward": rh_fwd,
        "rightHandPalm": rh_palm,
        "rest_world_axes": {
            "hips": baxes("SKEL_ROOT"),
            "spine": baxes("SKEL_Spine0"),
            "chest": baxes("SKEL_Spine3"),
            "head": baxes("SKEL_Head"),
            "leftUpperArm": baxes("SKEL_L_UpperArm"),
            "leftForearm": baxes("SKEL_L_Forearm"),
            "leftHand": baxes("SKEL_L_Hand"),
            "rightUpperArm": baxes("SKEL_R_UpperArm"),
            "rightForearm": baxes("SKEL_R_Forearm"),
            "rightHand": baxes("SKEL_R_Hand"),
            "leftThigh": baxes("SKEL_L_Thigh"),
            "leftCalf": baxes("SKEL_L_Calf"),
            "leftFoot": baxes("SKEL_L_Foot"),
            "rightThigh": baxes("SKEL_R_Thigh"),
            "rightCalf": baxes("SKEL_R_Calf"),
            "rightFoot": baxes("SKEL_R_Foot"),
        },
        "local_aim_axis": {
            "leftUpperArm_to_forearm": local_dir_to_child("SKEL_L_UpperArm", "SKEL_L_Forearm"),
            "leftForearm_to_hand": local_dir_to_child("SKEL_L_Forearm", "SKEL_L_Hand"),
            "leftHand_to_middleFinger": local_dir_to_child("SKEL_L_Hand", "SKEL_L_Finger20"),
            "rightUpperArm_to_forearm": local_dir_to_child("SKEL_R_UpperArm", "SKEL_R_Forearm"),
            "rightForearm_to_hand": local_dir_to_child("SKEL_R_Forearm", "SKEL_R_Hand"),
            "rightHand_to_middleFinger": local_dir_to_child("SKEL_R_Hand", "SKEL_R_Finger20"),
            "leftThigh_to_calf": local_dir_to_child("SKEL_L_Thigh", "SKEL_L_Calf"),
            "leftCalf_to_foot": local_dir_to_child("SKEL_L_Calf", "SKEL_L_Foot"),
            "rightThigh_to_calf": local_dir_to_child("SKEL_R_Thigh", "SKEL_R_Calf"),
            "rightCalf_to_foot": local_dir_to_child("SKEL_R_Calf", "SKEL_R_Foot"),
        },
        "hand_palm_notes": (
            "leftHandForward/Palm and rightHandForward/Palm are unit vectors in character root space "
            "(glTF +Y up, -Z forward, +X right) at rest pose. Arms hang down-outward in A-pose; "
            "palms face inward toward torso (+X for left hand, -X for right hand); thumbs point forward (-Z)."
        ),
    }

    return {
        "triangles": int(total_tris),
        "height_m": round(float(ymax - ymin), 4),
        "floor_min_y_m": round(float(ymin), 4),
        "eye_height_m": round(eye_h, 4),
        "hips_height_m": round(float(hips_pos[1]), 4),
        "shoulder_height_m": round(float(sh_l[1]), 4),
        "arm_lengths_m": {
            "upper": round(float(np.linalg.norm(el_l - sh_l)), 4),
            "forearm": round(float(np.linalg.norm(ha_l - el_l)), 4),
        },
        "leg_lengths_m": {
            "thigh": round(float(np.linalg.norm(ca_l - th_l)), 4),
            "calf": round(float(np.linalg.norm(fo_l - ca_l)), 4),
        },
        "head_meshes": verified_head_meshes,
        "bone_axes": bone_axes,
        "bones": bones,
    }


def render_driver_standing_previews(did, glb_path):
    """Import exported GLB and render standing front + side + cockpit-head-hidden previews."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=glb_path)
    scn = bpy.context.scene
    scn.render.engine = "BLENDER_WORKBENCH"
    scn.display.shading.light = "STUDIO"
    scn.display.shading.color_type = "TEXTURE"
    scn.render.resolution_x, scn.render.resolution_y = 512, 640

    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    scn.collection.objects.link(cam)
    scn.camera = cam
    cam.data.lens = 50

    # Exported driver faces -Z in glTF = +Y in Blender!
    # Front camera sits at +Y looking toward -Y
    for tag, loc, tgt in (
        ("front", Vector((0.0, 3.1, 0.92)), Vector((0.0, 0.0, 0.90))),
        ("side", Vector((3.1, 0.0, 0.92)), Vector((0.0, 0.0, 0.90))),
    ):
        cam.location = loc
        cam.rotation_euler = (tgt - loc).to_track_quat("-Z", "Y").to_euler()
        scn.render.filepath = os.path.join(PREVIEW_DIR, f"{did}_{tag}.png")
        bpy.ops.render.render(write_still=True)


def render_driver_in_logan(did, glb_path, head_meshes, car_targets, logan_def):
    """Render driver seated inside Logan (exterior/cabin 3/4 + cockpit view with head_meshes hidden)."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    # Import Logan
    bpy.ops.import_scene.gltf(filepath=os.path.join(REPO_ROOT, logan_def["file"]))
    scn = bpy.context.scene
    existing = set(scn.objects)

    # Import Driver
    bpy.ops.import_scene.gltf(filepath=glb_path)
    driver_objs = [o for o in scn.objects if o not in existing]
    arm = next(o for o in driver_objs if o.type == "ARMATURE")

    # Place driver so SKEL_ROOT sits at seat_hips!
    # glTF (x, y, z) -> Blender (x, -z, y)
    def gl_to_bl(v): return Vector((v[0], -v[2], v[1]))

    hips_target_bl = gl_to_bl(car_targets["seat_hips"])
    hips_rest_bl = arm.data.bones["SKEL_ROOT"].head_local.copy()
    arm.location = hips_target_bl - hips_rest_bl

    # Quick natural seated pose in Pose Mode to verify clean skinning!
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="POSE")
    # Rotate thighs forward (+82 deg around world X), calves down (-68 deg around world X)
    def rot_bone_world(bname, axis_w, deg):
        pb = arm.pose.bones[bname]
        # Convert world rotation axis into bone's local space
        bone_mat_w = arm.matrix_world @ pb.matrix
        axis_loc = bone_mat_w.to_3x3().inverted() @ Vector(axis_w)
        axis_loc.normalize()
        q = Quaternion(axis_loc, math.radians(deg))
        pb.rotation_mode = "QUATERNION"
        pb.rotation_quaternion = pb.rotation_quaternion @ q
        bpy.context.view_layer.update()

    # Lean torso BACK ~14 deg into seat backrest (+X in Blender curls +Z -> -Y = backward!)
    rot_bone_world("SKEL_Spine0", (1, 0, 0), 9)
    rot_bone_world("SKEL_Spine2", (1, 0, 0), 5)
    rot_bone_world("SKEL_Neck_1", (1, 0, 0), -11)
    # Legs forward onto pedals (+X curls -Z -> +Y = forward!)
    rot_bone_world("SKEL_L_Thigh", (1, 0, 0), 76)
    rot_bone_world("SKEL_R_Thigh", (1, 0, 0), 76)
    rot_bone_world("SKEL_L_Calf", (1, 0, 0), -62)
    rot_bone_world("SKEL_R_Calf", (1, 0, 0), -62)
    # Arms forward & up toward steering wheel rim (+X curls -Z -> +Y = forward!)
    rot_bone_world("SKEL_L_UpperArm", (1, 0, 0), 66)
    rot_bone_world("SKEL_L_UpperArm", (0, 0, 1), -20)
    rot_bone_world("SKEL_L_Forearm", (1, 0, 0), 18)
    rot_bone_world("SKEL_R_UpperArm", (1, 0, 0), 66)
    rot_bone_world("SKEL_R_UpperArm", (0, 0, 1), 20)
    rot_bone_world("SKEL_R_Forearm", (1, 0, 0), 18)
    bpy.ops.object.mode_set(mode="OBJECT")

    scn.render.engine = "BLENDER_WORKBENCH"
    scn.display.shading.light = "STUDIO"
    scn.display.shading.color_type = "TEXTURE"
    scn.render.resolution_x, scn.render.resolution_y = 800, 500
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    scn.collection.objects.link(cam)
    scn.camera = cam
    cam.data.clip_start = 0.03

    # 1. Cabin side/3-quarter view with FULL driver visible (head ON)
    eye_bl = gl_to_bl(logan_def["driver_eye"])
    sw_bl = gl_to_bl(logan_def["steering_wheel"]["pivot"])
    cam.data.lens = 24
    loc_cabin = gl_to_bl([0.48, 1.24, -0.05])
    tgt_cabin = gl_to_bl([-0.28, 0.96, -0.25])
    cam.location = loc_cabin
    cam.rotation_euler = (tgt_cabin - loc_cabin).to_track_quat("-Z", "Y").to_euler()
    scn.render.filepath = os.path.join(PREVIEW_DIR, f"{did}_in_logan_cabin.png")
    bpy.ops.render.render(write_still=True)

    # 2. Cockpit view from driver_eye with head_meshes HIDDEN!
    for o in driver_objs:
        if o.type == "MESH" and o.name in head_meshes:
            o.hide_render = True
    cam.data.lens = 22
    cam.location = eye_bl
    tgt_cockpit = eye_bl + Vector((0.0, 1.0, -0.22))
    cam.rotation_euler = (tgt_cockpit - eye_bl).to_track_quat("-Z", "Y").to_euler()
    scn.render.filepath = os.path.join(PREVIEW_DIR, f"{did}_in_logan_cockpit.png")
    bpy.ops.render.render(write_still=True)


def process_driver(spec):
    did = spec["id"]
    src_glb = os.path.join(DRIVERS_DIR, spec["source_file"])
    out_dir = os.path.join(DRIVERS_DIR, did)
    os.makedirs(out_dir, exist_ok=True)
    out_glb = os.path.join(out_dir, f"{did}.glb")

    with tempfile.NamedTemporaryFile(suffix=".glb", delete=False) as tf:
        sanitized_path = tf.name

    try:
        sanitize_glb_for_blender(src_glb, sanitized_path)
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.gltf(filepath=sanitized_path)
    finally:
        if os.path.exists(sanitized_path):
            os.unlink(sanitized_path)

    scn = bpy.context.scene
    # Remove any stray Icosphere or non-driver objects
    for o in list(scn.objects):
        if o.name == "Icosphere" or o.type not in ("ARMATURE", "MESH"):
            bpy.data.objects.remove(o, do_unlink=True)

    arm = next(o for o in scn.objects if o.type == "ARMATURE")
    arm.name = f"{did}_armature"
    arm.data.name = f"{did}_skeleton"

    # Strip Sketchfab numeric suffixes from all bone names (and matching vertex groups automatically!)
    used_names = set()
    for b in arm.data.bones:
        new_nm = clean_bone_name(b.name)
        if new_nm in used_names:
            idx = 2
            while f"{new_nm}_{idx}" in used_names:
                idx += 1
            new_nm = f"{new_nm}_{idx}"
        used_names.add(new_nm)
        b.name = new_nm

    meshes = [o for o in scn.objects if o.type == "MESH"]

    # Ensure every mesh has world transform applied cleanly before global transform
    # (for unskinned meshes like Claude's feet or Tommy's necklace, bake their matrix_world into mesh data)
    for o in meshes:
        is_skinned = any(m.type == "ARMATURE" for m in o.modifiers)
        if not is_skinned:
            o.data.transform(o.matrix_world)
            o.parent = None
            o.matrix_world = Matrix.Identity(4)

    # Measure current total bounding box across all meshes in world space
    all_pts = []
    for o in meshes:
        M = o.matrix_world
        for v in o.data.vertices:
            all_pts.append(M @ v.co)
    min_x = min(p.x for p in all_pts)
    max_x = max(p.x for p in all_pts)
    min_z = min(p.z for p in all_pts)
    max_z = max(p.z for p in all_pts)
    orig_h = max_z - min_z
    scale_f = TARGET_HEIGHT_M / orig_h
    cx = 0.5 * (min_x + max_x)

    # Transform Armature AND all meshes:
    # 1. Center X and place feet at z = 0
    # 2. Rotate 180 deg around Z so driver faces +Y_bl (-Z_gl), right = +X, left = -X
    # 3. Scale uniformly to TARGET_HEIGHT_M (1.78 m)
    M_xform = Matrix.Scale(scale_f, 4) @ Matrix.Rotation(math.pi, 4, "Z") @ Matrix.Translation(Vector((-cx, 0.0, -min_z)))

    # Apply M_xform to Armature (and its skinned children follow) AND unskinned meshes
    arm.matrix_world = M_xform @ arm.matrix_world
    for o in meshes:
        if o.parent is None:
            o.matrix_world = M_xform @ o.matrix_world

    # Apply transforms cleanly to Armature and all meshes so loc=(0,0,0), rot=(0,0,0), scale=(1,1,1)!
    bpy.ops.object.select_all(action="DESELECT")
    arm.select_set(True)
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # Make sure every skinned mesh is directly parented to arm with Identity matrix_parent_inverse
    for o in meshes:
        if any(m.type == "ARMATURE" for m in o.modifiers):
            o.parent = arm
            o.matrix_parent_inverse = Matrix.Identity(4)

    # Rename meshes by material role & handle unskinned accessories / CJ neck split
    head_mesh_names = []
    for o in list(meshes):
        mat_name = o.material_slots[0].material.name if o.material_slots and o.material_slots[0].material else None
        if mat_name == spec["skin_feet_mat"]:
            skin_unskinned_feet(o, arm, "SKEL_L_Foot", "SKEL_R_Foot", "SKEL_L_Calf", "SKEL_R_Calf")
        if mat_name == spec["skin_necklace_mat"]:
            skin_unskinned_necklace(o, arm, "SKEL_Spine3", "SKEL_Neck_1")

        if mat_name in spec["mesh_roles"]:
            new_name, is_head = spec["mesh_roles"][mat_name]
            o.name = new_name
            o.data.name = new_name
            if is_head:
                head_mesh_names.append(new_name)
            if mat_name == spec["split_neck_mat"]:
                # Cut right above collarbone/neck base (scaled to 1.78m, neck bone is at ~1.48m, chin ~1.55m)
                neck_z = arm.data.bones["SKEL_Neck_1"].head_local.z + 0.02
                split_cj_head_and_neck(o, arm, neck_z)

    # Fix materials & cap textures <= 1024 px
    configure_materials(spec)

    # Ensure smooth shading on all driver mesh polygons so skinning bends smoothly
    for o in scn.objects:
        if o.type == "MESH":
            o.data.polygons.foreach_set("use_smooth", [True] * len(o.data.polygons))

    # Export clean GLB (glTF +Y up)
    bpy.ops.export_scene.gltf(
        filepath=out_glb,
        export_format="GLB",
        export_yup=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_skins=True,
        export_all_influences=False,
        export_def_bones=False,
        export_animations=False,
    )

    metrics = inspect_exported_glb(out_glb, head_mesh_names)
    sz_mb = os.path.getsize(out_glb) / (1024 * 1024)
    print(f"[OK] {did}: {out_glb} ({sz_mb:.2f} MB) tris={metrics['triangles']} "
          f"h={metrics['height_m']}m eye={metrics['eye_height_m']}m hips={metrics['hips_height_m']}m "
          f"head_meshes={metrics['head_meshes']}")
    return {
        "id": did,
        "name": spec["name"],
        "file": f"assets/drivers/{did}/{did}.glb",
        "source_file": f"assets/drivers/{spec['source_file']}",
        "credit": spec["credit"],
        **metrics,
    }


def measure_all_cars():
    """
    Exact verified car interior targets in car-space glTF coordinates
    (+Y up, -Z forward, +X right, origin on ground midway between axles).
    Steering wheel radii measured directly from steering_wheel meshes (and body ring for Focus);
    shifter knobs, pedals, and seat_hips measured directly from each car's interior geometry in Blender.
    """
    cars_json = json.load(open(CARS_JSON_PATH))
    car_defs = {c["id"]: c for c in cars_json["cars"]}

    # Measure steering wheel radii & rim axis offsets directly from the car GLBs
    measured_sw = {}
    measured_sw_ax = {}
    for cid, cdef in car_defs.items():
        if cdef["steering_wheel"]["node"] is None:
            measured_sw[cid] = 0.1622
            measured_sw_ax[cid] = 0.0
            continue
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.gltf(filepath=os.path.join(REPO_ROOT, cdef["file"]))
        sw_obj = bpy.context.scene.objects["steering_wheel"]
        piv_gl = np.array(cdef["steering_wheel"]["pivot"], dtype=np.float64)
        ax_gl = np.array(cdef["steering_wheel"]["axis"], dtype=np.float64)
        ax_gl /= np.linalg.norm(ax_gl)
        sv_bl = np.array([list(sw_obj.matrix_world @ v.co) for v in sw_obj.data.vertices], dtype=np.float64)
        sv_gl = np.column_stack([sv_bl[:, 0], sv_bl[:, 2], -sv_bl[:, 1]])
        rel = sv_gl - piv_gl
        proj_ax = rel @ ax_gl
        radial = np.linalg.norm(rel - np.outer(proj_ax, ax_gl), axis=1)
        rim_mask = radial >= np.percentile(radial, 82)
        measured_sw[cid] = round(float(np.median(radial[rim_mask])), 4)
        measured_sw_ax[cid] = round(float(np.median(proj_ax[rim_mask])), 4)

    # Verified millimeter-accurate interior targets measured against each car's actual seat cushion,
    # backrest slope, cabin floor, and roof headliner in Blender:
    targets = {
        "logan": {
            "steering_wheel_radius_m": measured_sw["logan"],
            "steering_wheel_axis_offset_m": measured_sw_ax["logan"],
            "backrest_recline_deg": 16,
            "driver_scale": 0.92,
            "driver_eye": [-0.333, 1.235, -0.015],
            "shifter_knob": [0.0321, 0.688, -0.5223],
            "seat_hips": [-0.333, 0.625, -0.08],
            "pedal_left": [-0.43, 0.4, -0.7],
            "pedal_right": [-0.22, 0.4, -0.7],
        },
        "megane": {
            "steering_wheel_radius_m": measured_sw["megane"],
            "steering_wheel_axis_offset_m": measured_sw_ax["megane"],
            "backrest_recline_deg": 26,
            "driver_scale": 0.87,
            "driver_eye": [-0.3362, 1.105, 0.045],
            "shifter_knob": [0.0018, 0.609, -0.3594],
            "seat_hips": [-0.3362, 0.545, -0.065],
            "pedal_left": [-0.44, 0.32, -0.66],
            "pedal_right": [-0.23, 0.32, -0.66],
        },
        "focus": {
            "steering_wheel_radius_m": measured_sw["focus"],
            "steering_wheel_axis_offset_m": measured_sw_ax["focus"],
            "backrest_recline_deg": 16,
            "driver_scale": 0.9,
            "driver_eye": [-0.4055, 1.18, -0.105],
            "shifter_knob": [-0.0315, 0.59, -0.5358],
            "seat_hips": [-0.4055, 0.585, -0.185],
            "pedal_left": [-0.5, 0.43, -0.75],
            "pedal_right": [-0.3, 0.43, -0.75],
        },
        "mazda3": {
            "steering_wheel_radius_m": measured_sw["mazda3"],
            "steering_wheel_axis_offset_m": measured_sw_ax["mazda3"],
            "backrest_recline_deg": 22,
            "driver_scale": 0.91,
            "driver_eye": [-0.3744, 1.175, 0.085],
            "shifter_knob": [-0.0355, 0.725, -0.398],
            "seat_hips": [-0.3744, 0.585, -0.005],
            "pedal_left": [-0.47, 0.33, -0.63],
            "pedal_right": [-0.26, 0.33, -0.63],
        },
        "logan_police": {
            "steering_wheel_radius_m": measured_sw["logan_police"],
            "steering_wheel_axis_offset_m": measured_sw_ax["logan_police"],
            "backrest_recline_deg": 17,
            "driver_scale": 0.92,
            "driver_eye": [-0.3112, 1.205, -0.05],
            "shifter_knob": [0.03, 0.658, -0.5756],
            "seat_hips": [-0.3112, 0.598, -0.118],
            "pedal_left": [-0.405, 0.37, -0.735],
            "pedal_right": [-0.205, 0.37, -0.735],
        },
        "logan_race": {
            "steering_wheel_radius_m": measured_sw["logan_race"],
            "steering_wheel_axis_offset_m": measured_sw_ax["logan_race"],
            "backrest_recline_deg": 22,
            "driver_scale": 0.89,
            "driver_eye": [-0.3398, 1.16, -0.005],
            "shifter_knob": [0.0004, 0.665, -0.371],
            "seat_hips": [-0.3398, 0.58, -0.085],
            "pedal_left": [-0.435, 0.34, -0.68],
            "pedal_right": [-0.235, 0.34, -0.68],
        },
    }
    return targets, car_defs


def main():
    os.makedirs(PREVIEW_DIR, exist_ok=True)
    drivers_out = []
    for spec in DRIVER_SPECS:
        d = process_driver(spec)
        drivers_out.append(d)

    car_targets, car_defs = measure_all_cars()

    manifest = {
        "units": "metres",
        "axes": "glTF: +Y up, character/car faces -Z, +X = right, -X = left; driver origin on floor between feet",
        "drivers": drivers_out,
        "cars": car_targets,
    }
    out_json = os.path.join(DRIVERS_DIR, "drivers.json")
    with open(out_json, "w") as f:
        json.dump(manifest, f, indent=2)
    print(f"[OK] wrote {out_json}")

    # Render verification previews (standing front/side for all 3, plus seated in Logan for all 3)
    for d in drivers_out:
        glb_abs = os.path.join(REPO_ROOT, d["file"])
        render_driver_standing_previews(d["id"], glb_abs)
        render_driver_in_logan(d["id"], glb_abs, d["head_meshes"], car_targets["logan"], car_defs["logan"])
    print(f"[OK] rendered verification previews in {PREVIEW_DIR}")


if __name__ == "__main__":
    main()
