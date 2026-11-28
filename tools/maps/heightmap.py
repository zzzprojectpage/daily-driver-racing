# Top-down height map of a map's collider_ground (from the collision GLB), for picking spawn points.
#   python3 tools/maps/heightmap.py <collision.glb> <out.png> [metres_per_px]
# Image: x to the right, -z (north) up. Grid lines every 50 m, labelled.
import json, struct, sys
import numpy as np
from PIL import Image, ImageDraw
src, out = sys.argv[1], sys.argv[2]
mpp = float(sys.argv[3]) if len(sys.argv) > 3 else 1.0
b = open(src, 'rb').read()
jl = struct.unpack('<I', b[12:16])[0]; j = json.loads(b[20:20 + jl]); binoff = 20 + jl + 8
def acc(i):
    a = j['accessors'][i]; bv = j['bufferViews'][a['bufferView']]
    o = binoff + bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    n = {'SCALAR': 1, 'VEC3': 3}[a['type']]; dt = {5126: np.float32, 5125: np.uint32, 5123: np.uint16}[a['componentType']]
    return np.frombuffer(b, dt, a['count'] * n, o).reshape(-1, n) if n > 1 else np.frombuffer(b, dt, a['count'], o)
tris = []
for node in j['nodes']:
    if not node.get('name', '').startswith('collider_ground'): continue
    for p in j['meshes'][node['mesh']]['primitives']:
        P = acc(p['attributes']['POSITION']); I = acc(p['indices']).astype(np.int64)
        t = node.get('translation', [0, 0, 0]); tris.append(P[I.reshape(-1, 3)] + np.array(t, np.float32))
T = np.concatenate(tris)
x0, x1 = T[..., 0].min(), T[..., 0].max(); z0, z1 = T[..., 2].min(), T[..., 2].max()
W, H = int((x1 - x0) / mpp) + 1, int((z1 - z0) / mpp) + 1
hm = np.full((H, W), np.nan, np.float32)
for tri in T:
    xs = (tri[:, 0] - x0) / mpp; zs = (tri[:, 2] - z0) / mpp
    ix0, ix1 = int(max(0, np.floor(xs.min()))), int(min(W - 1, np.ceil(xs.max())))
    iz0, iz1 = int(max(0, np.floor(zs.min()))), int(min(H - 1, np.ceil(zs.max())))
    if ix1 < ix0 or iz1 < iz0: continue
    gx, gz = np.meshgrid(np.arange(ix0, ix1 + 1) + 0.5, np.arange(iz0, iz1 + 1) + 0.5)
    (ax, az), (bx, bz), (cx, cz) = zip(xs, zs)
    d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
    if abs(d) < 1e-9: continue
    l1 = ((bz - cz) * (gx - cx) + (cx - bx) * (gz - cz)) / d
    l2 = ((cz - az) * (gx - cx) + (ax - cx) * (gz - cz)) / d
    l3 = 1 - l1 - l2
    inside = (l1 >= -0.01) & (l2 >= -0.01) & (l3 >= -0.01)
    y = l1 * tri[0, 1] + l2 * tri[1, 1] + l3 * tri[2, 1]
    sub = hm[iz0:iz1 + 1, ix0:ix1 + 1]
    upd = inside & (np.isnan(sub) | (y > sub))
    sub[upd] = y[upd]
lo, hi = np.nanmin(hm), np.nanmax(hm)
norm = (hm - lo) / max(1e-6, hi - lo)
rgb = np.zeros((H, W, 3), np.uint8)
v = np.nan_to_num(norm, nan=-1)
rgb[..., 0] = np.where(v >= 0, (255 * np.clip(v * 1.5, 0, 1)), 25)
rgb[..., 1] = np.where(v >= 0, (255 * np.clip(1.4 - abs(v - 0.5) * 2.4, 0, 1)), 25)
rgb[..., 2] = np.where(v >= 0, (255 * np.clip(1.4 - v * 1.6, 0, 1)), 35)
im = Image.fromarray(rgb); dr = ImageDraw.Draw(im)
for gx in range(int(np.ceil(x0 / 50)) * 50, int(x1) + 1, 50):
    px = (gx - x0) / mpp; dr.line([(px, 0), (px, H)], fill=(90, 90, 90)); dr.text((px + 2, 2), f"x{gx}", fill=(255, 255, 255))
for gz in range(int(np.ceil(z0 / 50)) * 50, int(z1) + 1, 50):
    pz = (gz - z0) / mpp; dr.line([(0, pz), (W, pz)], fill=(90, 90, 90)); dr.text((2, pz + 2), f"z{gz}", fill=(255, 255, 255))
im.save(out)
np.save(out.replace('.png', '.npy'), hm)
print(f"x {x0:.0f}..{x1:.0f} z {z0:.0f}..{z1:.0f} y {lo:.1f}..{hi:.1f} size {W}x{H} mpp {mpp}")
