# Build a drivable city map from OpenStreetMap data (Overpass JSON) in Blender.
#   blender -b --factory-startup --python tools/maps/bl_build_osm.py -- <config.json>
# config keys: osm, osm_extra (optional: building parts, trees, lamps, signals, trams, fountains),
#   bbox [s, w, n, e], out_dir, name, polyhaven (dir of 1K CC0 textures), facades (dir from
#   make_facades.py), grass_diffuse (optional), old_town [lat, lon, radius_m] (optional),
#   spawn_ways [[street name, fraction 0..1], ...]
# Writes <name>.glb (visual), <name>_collision.glb (collider_ground + collider_walls),
#   <name>_props.glb (instanced prop prototypes), <name>_props.json (instances), <name>_info.json.
# The city is flat (y = 0 ground); tunnels and overpasses are left out.
import bpy, bmesh, json, math, os, random, sys

CFG = json.load(open(sys.argv[sys.argv.index("--") + 1]))
OUT = CFG["out_dir"]; NAME = CFG["name"]; PH = CFG["polyhaven"]; FAC = CFG["facades"]
os.makedirs(OUT, exist_ok=True)
random.seed(1234)

# ---------------- OSM ----------------
nodes, ways, rels, node_tags = {}, {}, [], {}
for path in [CFG["osm"]] + ([CFG["osm_extra"]] if CFG.get("osm_extra") else []):
    for e in json.load(open(path))["elements"]:
        if e["type"] == "node":
            nodes[e["id"]] = (e["lat"], e["lon"])
            if e.get("tags"):
                node_tags[e["id"]] = e["tags"]
        elif e["type"] == "way":
            ways[e["id"]] = e
        elif e["type"] == "relation":
            rels.append(e)
S_, W_, N_, E_ = CFG["bbox"]
LAT0 = (S_ + N_) / 2; LON0 = (W_ + E_) / 2   # origin = box centre (relations reach far outside it)
KX = 111320.0 * math.cos(math.radians(LAT0)); KY = 110540.0
def LL(la, lo):
    return ((lo - LON0) * KX, (la - LAT0) * KY)
def P(nid):
    return LL(*nodes[nid])
XMIN, XMAX = (W_ - LON0) * KX, (E_ - LON0) * KX
YMIN, YMAX = (S_ - LAT0) * KY, (N_ - LAT0) * KY
print(f"area {XMAX - XMIN:.0f} x {YMAX - YMIN:.0f} m, {len(ways)} ways, {len(node_tags)} tagged nodes")
def inside_box(p, m=0.0):
    return XMIN + m <= p[0] <= XMAX - m and YMIN + m <= p[1] <= YMAX - m
OLD_TOWN = None
if CFG.get("old_town"):
    la, lo, rad = CFG["old_town"]; OLD_TOWN = (LL(la, lo), rad)

# ---------------- materials ----------------
def tex_mat(name, diff, nor=None, rough=None, rough_val=0.9, color=None, metal=0.0, emit=None, vcol=False):
    m = bpy.data.materials.new(name); m.use_nodes = True
    nt = m.node_tree; bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = rough_val
    bsdf.inputs["Metallic"].default_value = metal
    if color:
        bsdf.inputs["Base Color"].default_value = (*color, 1)
    if diff:
        t = nt.nodes.new("ShaderNodeTexImage"); t.image = bpy.data.images.load(diff)
        if vcol:  # texture x vertex colour (per-building tint) -> glTF COLOR_0
            vc = nt.nodes.new("ShaderNodeVertexColor"); vc.layer_name = "Col"
            mix = nt.nodes.new("ShaderNodeMix"); mix.data_type = 'RGBA'; mix.blend_type = 'MULTIPLY'
            mix.inputs["Factor"].default_value = 1.0
            nt.links.new(t.outputs["Color"], mix.inputs[6]); nt.links.new(vc.outputs["Color"], mix.inputs[7])
            nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
        else:
            nt.links.new(t.outputs["Color"], bsdf.inputs["Base Color"])
    if rough:
        t = nt.nodes.new("ShaderNodeTexImage"); t.image = bpy.data.images.load(rough); t.image.colorspace_settings.name = "Non-Color"
        nt.links.new(t.outputs["Color"], bsdf.inputs["Roughness"])
    if nor:
        t = nt.nodes.new("ShaderNodeTexImage"); t.image = bpy.data.images.load(nor); t.image.colorspace_settings.name = "Non-Color"
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nt.links.new(t.outputs["Color"], nm.inputs["Color"]); nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    if emit:
        bsdf.inputs["Emission Color"].default_value = (*emit, 1); bsdf.inputs["Emission Strength"].default_value = 2.0
    return m
def ph(n, k): return os.path.join(PH, f"{n}_{k}_1k.jpg")
def fac(n): return os.path.join(FAC, n + ".jpg")
MATS = {
    "asphalt": tex_mat("road_asphalt", ph("asphalt_02", "diff"), ph("asphalt_02", "nor_gl"), ph("asphalt_02", "rough")),
    "pavement": tex_mat("ground_pavement", ph("concrete_pavers", "diff"), ph("concrete_pavers", "nor_gl"), ph("concrete_pavers", "rough")),
    "plaza": tex_mat("ground_plaza", ph("patterned_paving", "diff"), ph("patterned_paving", "nor_gl"), ph("patterned_paving", "rough")),
    "grass": tex_mat("ground_grass", CFG.get("grass_diffuse") or ph("grass_ground", "diff"), ph("grass_ground", "nor_gl"), ph("grass_ground", "rough")),
    "concrete": tex_mat("wall_concrete", ph("concrete_wall_008", "diff"), ph("concrete_wall_008", "nor_gl"), ph("concrete_wall_008", "rough")),
    "stone": tex_mat("wall_stone_embankment", ph("castle_brick_02_white", "diff"), ph("castle_brick_02_white", "nor_gl"), ph("castle_brick_02_white", "rough")),
    "roof": tex_mat("building_roof_flat", ph("rough_concrete", "diff"), None, None, 0.95, vcol=True),
    "roof_tiles": tex_mat("building_roof_tiles", ph("clay_roof_tiles_02", "diff"), ph("clay_roof_tiles_02", "nor_gl"), None, 0.8, vcol=True),
    "paint": tex_mat("road_marking_paint", None, None, None, 0.6, (0.85, 0.85, 0.82)),
    "curb": tex_mat("road_curb", ph("concrete_wall_008", "diff"), None, None, 0.85),
    "rail": tex_mat("tram_rail_steel", None, None, None, 0.35, (0.42, 0.42, 0.44), metal=0.9),
    "groove": tex_mat("tram_rail_groove", None, None, None, 0.9, (0.05, 0.05, 0.05)),
    "iron": tex_mat("railing_iron", None, None, None, 0.5, (0.04, 0.04, 0.045), metal=0.6),
    "water": tex_mat("water_surface", None, None, None, 0.06, (0.07, 0.13, 0.12)),
}
# real facades cut from street photos (tools/maps/make_photo_facades.py): name -> tile size, kind
PHOTO = json.load(open(os.path.join(CFG["photo_facades"], "photo_facades.json"))) if CFG.get("photo_facades") else {}
for _n in PHOTO:
    MATS[_n] = tex_mat(_n, os.path.join(CFG["photo_facades"], _n + ".jpg"), None, None, 0.85, vcol=True)
PHOTO_UPPER = [n for n, m in PHOTO.items() if m["kind"] == "upper"]
PHOTO_SHOPS = [n for n in PHOTO if n.startswith("shop_")]
def tile_of(name):
    """Real-world size (m) one texture tile covers: photo modules carry it, painted ones are 3.4 x 3.2."""
    return tuple(PHOTO[name]["tile_m"]) if name in PHOTO else (3.4, 3.2)
FACADES = sorted(f[:-4] for f in os.listdir(FAC) if f.startswith("facade_") and f.endswith(".jpg"))
SHOPS = sorted(f[:-4] for f in os.listdir(FAC) if f.startswith("shop_") and f.endswith(".jpg"))
for f in FACADES + SHOPS:
    MATS[f] = tex_mat(f, fac(f), None, None, 0.85, vcol=True)

# ---------------- mesh buckets (material x 400 m tile) ----------------
TILE = 400.0
buckets = {}
def new_bm():
    bm = bmesh.new(); bm.loops.layers.uv.new("UVMap"); bm.loops.layers.color.new("Col")
    return bm
