"""Build bucharest_race_route.json: a closed race loop on the radar road network.

Control points are hand-picked (x, z in metres); each leg is a Dijkstra path on
the road graph with a heavy penalty on roads already used, so the loop never
doubles back. Waypoints are resampled every ~25 m with a curvature speed limit
(v = sqrt(a_lat / kappa)), then backward-smoothed for braking.

Usage: python3 tools/route/make_route.py
Writes public/assets/maps/bucharest/bucharest_race_route.json and tools/route/route_check.png.
"""
from __future__ import annotations

import json
import math
import os
import sys

from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(__file__))
from network import Net, load_radar  # noqa: E402

HERE = os.path.dirname(__file__)
ROOT = os.path.join(HERE, "..", "..")
RADAR = os.path.join(ROOT, "public", "assets", "maps", "bucharest", "bucharest_radar.json")
OUT = os.path.join(ROOT, "assets", "maps", "bucharest", "bucharest_race_route.json")

# hand-picked control points (world x, z), clockwise; snapped to the nearest main road node
CTRL = [
    (-600, 400),   # start/finish: west boulevard, heading north
    (-600, -500),  # north-west, at the river
    (-420, -688),  # north boulevard, heading east
    (-22, -706),
    (628, -863),   # north-east
    (1055, -436),  # east side, heading south
    (1055, 511),   # south-east
    (386, 864),    # south, heading west
    (-654, 771),   # south-west roundabout
]

WAYPOINT_STEP = 25.0      # m between route points
A_LAT = 8.2               # m/s^2 lateral grip for the speed limit
A_BRAKE = 9.0             # m/s^2 braking for the backward smoothing
V_MIN = 8.0               # m/s floor (~30 km/h hairpins)
V_MAX = 44.0              # m/s cap (~160 km/h)


def dedupe(pts):
    out = []
    for p in pts:
        if not out or math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) > 0.8:
            out.append(p)
    if len(out) > 2 and math.hypot(out[0][0] - out[-1][0], out[0][1] - out[-1][1]) < 2.0:
        out.pop()
    return out


def build_loop(net: Net):
    snaps = [net.nearest(x, z, max_cls=1) for x, z in CTRL]
    used: dict[tuple[int, int], float] = {}
    loop_nodes: list[int] = []
    for i in range(len(snaps)):
        a, b = snaps[i], snaps[(i + 1) % len(snaps)]
        if a == b:
            continue
        p = net.path(a, b, penalty=used)
        if p is None:
            raise SystemExit(f"no path for leg {i}: {CTRL[i]} -> {CTRL[(i + 1) % len(snaps)]}")
        # mark this leg's roads as used so later legs avoid them
        for k in range(len(p) - 1):
            used[(min(p[k], p[k + 1]), max(p[k], p[k + 1]))] = 12.0
        loop_nodes.extend(p[:-1] if i < len(snaps) - 1 else p)
    return net.polyline(loop_nodes)


def resample(pts, step=WAYPOINT_STEP):
    """Uniform arc-length waypoints on the closed polyline."""
    pts = dedupe(pts)
    n = len(pts)
    segs = []
    total = 0.0
    for i in range(n):
        ax, az = pts[i]
        bx, bz = pts[(i + 1) % n]
        d = math.hypot(bx - ax, bz - az)
        segs.append(d)
        total += d
    out = []
    s = 0.0
    si = 0
    acc = 0.0
    while s < total:
        while acc + segs[si] < s and si < n - 1:
            acc += segs[si]
            si += 1
        t = (s - acc) / segs[si] if segs[si] > 1e-6 else 0.0
        ax, az = pts[si]
        bx, bz = pts[(si + 1) % n]
        out.append((ax + (bx - ax) * t, az + (bz - az) * t))
        s += step
    return out, total


