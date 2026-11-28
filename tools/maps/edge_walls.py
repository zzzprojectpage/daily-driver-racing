# Invisible walls where the drivable ground ends in a drop to nothing (map edges, unfinished
# bridge ends, bridge sides over water). Reads the height map that heightmap.py saved (.npy).
#   python3 tools/maps/edge_walls.py <heightmap.npy> <x0> <z0> <mpp> <out_edges.json>
# Output: {"segments": [[x1, z1, x2, z2, y_bottom, y_top], ...]} in metres (three.js axes).
import json, sys
import numpy as np
hm = np.load(sys.argv[1]); x0, z0, mpp = float(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4])
out = sys.argv[5]
H, W = hm.shape
ok = ~np.isnan(hm)
# Small enclosed holes (cracks between road meshes, lamp-post gaps) are not drops: fill them.
MAX_HOLE = int(400 / (mpp * mpp))
seen = np.zeros_like(ok)
filled = 0
for z in range(H):
    for x in range(W):
        if ok[z, x] or seen[z, x]:
            continue
        stack = [(z, x)]; seen[z, x] = True; cells = []; border = False
        while stack:
            cz, cx = stack.pop(); cells.append((cz, cx))
            if cz in (0, H - 1) or cx in (0, W - 1):
                border = True
            for nz, nx in ((cz + 1, cx), (cz - 1, cx), (cz, cx + 1), (cz, cx - 1)):
                if 0 <= nz < H and 0 <= nx < W and not ok[nz, nx] and not seen[nz, nx]:
                    seen[nz, nx] = True; stack.append((nz, nx))
        if not border and len(cells) <= MAX_HOLE:
            for cz, cx in cells:
                ok[cz, cx] = True
                nbrs = [hm[a, b] for a, b in ((cz + 1, cx), (cz - 1, cx), (cz, cx + 1), (cz, cx - 1))
                        if 0 <= a < H and 0 <= b < W and not np.isnan(hm[a, b])]
                hm[cz, cx] = max(nbrs) if nbrs else 0.0
            filled += len(cells)
print("filled hole cells:", filled)
def shift(a, dz, dx, fill):
    r = np.full_like(a, fill)
    zs = slice(max(dz, 0), H + min(dz, 0)); zd = slice(max(-dz, 0), H + min(-dz, 0))
    xs = slice(max(dx, 0), W + min(dx, 0)); xd = slice(max(-dx, 0), W + min(-dx, 0))
    r[zd, xd] = a[zs, xs]
    return r
segs = []
# For each of the 4 directions, an edge exists between a ground cell and an empty neighbour.
for dz, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
    nb = shift(ok, dz, dx, False)
    edge = ok & ~nb
    hv = np.where(edge, hm, np.nan)
    if dx != 0:   # vertical line at x edge, run along z
        for c in range(W):
            col = edge[:, c]
            r = 0
            while r < H:
                if not col[r]:
                    r += 1; continue
                start = r; ys = []
                while r < H and col[r] and (not ys or abs(hv[r, c] - ys[-1]) < 1.0):
                    ys.append(hv[r, c]); r += 1
                xe = x0 + (c + (1 if dx > 0 else 0)) * mpp
                segs.append([xe, z0 + start * mpp, xe, z0 + r * mpp, min(ys) - 1.5, max(ys) + 2.5])
    else:         # horizontal line at z edge, run along x
        for rr in range(H):
            row = edge[rr, :]
            c = 0
            while c < W:
                if not row[c]:
                    c += 1; continue
                start = c; ys = []
                while c < W and row[c] and (not ys or abs(hv[rr, c] - ys[-1]) < 1.0):
                    ys.append(hv[rr, c]); c += 1
                ze = z0 + (rr + (1 if dz > 0 else 0)) * mpp
                segs.append([x0 + start * mpp, ze, x0 + c * mpp, ze, min(ys) - 1.5, max(ys) + 2.5])
segs = [[round(float(v), 2) for v in s] for s in segs]
json.dump({"segments": segs}, open(out, "w"))
print(len(segs), "segments ->", out)