def bucket(mat, x, y):
    key = (mat, int(math.floor(x / TILE)), int(math.floor(y / TILE)))
    if key not in buckets:
        buckets[key] = new_bm()
    return buckets[key]
ground_col = bmesh.new()
walls_col = bmesh.new()
WHITE = (1.0, 1.0, 1.0, 1.0)
def add_face(bm, pts, uvs=None, col=WHITE):
    vs = [bm.verts.new(p) for p in pts]
    try:
        f = bm.faces.new(vs)
    except ValueError:
        return None
    uvl = bm.loops.layers.uv.active; cl = bm.loops.layers.color.active
    for k, loop in enumerate(f.loops):
        if uvs is not None and uvl is not None:
            loop[uvl].uv = uvs[k]
        if cl is not None:
            loop[cl] = col
    return f
def add_col(bm, pts):
    vs = [bm.verts.new(p) for p in pts]
    try:
        bm.faces.new(vs)
    except ValueError:
        pass
def planar_uv(pts, scale):
    return [(p[0] / scale, p[1] / scale) for p in pts]
def poly_area(pts):
    a = 0.0
    for i in range(len(pts)):
        x1, y1 = pts[i]; x2, y2 = pts[(i + 1) % len(pts)]
        a += x1 * y2 - x2 * y1
    return a / 2
def point_in_poly(p, pts):
    x, y = p; inside = False; j = len(pts) - 1
    for i in range(len(pts)):
        xi, yi = pts[i]; xj, yj = pts[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi:
            inside = not inside
        j = i
    return inside
def centroid(pts):
    return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
def fill_polygon(bm, pts2d, z, uv_scale, collider=None, col=WHITE):
    """Triangulated flat polygon at height z (concave OK)."""
    if len(pts2d) < 3:
        return
    tmp = bmesh.new()
    vs = [tmp.verts.new((x, y, z)) for x, y in pts2d]
    try:
        tmp.faces.new(vs)
    except ValueError:
        tmp.free(); return
    bmesh.ops.triangulate(tmp, faces=tmp.faces[:], ngon_method='EAR_CLIP')
    for f in tmp.faces:
        co = [tuple(v.co) for v in f.verts]
        if f.normal.z < 0:
            co.reverse()
        add_face(bm, co, planar_uv(co, uv_scale), col)
        if collider is not None:
            add_col(collider, co)
    tmp.free()
def box_faces(bm, cx, cy, z0, z1, hx, hy, ang, uvs=1.0):
    """An oriented box (no bottom)."""
    ca, sa = math.cos(ang), math.sin(ang)
    c = [(cx + ca * x - sa * y, cy + sa * x + ca * y) for x, y in ((-hx, -hy), (hx, -hy), (hx, hy), (-hx, hy))]
    fs = []
    for i in range(4):
        a, b = c[i], c[(i + 1) % 4]
        fs.append(add_face(bm, [(a[0], a[1], z0), (b[0], b[1], z0), (b[0], b[1], z1), (a[0], a[1], z1)], [(0, 0), (uvs, 0), (uvs, 1), (0, 1)]))
    fs.append(add_face(bm, [(p[0], p[1], z1) for p in c], [(0, 0), (1, 0), (1, 1), (0, 1)]))
    return [f for f in fs if f]
def set_mat(faces, mi):
    for f in faces:
        f.material_index = mi

def way_pts(w):
    return [P(n) for n in w["nodes"] if n in nodes]
def closed(w):
    return len(w["nodes"]) > 3 and w["nodes"][0] == w["nodes"][-1]
def rings_from_relation(r, role="outer"):
    segs = [way_pts(ways[m["ref"]]) for m in r.get("members", []) if m["type"] == "way" and m.get("role", "outer") in (role, "") and m["ref"] in ways]
    rings = []
    segs = [s for s in segs if len(s) >= 2]
    while segs:
        ring = segs.pop(0)
        changed = True
        while changed and math.dist(ring[0], ring[-1]) > 0.01:
            changed = False
            for i, s in enumerate(segs):
                if math.dist(ring[-1], s[0]) < 0.01: ring += s[1:]; segs.pop(i); changed = True; break
                if math.dist(ring[-1], s[-1]) < 0.01: ring += s[-2::-1]; segs.pop(i); changed = True; break
        if len(ring) >= 4:
            rings.append(ring[:-1] if math.dist(ring[0], ring[-1]) < 0.01 else ring)
    return rings

# ---------------- water ----------------
water_polys = []
for w in ways.values():
    t = w.get("tags", {})
    if (t.get("natural") == "water" or t.get("waterway") == "riverbank" or t.get("amenity") == "fountain") and closed(w):
        water_polys.append(way_pts(w)[:-1])
for r in rels:
    t = r.get("tags", {})
    if t.get("natural") == "water" or t.get("water"):
        water_polys += rings_from_relation(r)
water_polys = [p for p in water_polys if abs(poly_area(p)) > 12]
# dedupe (fountain + water on the same outline)
_seen = set(); _wp = []
for p in water_polys:
    k = (round(centroid(p)[0]), round(centroid(p)[1]), round(abs(poly_area(p))))
    if k not in _seen:
        _seen.add(k); _wp.append(p)
water_polys = _wp
def is_canal(wp):
    return abs(poly_area(wp)) > 2500
print("water polygons", len(water_polys), "canal pieces", sum(1 for w in water_polys if is_canal(w)))
def in_water(p):
    for wp in water_polys:
        if point_in_poly(p, wp):
            return True
    return False
def over_water(pts, step=1.5):
    """True if any point along the polyline (sampled every `step` m) is over water."""
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]
        n = max(1, int(math.dist(a, b) / step))
        for k in range(n + 1):
            if in_water((a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n)):
                return True
    return False

# ---------------- roads ----------------
DEFAULT_W = {"motorway": 14, "trunk": 13, "primary": 12, "secondary": 10, "tertiary": 8, "unclassified": 6.5,
             "residential": 6.5, "living_street": 5.5, "service": 4.5, "pedestrian": 6,
             "motorway_link": 6.5, "trunk_link": 6.5, "primary_link": 6.5, "secondary_link": 6, "tertiary_link": 6}
MAJOR = {"motorway", "trunk", "primary", "secondary", "tertiary", "primary_link", "secondary_link", "trunk_link"}
roads = []
node_use = {}
for w in ways.values():
    t = w.get("tags", {})
    hw = t.get("highway")
    if hw not in DEFAULT_W:
        continue
    if t.get("tunnel") not in (None, "no") or t.get("covered") == "yes" or t.get("area") == "yes":
        continue
    try:
        layer = int(t.get("layer", "0"))
    except ValueError:
        layer = 0
    pts = way_pts(w)
    if len(pts) < 2 or layer < 0:
        continue
    if layer > 0 or t.get("bridge") not in (None, "no"):
        if not over_water(pts):
            continue  # an overpass over other roads: left out (the map is flat)
    oneway = t.get("oneway") in ("yes", "1", "-1")
    try:
        lanes = int(t.get("lanes", "0"))
    except ValueError:
        lanes = 0
    if t.get("service") == "driveway":
        width = 3.5
    elif lanes:
        width = lanes * 3.25 + (0.5 if oneway else 0.8)
    else:
        width = DEFAULT_W[hw]
    ids = [n for n in w["nodes"] if n in nodes]
    runs, cur = [], []
    for k, n in enumerate(ids):
        if inside_box(pts[k], -40):
            if not cur and k > 0:
                cur.append(k - 1)
            cur.append(k)
        elif cur:
            cur.append(k); runs.append(cur); cur = []
    if cur:
        runs.append(cur)
    for run in runs:
        if len(run) < 2:
            continue
        roads.append({"id": w["id"], "hw": hw, "pts": [pts[k] for k in run], "nodes": [ids[k] for k in run], "width": width,
                      "lanes": lanes or (1 if oneway else 2), "oneway": oneway, "name": t.get("name", ""),
                      "rev": t.get("oneway") == "-1"})
        for k in run:
            node_use[ids[k]] = node_use.get(ids[k], 0) + 1
junctions = {n for n, c in node_use.items() if c >= 2}
for r in roads:
    junctions.add(r["nodes"][0]); junctions.add(r["nodes"][-1])
print("roads", len(roads), "junction nodes", len(junctions))