def curvature_limit(pts):
    """Speed limit per waypoint from the turn angle over neighbouring points."""
    n = len(pts)
    lim = []
    for i in range(n):
        ax, az = pts[(i - 1) % n]
        bx, bz = pts[i]
        cx, cz = pts[(i + 1) % n]
        a1 = math.atan2(bz - az, bx - ax)
        a2 = math.atan2(cz - az, cx - ax)
        da = abs((a2 - a1 + math.pi) % (2 * math.pi) - math.pi)
        chord = math.hypot(cx - ax, cz - az)
        kappa = 2 * math.sin(da / 2) / max(chord, 1.0) * 2  # ×2: corners tighten between samples
        v = math.sqrt(A_LAT / max(kappa, 1e-4))
        lim.append(max(V_MIN, min(V_MAX, v)))
    # forward accel limit (cars cannot gain more than ~4 m/s^2 over a straight)
    for _ in range(3):
        for i in range(n):
            j = (i + 1) % n
            d = math.hypot(pts[j][0] - pts[i][0], pts[j][1] - pts[i][1])
            lim[j] = min(lim[j], math.sqrt(lim[i] ** 2 + 2 * 4.0 * d))
    # backward braking limit
    for _ in range(3):
        for i in reversed(range(n)):
            j = (i - 1) % n
            d = math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1])
            lim[j] = min(lim[j], math.sqrt(lim[i] ** 2 + 2 * A_BRAKE * d))
    return [round(v * 10) / 10 for v in lim]


def road_widths(radar, wps):
    """Width (m) of the nearest main road at each waypoint: lets the AI spread across the road."""
    segs = []
    for w, cls, pts in radar["roads"]:
        if cls > 1 or w < 5.5:
            continue
        for k in range(0, len(pts) - 2, 2):
            segs.append((pts[k], pts[k + 1], pts[k + 2], pts[k + 3], w))
    out = []
    for x, z in wps:
        best, bw = 1e18, 7.0
        for ax, az, bx, bz, w in segs:
            if max(ax, bx) < x - 30 or min(ax, bx) > x + 30 or max(az, bz) < z - 30 or min(az, bz) > z + 30:
                continue
            dx, dz = bx - ax, bz - az
            L = dx * dx + dz * dz
            t = 0.0 if L < 1e-9 else max(0.0, min(1.0, ((x - ax) * dx + (z - az) * dz) / L))
            d = (ax + dx * t - x) ** 2 + (az + dz * t - z) ** 2
            if d < best:
                best, bw = d, w
        out.append(round(bw, 1))
    return out


def render(pts, wps, path):
    radar = load_radar(RADAR)
    b = radar["bounds"]
    S = 1.4
    W = int((b[2] - b[0]) * S) + 1
    H = int((b[3] - b[1]) * S) + 1
    img = Image.new("RGB", (W, H), (26, 29, 27))
    dr = ImageDraw.Draw(img)
    wp = lambda x, z: ((x - b[0]) * S, (z - b[1]) * S)  # noqa: E731
    for poly in radar.get("water", []):
        dr.polygon([wp(poly[k], poly[k + 1]) for k in range(0, len(poly), 2)], fill=(46, 70, 96))
    for w, _c, rpts in radar["roads"]:
        px = [wp(rpts[k], rpts[k + 1]) for k in range(0, len(rpts), 2)]
        if len(px) > 1:
            dr.line(px, fill=(120, 124, 122), width=max(1, round(w * S)))
    dr.line([wp(*p) for p in pts], fill=(240, 190, 40), width=7)
    for (x, z), v in zip(wps, [0] * len(wps)):
        dr.ellipse([wp(x, z)[0] - 3, wp(x, z)[1] - 3, wp(x, z)[0] + 3, wp(x, z)[1] + 3], fill=(255, 70, 60))
    if pts:
        x0, z0 = wp(*pts[0])
        dr.ellipse([x0 - 9, z0 - 9, x0 + 9, z0 + 9], outline=(80, 255, 120), width=3)
    img.resize((W // 3, H // 3), Image.LANCZOS).save(path)


def main():
    radar = load_radar(RADAR)
    net = Net(radar, min_width=5.5)
    print(f"graph: {len(net.pos)} nodes, {sum(len(a) for a in net.adj) // 2} edges")
    pts = build_loop(net)
    wps, total = resample(pts)
    lim = curvature_limit(wps)
    print(f"raw loop: {len(pts)} pts, resampled to {len(wps)} wps, length {total:.0f} m")
    if total < 2000 or total > 6000:
        print(f"WARNING: length {total:.0f} m outside 2–6 km target")
    render(pts, wps, os.path.join(HERE, "route_check.png"))
    widths = road_widths(radar, wps)
    data = {
        "map": "bucharest",
        "laps": 3,
        "length": round(total),
        "points": [[round(x, 2), round(z, 2), v, w] for (x, z), v, w in zip(wps, lim, widths)],
    }
    json.dump(data, open(OUT, "w"), separators=(",", ":"))
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