ROAD_Z = 0.03
def offset_line(pts, d):
    """Polyline offset by d (left positive) with mitred corners."""
    out = []
    n = len(pts)
    for i in range(n):
        if i == 0 or i == n - 1:
            a, b = (pts[0], pts[1]) if i == 0 else (pts[-2], pts[-1])
            dx, dy = b[0] - a[0], b[1] - a[1]
            L = math.hypot(dx, dy) or 1; nx, ny = -dy / L, dx / L; k = 1
        else:
            ax, ay = pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]
            bx, by = pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]
            La = math.hypot(ax, ay) or 1; Lb = math.hypot(bx, by) or 1
            n1 = (-ay / La, ax / La); n2 = (-by / Lb, bx / Lb)
            mx, my = n1[0] + n2[0], n1[1] + n2[1]; Lm = math.hypot(mx, my)
            if Lm < 1e-6:
                nx, ny, k = n1[0], n1[1], 1
            else:
                nx, ny = mx / Lm, my / Lm
                k = min(2.5, 1 / max(0.2, nx * n1[0] + ny * n1[1]))
        out.append((pts[i][0] + nx * d * k, pts[i][1] + ny * d * k))
    return out
def polyline_len(pts):
    return sum(math.dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1))
def walk(pts, step, trim_ids=None, ids=None, trim=0.0, start=0.0):
    """Points every `step` metres along a polyline (with direction), skipping `trim` m around junction nodes."""
    cum = [0.0]
    for i in range(1, len(pts)):
        cum.append(cum[-1] + math.dist(pts[i - 1], pts[i]))
    stops = [] if (ids is None or trim_ids is None) else [cum[i] for i, n in enumerate(ids) if n in trim_ids]
    s = start; out = []
    while s < cum[-1]:
        if not trim or not any(abs(s - j) < trim for j in stops):
            for i in range(1, len(cum)):
                if cum[i] >= s:
                    t = (s - cum[i - 1]) / max(1e-6, cum[i] - cum[i - 1])
                    a, b = pts[i - 1], pts[i]
                    out.append(((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t), math.atan2(b[1] - a[1], b[0] - a[0])))
                    break
        s += step
    return out

def road_ribbon(r):
    pts = r["pts"]; hw = r["width"] / 2
    L = offset_line(pts, hw); R = offset_line(pts, -hw)
    mat = "plaza" if r["hw"] == "pedestrian" else "asphalt"
    bridge = over_water(pts)
    for i in range(len(pts) - 1):
        quad = [(R[i][0], R[i][1], ROAD_Z), (R[i + 1][0], R[i + 1][1], ROAD_Z), (L[i + 1][0], L[i + 1][1], ROAD_Z), (L[i][0], L[i][1], ROAD_Z)]
        cx, cy = (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2
        add_face(bucket(mat, cx, cy), quad, planar_uv(quad, 7.0 if mat == "asphalt" else 4.0))
        if bridge:
            add_col(ground_col, quad)
    for end in (pts[0], pts[-1]):  # round caps hide gaps at junctions
        ring = [(end[0] + math.cos(a) * hw, end[1] + math.sin(a) * hw, ROAD_Z - 0.002) for a in [k * math.pi / 6 for k in range(12)]]
        add_face(bucket(mat, end[0], end[1]), ring, planar_uv(ring, 7.0 if mat == "asphalt" else 4.0))

def paint_line(pts, d, dash, gap, width, ids, z, trim=14.0, mat="paint"):
    line = offset_line(pts, d)
    cum = [0.0]
    for i in range(1, len(line)):
        cum.append(cum[-1] + math.dist(line[i - 1], line[i]))
    total = cum[-1]
    stops = [cum[i] for i, n in enumerate(ids) if n in junctions]
    def blocked(s):
        return any(abs(s - j) < trim for j in stops)
    def at(s):
        for i in range(1, len(cum)):
            if cum[i] >= s:
                t = (s - cum[i - 1]) / max(1e-6, cum[i] - cum[i - 1])
                return (line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t)
        return line[-1]
    seg = dash if gap > 0 else 9.0
    s = 0.0
    while s < total - 0.1:
        e = min(total, s + seg)
        if not blocked(s) and not blocked(e):
            (ax, ay), (bx, by) = at(s), at(e)
            dx, dy = bx - ax, by - ay; Lx = math.hypot(dx, dy)
            if Lx > 0.2:
                nx, ny = -dy / Lx * width / 2, dx / Lx * width / 2
                quad = [(ax - nx, ay - ny, z), (bx - nx, by - ny, z), (bx + nx, by + ny, z), (ax + nx, ay + ny, z)]
                add_face(bucket(mat, ax, ay), quad, [(ax / 4, ay / 4), (bx / 4, by / 4), (bx / 4, by / 4), (ax / 4, ay / 4)])
        s += seg + max(0, gap)

for r in roads:
    road_ribbon(r)
for r in roads:
    if r["hw"] not in MAJOR or r["width"] < 6:
        continue
    pts = r["pts"]; ids = r["nodes"]
    lanes = max(1, r["lanes"]); W = r["width"] - 0.6
    lane_w = W / lanes
    for k in range(1, lanes):
        d = -W / 2 + k * lane_w
        center = (not r["oneway"]) and k == lanes // 2 and lanes % 2 == 0
        paint_line(pts, d, 3.0, 0 if center else 6.0, 0.2 if center else 0.15, ids, ROAD_Z + 0.02)
    for d in (-W / 2, W / 2):
        paint_line(pts, d, 2.0, 0, 0.15, ids, ROAD_Z + 0.02)

# curbs: a 0.3 m stone strip on both edges of every road, open at junctions
for r in roads:
    if r["hw"] in ("pedestrian", "service") and r["width"] < 6:
        continue
    for d in (-r["width"] / 2 - 0.15, r["width"] / 2 + 0.15):
        paint_line(r["pts"], d, 2.0, 0, 0.3, r["nodes"], 0.06, trim=r["width"] * 0.5 + 6, mat="curb")

# zebra crossings from footway=crossing ways
nz = 0
for w in ways.values():
    t = w.get("tags", {})
    if t.get("footway") != "crossing" and t.get("crossing") not in ("zebra", "marked", "uncontrolled", "traffic_signals"):
        continue
    if t.get("highway") not in ("footway", "path", "cycleway"):
        continue
    pts = way_pts(w)
    if len(pts) < 2:
        continue
    a, b = pts[0], pts[-1]
    dx, dy = b[0] - a[0], b[1] - a[1]; L = math.hypot(dx, dy)
    if L < 3 or L > 40:
        continue
    ux, uy = dx / L, dy / L; vx, vy = -uy, ux
    s = 0.6
    while s < L - 0.6:
        cx, cy = a[0] + ux * s, a[1] + uy * s
        z = ROAD_Z + 0.025
        quad = [(cx - ux * 0.25 - vx * 1.6, cy - uy * 0.25 - vy * 1.6, z), (cx + ux * 0.25 - vx * 1.6, cy + uy * 0.25 - vy * 1.6, z),
                (cx + ux * 0.25 + vx * 1.6, cy + uy * 0.25 + vy * 1.6, z), (cx - ux * 0.25 + vx * 1.6, cy - uy * 0.25 + vy * 1.6, z)]
        add_face(bucket("paint", cx, cy), quad, [(0, 0)] * 4)
        s += 1.0
    nz += 1
print("crossings", nz)

# tram tracks: two grooved rails, standard gauge
ntram = 0
for w in ways.values():
    t = w.get("tags", {})
    if t.get("railway") != "tram" or t.get("tunnel") not in (None, "no"):
        continue
    pts = [p for p in way_pts(w)]
    if len(pts) < 2 or not any(inside_box(p) for p in pts):
        continue
    for g in (-0.7175, 0.7175):
        paint_line(pts, g - 0.05, 2.0, 0, 0.12, [], ROAD_Z + 0.012, trim=0, mat="groove")
        paint_line(pts, g + 0.04, 2.0, 0, 0.07, [], ROAD_Z + 0.016, trim=0, mat="rail")
    ntram += 1
print("tram ways", ntram)

# ---------------- road spatial hashes ----------------
CELL = 20.0
def make_grid(rs):
    g = {}
    for r in rs:
        for i in range(len(r["pts"]) - 1):
            a, b = r["pts"][i], r["pts"][i + 1]
            for k in range(0, int(math.dist(a, b) / 5) + 2):
                t = min(1, k * 5 / max(1e-6, math.dist(a, b)))
                p = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
                g.setdefault((int(p[0] // CELL), int(p[1] // CELL)), []).append((a, b, r["width"] / 2))
    return g
rgrid = make_grid(roads)
mgrid = make_grid([r for r in roads if r["hw"] in MAJOR])
BRIDGES = [r for r in roads if over_water(r["pts"])]
bgrid = make_grid(BRIDGES)
def near_road(p, extra=1.0, grid=None):
    grid = rgrid if grid is None else grid
    cx, cy = int(p[0] // CELL), int(p[1] // CELL)
    for gx in (cx - 1, cx, cx + 1):
        for gy in (cy - 1, cy, cy + 1):
            for a, b, hw in grid.get((gx, gy), ()):
                abx, aby = b[0] - a[0], b[1] - a[1]; L2 = abx * abx + aby * aby
                t = 0 if L2 == 0 else max(0, min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / L2))
                if math.dist(p, (a[0] + abx * t, a[1] + aby * t)) < hw + extra:
                    return True
    return False

# ---------------- ground slab with water holes ----------------
GM = 150.0  # ground runs on past the boundary walls so the edge of the map is not a void
GX0, GX1, GY0, GY1 = XMIN - GM, XMAX + GM, YMIN - GM, YMAX + GM
ground_me = bpy.data.meshes.new("ground_tmp"); bmg = bmesh.new()
bmesh.ops.create_grid(bmg, x_segments=max(2, int((GX1 - GX0) / 50)), y_segments=max(2, int((GY1 - GY0) / 50)), size=0.5)
for v in bmg.verts:
    v.co.x = GX0 + (v.co.x + 0.5) * (GX1 - GX0); v.co.y = GY0 + (v.co.y + 0.5) * (GY1 - GY0); v.co.z = 0
bmesh.ops.solidify(bmg, geom=bmg.faces[:], thickness=1.0)
bmg.to_mesh(ground_me); bmg.free()
ground_ob = bpy.data.objects.new("ground_tmp", ground_me); bpy.context.scene.collection.objects.link(ground_ob)
if water_polys:
    cut_me = bpy.data.meshes.new("water_cut"); bmc = bmesh.new()
    for wp in water_polys:
        vs = [bmc.verts.new((x, y, -5)) for x, y in wp]
        try:
            f = bmc.faces.new(vs)
        except ValueError:
            continue
        if f.normal.z < 0:
            f.normal_flip()
        ext = bmesh.ops.extrude_face_region(bmc, geom=[f])
        for v in [e for e in ext["geom"] if isinstance(e, bmesh.types.BMVert)]:
            v.co.z = 5
    bmesh.ops.recalc_face_normals(bmc, faces=bmc.faces[:])
    bmc.to_mesh(cut_me); bmc.free()
    cut_ob = bpy.data.objects.new("water_cut", cut_me); bpy.context.scene.collection.objects.link(cut_ob)
    mod = ground_ob.modifiers.new("cut", "BOOLEAN"); mod.operation = 'DIFFERENCE'; mod.object = cut_ob; mod.solver = 'EXACT'
    bpy.context.view_layer.objects.active = ground_ob
    bpy.ops.object.modifier_apply(modifier="cut")
    bpy.data.objects.remove(cut_ob)
gme = ground_ob.data
for poly in gme.polygons:
    if poly.normal.z < 0.9 or poly.center.z < -0.01:
        continue
    co = [(gme.vertices[i].co.x, gme.vertices[i].co.y, 0.0) for i in poly.vertices]
    add_face(bucket("pavement", poly.center.x, poly.center.y), co, planar_uv(co, 3.0))
    add_col(ground_col, co)
bpy.data.objects.remove(ground_ob)

# ---------------- props (instanced in the game) ----------------
props = {"tree": [], "lamp": [], "lamp_ornate": [], "signal": [], "jet": []}
def prop(kind, p, rot=0.0, sx=1.0, sy=1.0, extra=None):
    e = [round(p[0], 2), round(-p[1], 2), round(rot, 3), round(sx, 3), round(sy, 3)]
    if extra is not None:
        e.append(extra)
    props[kind].append(e)

# water: canal (deep, stone embankment, iron railing) and fountain basins (stone rim)
def wall_strip(a, b, z0, z1, mat, collide=False, uvs=3.0):
    L = math.dist(a, b)
    if L < 0.05:
        return
    quad = [(a[0], a[1], z0), (b[0], b[1], z0), (b[0], b[1], z1), (a[0], a[1], z1)]
    add_face(bucket(mat, a[0], a[1]), quad, [(0, z0 / uvs), (L / uvs, z0 / uvs), (L / uvs, z1 / uvs), (0, z1 / uvs)])
    if collide:
        add_col(walls_col, quad)
for wp in water_polys:
    canal = is_canal(wp)
    wz, bed = (-3.6, -4.4) if canal else (-0.35, -0.6)
    fill_polygon(bucket("water", wp[0][0], wp[0][1]), wp, wz, 10.0)
    ring = wp if poly_area(wp) > 0 else wp[::-1]   # CCW: inner walls face the water
    for i in range(len(ring)):
        a, b = ring[i], ring[(i + 1) % len(ring)]
        if not (inside_box(a, -GM) or inside_box(b, -GM)):
            continue  # whole-river relations reach far outside the map
        wall_strip(b, a, bed, 0.0, "stone")
        L = math.dist(a, b); n = max(1, int(L / 2.5))
        run = []   # consecutive railing pieces -> one set of long rails
        def flush_rails(run):
            if canal and run:
                q0, q1 = run[0][0], run[-1][1]
                ang = math.atan2(q1[1] - q0[1], q1[0] - q0[0]); m = ((q0[0] + q1[0]) / 2, (q0[1] + q1[1]) / 2)
                for zz in (1.05, 0.55, 0.12):
                    box_faces(bucket("iron", m[0], m[1]), m[0], m[1], zz, zz + 0.05, math.dist(q0, q1) / 2, 0.025, ang)
        for k in range(n):
            p0 = (a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n)
            p1 = (a[0] + (b[0] - a[0]) * (k + 1) / n, a[1] + (b[1] - a[1]) * (k + 1) / n)
            mid = ((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2)
            if near_road(mid, 0.5, bgrid) or not inside_box(mid, -2):
                flush_rails(run); run = []
                continue
            if canal:  # iron railing: posts every 2.5 m, rails per run; collision wall 1.1 m
                bmi = bucket("iron", p0[0], p0[1])
                ang = math.atan2(p1[1] - p0[1], p1[0] - p0[0])
                box_faces(bmi, p0[0], p0[1], 0, 1.15, 0.05, 0.05, ang)
                run.append((p0, p1))
                add_col(walls_col, [(p0[0], p0[1], 0), (p1[0], p1[1], 0), (p1[0], p1[1], 1.1), (p0[0], p0[1], 1.1)])
            else:      # fountain basin rim 0.5 m
                wall_strip(p0, p1, 0.0, 0.5, "stone", True, 1.0)
                wall_strip(p1, p0, 0.0, 0.5, "stone", False, 1.0)
        flush_rails(run)
    if canal:
        # ornate lamps along the canal every ~28 m
        for (p, ang) in walk(ring + [ring[0]], 28.0):
            q = (p[0] - math.sin(ang) * 0.6, p[1] + math.cos(ang) * 0.6)
            if inside_box(q, 5) and not near_road(q, 0.5, bgrid) and not in_water(q):
                prop("lamp_ornate", q, random.uniform(0, 6.28))
# bridges: iron railing (and collision) along both edges where the deck is over water
nbr = 0
for r in BRIDGES:
    for side in (1, -1):
        edge = offset_line(r["pts"], side * (r["width"] / 2 + 0.25))
        pts = walk(edge, 2.5)
        for k in range(len(pts) - 1):
            (p0, ang), (p1, _) = pts[k], pts[k + 1]
            mid = ((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2)
            if not in_water(mid) or not inside_box(mid, -2):
                continue
            bmi = bucket("iron", p0[0], p0[1])
            box_faces(bmi, p0[0], p0[1], ROAD_Z, 1.15, 0.05, 0.05, ang)
            for zz in (1.05, 0.55):
                box_faces(bmi, mid[0], mid[1], zz, zz + 0.05, math.dist(p0, p1) / 2, 0.025, ang)
            add_col(walls_col, [(p0[0], p0[1], -1), (p1[0], p1[1], -1), (p1[0], p1[1], 1.2), (p0[0], p0[1], 1.2)])
            nbr += 1
print("bridge railing pieces", nbr)

for nid, t in node_tags.items():  # fountain jets
    if t.get("amenity") == "fountain":
        p = P(nid)
        if inside_box(p) and in_water(p):
            prop("jet", p, 0, random.uniform(0.8, 1.3), random.uniform(0.7, 1.4))

# ---------------- parks ----------------
park_polys = []
for w in ways.values():
    t = w.get("tags", {})
    if (t.get("leisure") in ("park", "garden") or t.get("landuse") in ("grass", "recreation_ground", "meadow", "village_green", "flowerbed")) and closed(w):
        park_polys.append(way_pts(w)[:-1])
for r in rels:
    t = r.get("tags", {})
    if t.get("leisure") in ("park", "garden") or t.get("landuse") in ("grass", "recreation_ground"):
        park_polys += rings_from_relation(r)
for pp in park_polys:
    if len(pp) >= 3:
        fill_polygon(bucket("grass", pp[0][0], pp[0][1]), pp, 0.012, 4.0)

# ---------------- trees: OSM trees, tree rows, then parks filled where OSM has none ----------------
tgrid = {}
def add_tree(p, h=None, r=None):
    if not inside_box(p, 2) or in_water(p) or near_road(p, 0.8):
        return False
    g = (int(p[0] // 10), int(p[1] // 10))
    for gx in (g[0] - 1, g[0], g[0] + 1):
        for gy in (g[1] - 1, g[1], g[1] + 1):
            for q in tgrid.get((gx, gy), ()):
                if math.dist(p, q) < 3.0:
                    return False
    tgrid.setdefault(g, []).append(p)
    h = h or random.uniform(10, 17)
    prop("tree", p, random.uniform(0, 6.28), (r or h * random.uniform(0.32, 0.42)) / 5.0, h / 14.0, random.randint(0, 1))
    return True
for nid, t in node_tags.items():
    if t.get("natural") == "tree":
        h = None
        try:
            h = float(t.get("height", "").replace("m", "")) if t.get("height") else None
        except ValueError:
            pass
        add_tree(P(nid), h if h and 3 < h < 35 else None)
for w in ways.values():
    if w.get("tags", {}).get("natural") == "tree_row":
        for (p, _) in walk(way_pts(w), 9.0):
            add_tree(p)
nosm = len(props["tree"])
for pp in park_polys:
    if len(pp) < 3:
        continue
    A = abs(poly_area(pp)); xs = [p[0] for p in pp]; ys = [p[1] for p in pp]
    want = int(A / 220); tries = 0
    while want > 0 and tries < want * 6:
        tries += 1
        p = (random.uniform(min(xs), max(xs)), random.uniform(min(ys), max(ys)))
        if point_in_poly(p, pp) and add_tree(p):
            want -= 1
# boulevard trees where OSM has none: both sides of primary/secondary roads every 11 m
for r in roads:
    if r["hw"] not in ("primary", "secondary") or r["width"] < 9:
        continue
    for d in (r["width"] / 2 + 2.2, -r["width"] / 2 - 2.2):
        for (p, ang) in walk(offset_line(r["pts"], d), 11.0, junctions, r["nodes"], 16.0, start=5.0):
            if random.random() < 0.8:
                add_tree(p)
print("trees: OSM", nosm, "total", len(props["tree"]))

# street lamps along major roads (both sides, every 32 m), plus OSM lamp nodes
for r in roads:
    if r["hw"] not in MAJOR or r["width"] < 7:
        continue
    for side in (1, -1):
        d = side * (r["width"] / 2 + 0.9)
        for (p, ang) in walk(offset_line(r["pts"], d), 32.0, junctions, r["nodes"], 10.0, start=8.0 if side > 0 else 24.0):
            if inside_box(p, 3) and not in_water(p) and not near_road(p, 0.3):
                # arm points over the road: the lamp's local +X faces the road
                face = ang + (math.pi / 2 if side < 0 else -math.pi / 2)
                prop("lamp", p, face)
for nid, t in node_tags.items():
    if t.get("highway") == "street_lamp" and inside_box(P(nid), 3) and not near_road(P(nid), 0.3):
        prop("lamp", P(nid), random.uniform(0, 6.28))

# traffic lights: one pole per approach, right-hand side, 6 m before the signal node
nsig = 0
for nid, t in node_tags.items():
    if t.get("highway") != "traffic_signals" or nid not in nodes or not inside_box(P(nid), 5):
        continue
    for r in roads:
        if nid not in r["nodes"]:
            continue
        i = r["nodes"].index(nid)
        for j in ((i - 1, i + 1) if not r["oneway"] else ((i + 1,) if r["rev"] else (i - 1,))):
            if not (0 <= j < len(r["pts"])):
                continue
            a = r["pts"][j]; b = r["pts"][i]                 # approaching from a towards b
            dx, dy = b[0] - a[0], b[1] - a[1]; L = math.hypot(dx, dy) or 1
            ux, uy = dx / L, dy / L
            back = min(6.0, L * 0.8)
            p = None
            for extra in (0.7, 1.8, 3.0):   # on the pavement, never inside a carriageway
                q = (b[0] - ux * back + uy * (r["width"] / 2 + extra), b[1] - uy * back - ux * (r["width"] / 2 + extra))
                if not near_road(q, 0.4):
                    p = q
                    break
            if p is None:
                continue
            prop("signal", p, math.atan2(-uy, -ux))           # lights face the oncoming traffic
            nsig += 1
            # stop line across the approach lanes
            hw = r["width"] / 2 if r["oneway"] else 0
            s0 = (b[0] - ux * (back + 1.5), b[1] - uy * (back + 1.5))
            q0 = (s0[0] + uy * (r["width"] / 2 - 0.3), s0[1] - ux * (r["width"] / 2 - 0.3))
            q1 = (s0[0] - uy * (hw - 0.0), s0[1] + ux * (hw - 0.0))
            z = ROAD_Z + 0.022
            add_face(bucket("paint", s0[0], s0[1]), [(q0[0] - ux * 0.25, q0[1] - uy * 0.25, z), (q0[0] + ux * 0.25, q0[1] + uy * 0.25, z),
                                                     (q1[0] + ux * 0.25, q1[1] + uy * 0.25, z), (q1[0] - ux * 0.25, q1[1] - uy * 0.25, z)], [(0, 0)] * 4)
print("signals", nsig, "lamps", len(props["lamp"]) + len(props["lamp_ornate"]), "jets", len(props["jet"]))

# ---------------- buildings ----------------
def num(v):
    if v is None:
        return None
    try:
        return float(str(v).replace("m", "").replace(",", ".").strip())
    except ValueError:
        return None
COLOURS = {"white": (0.95, 0.94, 0.92), "beige": (0.92, 0.84, 0.70), "cream": (0.95, 0.90, 0.78), "yellow": (0.98, 0.86, 0.55),
           "brown": (0.55, 0.40, 0.30), "red": (0.78, 0.36, 0.28), "grey": (0.70, 0.70, 0.70), "gray": (0.70, 0.70, 0.70),
           "pink": (0.95, 0.75, 0.72), "orange": (0.95, 0.65, 0.40), "green": (0.62, 0.74, 0.58), "blue": (0.62, 0.72, 0.85),
           "black": (0.25, 0.25, 0.25), "silver": (0.80, 0.82, 0.84), "maroon": (0.55, 0.25, 0.22)}
def colour(v):
    if not v:
        return None
    v = v.strip().lower()
    if v.startswith("#") and len(v) in (4, 7):
        if len(v) == 4:
            v = "#" + "".join(c * 2 for c in v[1:])
        try:
            return tuple(int(v[i:i + 2], 16) / 255 for i in (1, 3, 5))
        except ValueError:
            return None
    return COLOURS.get(v)
def tint_for(c, base_white=True):
    """Vertex colour that pulls a facade texture towards an OSM colour (texture is light)."""
    if not c:
        return None
    return (min(1, c[0] * 1.05), min(1, c[1] * 1.05), min(1, c[2] * 1.05), 1.0)

def heights(t, area):
    h = num(t.get("height")) or num(t.get("building:height"))
    lv = num(t.get("building:levels"))
    if h is None and lv is not None:
        h = lv * 3.2 + 1.0
    mh = num(t.get("min_height"))
    ml = num(t.get("building:min_level"))
    if mh is None and ml is not None:
        mh = ml * 3.2
    if h is None:
        b = t.get("building", t.get("building:part", "yes"))
        if b == "apartments":
            h = (9 if area > 500 else 6) * 3.0 + 1
        elif b in ("house", "detached", "semidetached_house"):
            h = 2 * 3.2 + 1
        elif b in ("church", "cathedral", "chapel"):
            h = 13
        elif b in ("garage", "garages", "shed", "kiosk", "service", "hut"):
            h = 3.2
        elif b in ("office", "hotel"):
            h = 8 * 3.2
        else:
            h = (7 if area > 1500 else 5 if area > 400 else 3) * 3.2 + 1
    rh = num(t.get("roof:height")) or 0.0
    return max(2.5, min(h, 140.0)), max(0.0, mh or 0.0), rh

building_items = []   # (pts, tags, oid, is_part)
for w in ways.values():
    t = w.get("tags", {})
    if not closed(w):
        continue
    if "building:part" in t and t.get("building:part") != "no":
        building_items.append((way_pts(w)[:-1], t, w["id"], True))
    elif "building" in t and t.get("building") not in ("roof", "no", "construction") and t.get("location") != "underground":
        building_items.append((way_pts(w)[:-1], t, w["id"], False))
for r in rels:
    t = r.get("tags", {})
    if "building:part" in t or "building" in t:
        for ring in rings_from_relation(r):
            building_items.append((ring, t, r["id"], "building:part" in t))
# outlines that have parts inside them are drawn by their parts only (OSM simple 3D buildings)
pgrid = {}
for pts, t, oid, is_part in building_items:
    if is_part:
        c = centroid(pts); pgrid.setdefault((int(c[0] // 50), int(c[1] // 50)), []).append(c)
def has_parts(pts):
    xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
    for gx in range(int(min(xs) // 50), int(max(xs) // 50) + 1):
        for gy in range(int(min(ys) // 50), int(max(ys) // 50) + 1):
            for c in pgrid.get((gx, gy), ()):
                if point_in_poly(c, pts):
                    return True
    return False

def pick_facade(t, h, area, c, oid):
    """(upper facade, ground floor or None) for a building; photo facades where we have them."""
    rnd = (oid * 2654435761 % 1000) / 1000
    b = t.get("building", t.get("building:part", "yes"))
    mat = (t.get("building:material") or "").lower()
    old = OLD_TOWN and math.dist(c, OLD_TOWN[0]) < OLD_TOWN[1]
    if not PHOTO:
        return ("facade_bloc_cream" if h >= 22 else "facade_stone_beige"), None
    if mat in ("glass",) or (b in ("office", "commercial") and h > 30):
        return "facade_glass_office", None
    if b in ("church", "cathedral", "chapel", "public", "government", "university", "palace", "civic") or mat in ("stone", "marble", "sandstone"):
        return "photo_neoclassic_columns", ("ground_neoclassic_arcade" if h > 16 else None)
    if b == "apartments" or h >= 22:
        return ("photo_bloc_magheru" if rnd < 0.75 else "photo_grand_hotel"), None
    if old or h < 20:
        return ("photo_belle_epoque", "photo_grand_hotel", "photo_neoclassic_columns", "photo_bloc_magheru")[int(rnd * 4) % 4], None
    return ("photo_bloc_magheru", "photo_grand_hotel")[int(rnd * 2) % 2], None

def hip_roof(pts, z, rh, bm, col):
    """Hipped roof over a 4-corner footprint: ridge along the long side."""
    a, b, c, d = pts
    l1 = math.dist(a, b) + math.dist(c, d); l2 = math.dist(b, c) + math.dist(d, a)
    if l2 > l1:
        a, b, c, d = b, c, d, a
        l1, l2 = l2, l1
    short = l2 / 2
    m_ad = ((a[0] + d[0]) / 2, (a[1] + d[1]) / 2); m_bc = ((b[0] + c[0]) / 2, (b[1] + c[1]) / 2)
    L = math.dist(m_ad, m_bc) or 1
    ux, uy = (m_bc[0] - m_ad[0]) / L, (m_bc[1] - m_ad[1]) / L
    inset = min(short / 2, L / 2 - 0.1)
    r0 = (m_ad[0] + ux * inset, m_ad[1] + uy * inset, z + rh); r1 = (m_bc[0] - ux * inset, m_bc[1] - uy * inset, z + rh)
    A, B, C, D = [(p[0], p[1], z) for p in (a, b, c, d)]
    for f in ([A, B, r1, r0], [B, C, r1], [C, D, r0, r1], [D, A, r0]):
        add_face(bm, f, [(v[0] / 3, (v[1] + v[2] * 1.4) / 3) for v in f], col)

def facade_wall(bm, a, b, z0, z1, name, col, v0=0.0, u0=0.0):
    """Wall quad textured with whole tiles across (no half windows at the corners); u0 shifts
    the pattern so neighbouring walls do not line up."""
    tw, th = tile_of(name)
    L = math.dist(a, b)
    n = max(1, round(L / tw))
    add_face(bm, [(a[0], a[1], z0), (b[0], b[1], z0), (b[0], b[1], z1), (a[0], a[1], z1)],
             [(u0, v0), (u0 + n, v0), (u0 + n, v0 + (z1 - z0) / th), (u0, v0 + (z1 - z0) / th)], col)

radar_buildings = []
nb = 0; nshop = 0
for pts, t, oid, is_part in building_items:
    if len(pts) < 3 or abs(poly_area(pts)) < 6 or not all(inside_box(p, 1) for p in pts):
        continue
    if not is_part and has_parts(pts):
        continue
    area = abs(poly_area(pts))
    h, mh, rh = heights(t, area)
    if mh >= h - 0.5:
        continue
    if poly_area(pts) < 0:
        pts = pts[::-1]  # CCW
    c = centroid(pts)
    facade, ground = pick_facade(t, h, area, c, oid)
    shade = random.uniform(0.9, 1.04)
    col = tint_for(colour(t.get("building:colour"))) or (shade, shade, shade * random.uniform(0.97, 1.0), 1.0)
    bm = bucket(facade, c[0], c[1])
    shopping = mh < 0.5 and h >= 9 and facade not in ("facade_glass_office",) and t.get("building") not in ("church", "cathedral")
    shops = PHOTO_SHOPS or SHOPS
    shop_mat = shops[oid % len(shops)] if shops else None
    for i in range(len(pts)):
        a, b = pts[i], pts[(i + 1) % len(pts)]
        L = math.dist(a, b)
        if L < 0.05:
            continue
        z0 = mh
        mid = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
        if ground and mh < 0.5 and h > tile_of(ground)[1] + 3:
            gh = tile_of(ground)[1]
            facade_wall(bucket(ground, c[0], c[1]), a, b, 0, gh, ground, col)
            z0 = gh
        elif shopping and shop_mat and L > 5 and near_road(mid, 9.0, mgrid):
            sm = shops[(oid + i * 7) % len(shops)]          # a different shop on each wall
            gh = tile_of(sm)[1] if sm in PHOTO else 4.2
            facade_wall(bucket(sm, c[0], c[1]), a, b, 0, gh, sm, col, u0=random.random())
            z0 = gh; nshop += 1
        if h > z0:
            facade_wall(bm, a, b, z0, h, facade, col)
        add_col(walls_col, [(a[0], a[1], mh), (b[0], b[1], mh), (b[0], b[1], h), (a[0], a[1], h)])
    # roof
    shape = t.get("roof:shape", "")
    rcol = tint_for(colour(t.get("roof:colour")))
    small_old = (t.get("building") in ("house", "church", "chapel") or (OLD_TOWN and math.dist(c, OLD_TOWN[0]) < OLD_TOWN[1])) and h < 18 and area < 900
    if len(pts) == 4 and (shape in ("hipped", "gabled", "pyramidal", "half-hipped") or (not shape and small_old)):
        hip_roof(pts, h, rh or max(1.5, min(5.0, math.sqrt(area) * 0.22)), bucket("roof_tiles", c[0], c[1]), rcol or (0.95, 0.75, 0.68, 1))
        fill_polygon(bucket("roof", c[0], c[1]), pts, h - 0.01, 6.0)
    elif shape in ("dome", "onion") or (shape == "pyramidal"):
        rr = rh or math.sqrt(area) * 0.45
        top = (c[0], c[1], h + rr)
        bmr = bucket("roof_tiles" if shape == "pyramidal" else "roof", c[0], c[1])
        for i in range(len(pts)):
            a, b = pts[i], pts[(i + 1) % len(pts)]
            add_face(bmr, [(a[0], a[1], h), (b[0], b[1], h), top], [(0, 0), (1, 0), (0.5, 1)], rcol or (0.55, 0.62, 0.58, 1) if shape != "pyramidal" else rcol or WHITE)
    else:
        fill_polygon(bucket("roof", c[0], c[1]), pts, h, 6.0, col=rcol or WHITE)
        if h > 7 and area > 60:  # parapet / cornice: 0.6 m lip in the facade material
            for i in range(len(pts)):
                a, b = pts[i], pts[(i + 1) % len(pts)]
                L = math.dist(a, b)
                if L < 0.05:
                    continue
                add_face(bucket("concrete", c[0], c[1]), [(a[0], a[1], h), (b[0], b[1], h), (b[0], b[1], h + 0.6), (a[0], a[1], h + 0.6)],
                         [(0, 0), (L / 3, 0), (L / 3, 0.2), (0, 0.2)])
                add_face(bucket("concrete", c[0], c[1]), [(b[0], b[1], h), (a[0], a[1], h), (a[0], a[1], h + 0.6), (b[0], b[1], h + 0.6)],
                         [(0, 0), (L / 3, 0), (L / 3, 0.2), (0, 0.2)])
    radar_buildings.append(pts)
    nb += 1
print("buildings", nb, "shopfront walls", nshop)

# ring of buildings just outside the boundary: the city goes on, and nothing can drive off
def edge_ring():
    rnd = random.Random(77)
    sides = [((XMIN, YMIN), (XMAX, YMIN), (0, -1)), ((XMAX, YMIN), (XMAX, YMAX), (1, 0)),
             ((XMAX, YMAX), (XMIN, YMAX), (0, 1)), ((XMIN, YMAX), (XMIN, YMIN), (-1, 0))]
    n = 0
    for a, b, (ox, oy) in sides:
        L = math.dist(a, b); ux, uy = (b[0] - a[0]) / L, (b[1] - a[1]) / L
        s0 = -30.0
        while s0 < L + 30:
            w = rnd.uniform(18, 42); depth = rnd.uniform(14, 24); h = rnd.choice((14, 17, 20, 23, 26, 30))
            p0 = (a[0] + ux * s0 + ox * 1.0, a[1] + uy * s0 + oy * 1.0)
            p1 = (p0[0] + ux * w, p0[1] + uy * w)
            p2 = (p1[0] + ox * depth, p1[1] + oy * depth); p3 = (p0[0] + ox * depth, p0[1] + oy * depth)
            pts = [p0, p1, p2, p3]
            if poly_area(pts) < 0:
                pts = pts[::-1]
            pool = PHOTO_UPPER or FACADES
            fac = pool[rnd.randrange(len(pool))]
            c = centroid(pts)
            for i in range(4):
                q0, q1 = pts[i], pts[(i + 1) % 4]
                facade_wall(bucket(fac, c[0], c[1]), q0, q1, 0, h, fac, WHITE)
                add_col(walls_col, [(q0[0], q0[1], -1), (q1[0], q1[1], -1), (q1[0], q1[1], h), (q0[0], q0[1], h)])
            fill_polygon(bucket("roof", c[0], c[1]), pts, h, 6.0)
            s0 += w + rnd.uniform(0, 2.5); n += 1
    print("edge buildings", n)
edge_ring()

# map boundary walls (collision only)
corners = [(XMIN, YMIN), (XMAX, YMIN), (XMAX, YMAX), (XMIN, YMAX)]
for a, b in zip(corners, corners[1:] + corners[:1]):
    add_col(walls_col, [(a[0], a[1], -3), (b[0], b[1], -3), (b[0], b[1], 6), (a[0], a[1], 6)])

# ---------------- spawns ----------------
spawns = []
for name, frac, *_ in CFG.get("spawn_ways", []):
    cands = [r for r in roads if r["name"] == name and r["width"] >= 6]
    if not cands:
        print("spawn way not found:", name); continue
    r = max(cands, key=lambda r: polyline_len(r["pts"]))
    pts = r["pts"][::-1] if r["rev"] else r["pts"]
    i = max(0, min(len(pts) - 2, int(frac * (len(pts) - 1))))
    a, b = pts[i], pts[i + 1]
    p = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
    dx, dy = b[0] - a[0], b[1] - a[1]; L = math.hypot(dx, dy) or 1
    if not r["oneway"]:
        p = (p[0] + dy / L * r["width"] * 0.25, p[1] - dx / L * r["width"] * 0.25)
    elif r["lanes"] >= 2:
        p = (p[0] + dy / L * r["width"] * 0.2, p[1] - dx / L * r["width"] * 0.2)
    yaw = math.degrees(math.atan2(-dx, dy))   # three.js: car faces -Z at yaw 0, yaw CCW from above
    spawns.append({"name": name, "x": round(p[0], 2), "y": ROAD_Z, "z": round(-p[1], 2), "yawDeg": round(yaw, 1)})
print("SPAWNS", json.dumps(spawns, ensure_ascii=False))

# ---------------- prop prototypes (exported to <name>_props.glb) ----------------
proto_objs = []
def proto(name, build):
    bm = new_bm(); mats = []
    build(bm, mats)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me); bm.free()
    for m in mats:
        me.materials.append(m)
    ob = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(ob)
    ob.location = (10000 + len(proto_objs) * 50, 0, 0)  # apart from the city; the game resets it
    proto_objs.append(ob)
MATS["leaves"] = tex_mat("tree_leaves", fac("leaves"), None, None, 0.9)
MATS["bark"] = tex_mat("tree_bark", None, None, None, 0.95, (0.20, 0.15, 0.11))
MATS["lamp_pole"] = tex_mat("lamp_pole", None, None, None, 0.45, (0.20, 0.21, 0.22), metal=0.7)
MATS["lamp_ornate"] = tex_mat("lamp_ornate_iron", None, None, None, 0.45, (0.05, 0.05, 0.05), metal=0.6)
MATS["lamp_glass"] = tex_mat("lamp_glass", None, None, None, 0.2, (0.95, 0.92, 0.80), emit=(1.0, 0.85, 0.6))
MATS["signal_box"] = tex_mat("signal_box", None, None, None, 0.6, (0.08, 0.08, 0.08))
MATS["signal_red"] = tex_mat("signal_red", None, None, None, 0.3, (0.9, 0.1, 0.05), emit=(1.0, 0.1, 0.05))
MATS["signal_amber"] = tex_mat("signal_amber", None, None, None, 0.3, (0.3, 0.2, 0.05))
MATS["signal_green"] = tex_mat("signal_green", None, None, None, 0.3, (0.05, 0.25, 0.1))
MATS["jet"] = tex_mat("fountain_jet", None, None, None, 0.1, (0.85, 0.92, 0.95))

def cylinder(bm, cx, cy, z0, z1, r0, r1, n, mi, uvz=1.0):
    for k in range(n):
        a0 = 2 * math.pi * k / n; a1 = 2 * math.pi * (k + 1) / n
        f = add_face(bm, [(cx + math.cos(a0) * r0, cy + math.sin(a0) * r0, z0), (cx + math.cos(a1) * r0, cy + math.sin(a1) * r0, z0),
                          (cx + math.cos(a1) * r1, cy + math.sin(a1) * r1, z1), (cx + math.cos(a0) * r1, cy + math.sin(a0) * r1, z1)],
                     [(k / n, 0), ((k + 1) / n, 0), ((k + 1) / n, uvz), (k / n, uvz)])
        if f: f.material_index = mi
def blob(bm, cx, cy, cz, rx, rz, mi, rings=4, seg=8, seed=0):
    rnd = random.Random(seed)
    lat = [(-math.pi / 2 + math.pi * (i + 1) / (rings + 1)) for i in range(rings)]
    R = [[(cx + math.cos(la) * math.cos(2 * math.pi * k / seg) * rx * rnd.uniform(0.85, 1.12),
           cy + math.cos(la) * math.sin(2 * math.pi * k / seg) * rx * rnd.uniform(0.85, 1.12),
           cz + math.sin(la) * rz * rnd.uniform(0.9, 1.1)) for k in range(seg)] for la in lat]
    top = (cx, cy, cz + rz); bot = (cx, cy, cz - rz * 0.85)
    def uv(v): return ((v[0] - cx) / rx * 0.5 + 0.5 + (v[2] - cz) * 0.15, (v[2] - cz) / rz * 0.5 + 0.5)
    for k in range(seg):
        k2 = (k + 1) % seg
        for f in ([R[-1][k], R[-1][k2], top], [R[0][k2], R[0][k], bot]):
            ff = add_face(bm, f, [uv(v) for v in f]); ff and setattr(ff, "material_index", mi)
        for i in range(rings - 1):
            f = [R[i][k], R[i][k2], R[i + 1][k2], R[i + 1][k]]
            ff = add_face(bm, f, [uv(v) for v in f]); ff and setattr(ff, "material_index", mi)
IMP = json.load(open(CFG["tree_impostor"].replace(".png", ".json")))["trees"]
PROTO_H = 14.0                     # prototype tree height; instances scale it (scaleY = h / 14)
MATS["tree_imp"] = tex_mat("tree_impostor", CFG["tree_impostor"], None, None, 0.9)
_tm = MATS["tree_imp"]; _nt = _tm.node_tree
_tex = [n for n in _nt.nodes if n.type == 'TEX_IMAGE'][0]
_nt.links.new(_tex.outputs["Alpha"], _nt.nodes["Principled BSDF"].inputs["Alpha"])
try:
    _tm.blend_method = 'CLIP'
except Exception:
    pass
def imp_plane(bm, ang, tree, view):
    """Vertical plane through the trunk showing atlas tile (row = tree, column = view)."""
    PS = IMP[tree]["tile_m"] * PROTO_H / IMP[tree]["height_m"]
    u0, u1 = view * 0.5, view * 0.5 + 0.5
    v0, v1 = 0.5 - tree * 0.5, 1.0 - tree * 0.5
    dx, dy = math.cos(ang) * PS / 2, math.sin(ang) * PS / 2
    add_face(bm, [(-dx, -dy, 0), (dx, dy, 0), (dx, dy, PS), (-dx, -dy, PS)], [(u0, v0), (u1, v0), (u1, v1), (u0, v1)])
def tree_near(variant):
    def b(bm, mats):
        mats += [MATS["tree_imp"]]
        for k in range(4):
            imp_plane(bm, k * math.pi / 4, variant, k % 2)
    return b
def tree_far(variant):
    def b(bm, mats):
        mats += [MATS["tree_imp"]]
        imp_plane(bm, 0, variant, 0); imp_plane(bm, math.pi / 2, variant, 1)
    return b
def lamp(bm, mats):
    mats += [MATS["lamp_pole"], MATS["lamp_glass"]]
    cylinder(bm, 0, 0, 0, 9.0, 0.11, 0.07, 6, 0)
    box_faces(bm, 0.9, 0, 8.8, 8.9, 0.9, 0.05, 0)       # arm towards +X
    box_faces(bm, 1.75, 0, 8.6, 8.85, 0.45, 0.18, 0)
    f = add_face(bm, [(1.3, -0.15, 8.58), (2.2, -0.15, 8.58), (2.2, 0.15, 8.58), (1.3, 0.15, 8.58)][::-1], [(0, 0)] * 4)
    f.material_index = 1
def lamp_ornate(bm, mats):
    mats += [MATS["lamp_ornate"], MATS["lamp_glass"]]
    cylinder(bm, 0, 0, 0, 0.6, 0.22, 0.12, 8, 0)
    cylinder(bm, 0, 0, 0.6, 4.0, 0.07, 0.05, 8, 0)
    for s in (1, -1):  # two arms with lanterns
        box_faces(bm, s * 0.45, 0, 3.95, 4.02, 0.45, 0.03, 0)
        blob(bm, s * 0.9, 0, 3.75, 0.22, 0.3, 1, rings=3, seg=8, seed=s + 20)
    blob(bm, 0, 0, 4.4, 0.24, 0.32, 1, rings=3, seg=8, seed=30)
def signal(bm, mats):
    mats += [MATS["lamp_pole"], MATS["signal_box"], MATS["signal_red"], MATS["signal_amber"], MATS["signal_green"]]
    cylinder(bm, 0, 0, 0, 3.6, 0.07, 0.06, 6, 0)
    set_mat(box_faces(bm, 0.12, 0, 2.5, 3.5, 0.12, 0.17, 0), 1)
    for k, zz in enumerate((3.25, 3.0, 2.75)):   # lights face +X
        f = add_face(bm, [(0.245, -0.09, zz - 0.09), (0.245, 0.09, zz - 0.09), (0.245, 0.09, zz + 0.09), (0.245, -0.09, zz + 0.09)], [(0, 0)] * 4)
        f.material_index = 2 + k
def jet(bm, mats):
    mats += [MATS["jet"]]
    cylinder(bm, 0, 0, 0, 3.0, 0.25, 0.04, 8, 0)
    cylinder(bm, 0, 0, 3.0, 3.2, 0.04, 0.0, 8, 0)
proto("tree_near_0", tree_near(0)); proto("tree_near_1", tree_near(1)); proto("tree_far_0", tree_far(0)); proto("tree_far_1", tree_far(1))
proto("lamp", lamp); proto("lamp_ornate", lamp_ornate); proto("signal", signal); proto("jet", jet)

# ---------------- objects + export ----------------
visual = []
for (mat, tx, ty), bm in buckets.items():
    if not bm.faces:
        bm.free(); continue
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=0.002)
    me = bpy.data.meshes.new(f"{mat}_{tx}_{ty}"); bm.to_mesh(me); bm.free()
    me.materials.append(MATS[mat])
    if not (mat.startswith(("facade_", "shop_", "roof", "photo_", "ground_"))):
        for ca in list(me.color_attributes):
            me.color_attributes.remove(ca)
    ob = bpy.data.objects.new(f"{mat}_{tx}_{ty}", me); bpy.context.scene.collection.objects.link(ob)
    visual.append(ob)
def col_obj(bm, name):
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=0.005)
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    ob = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(ob); return ob
g_ob = col_obj(ground_col, "collider_ground"); w_ob = col_obj(walls_col, "collider_walls")
print("visual objects", len(visual), "faces", sum(len(o.data.polygons) for o in visual), "ground", len(g_ob.data.polygons), "walls", len(w_ob.data.polygons))

def export(objs, path, materials, colors=False):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    kw = dict(filepath=path, export_format='GLB', use_selection=True, export_apply=True, export_yup=True,
              export_materials='EXPORT' if materials else 'NONE', export_image_format='AUTO',
              export_texcoords=materials, export_normals=True, export_attributes=False,
              export_cameras=False, export_lights=False, export_animations=False)
    if colors:
        kw["export_vertex_color"] = 'ACTIVE'
        # Draco: the city mesh shrinks about 10x; the game decodes it with three's DRACOLoader
        kw.update(export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=6,
                  export_draco_position_quantization=16, export_draco_normal_quantization=10,
                  export_draco_texcoord_quantization=12, export_draco_color_quantization=8)
    bpy.ops.export_scene.gltf(**kw)
export(visual, os.path.join(OUT, f"{NAME}.glb"), True, colors=True)
export([g_ob, w_ob], os.path.join(OUT, f"{NAME}_collision.glb"), False)
export(proto_objs, os.path.join(OUT, f"{NAME}_props.glb"), True)
json.dump(props, open(os.path.join(OUT, f"{NAME}_props.json"), "w"), separators=(",", ":"))
# vector data for the in-game radar (three.js x/z, metres, 0.5 m precision)
def flat(pts):
    out = []
    for x, y in pts:
        out += [round(x * 2) / 2, round(-y * 2) / 2]
    return out
RCLASS = {"motorway": 0, "trunk": 0, "primary": 0, "secondary": 1, "tertiary": 1, "primary_link": 1,
          "secondary_link": 1, "tertiary_link": 1, "trunk_link": 0, "motorway_link": 0}
radar = {
    "bounds": [round(XMIN), round(-YMAX), round(XMAX), round(-YMIN)],
    "roads": [[round(r["width"], 1), RCLASS.get(r["hw"], 3 if r["hw"] in ("service", "pedestrian") else 2), flat(r["pts"])] for r in roads],
    "buildings": [flat(p) for p in radar_buildings],
    "water": [flat(p) for p in water_polys if any(inside_box(q, -200) for q in p)],
    "parks": [flat(p) for p in park_polys if len(p) >= 3],
}
json.dump(radar, open(os.path.join(OUT, f"{NAME}_radar.json"), "w"), separators=(",", ":"))
print("radar", {k: len(v) for k, v in radar.items() if isinstance(v, list)})
json.dump({"lat0": LAT0, "lon0": LON0, "bounds_xz": [XMIN, -YMAX, XMAX, -YMIN], "spawns": spawns},
          open(os.path.join(OUT, f"{NAME}_info.json"), "w"), indent=1, ensure_ascii=False)
print("DONE")
