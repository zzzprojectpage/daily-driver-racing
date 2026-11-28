"""Render the radar road network to a PNG so a human can pick route control points.

Usage: python3 tools/route/overview.py [out.png]
"""
from __future__ import annotations

import os
import sys

from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(__file__))
from network import load_radar  # noqa: E402

HERE = os.path.dirname(__file__)
RADAR = os.path.join(HERE, "..", "..", "public", "assets", "maps", "bucharest", "bucharest_radar.json")
SCALE = 1.4  # px per metre


def w2p(x: float, z: float, b) -> tuple[float, float]:
    return ((x - b[0]) * SCALE, (z - b[1]) * SCALE)


def main() -> None:
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "overview.png")
    radar = load_radar(RADAR)
    b = radar["bounds"]
    W = int((b[2] - b[0]) * SCALE) + 1
    H = int((b[3] - b[1]) * SCALE) + 1
    img = Image.new("RGB", (W, H), (30, 34, 32))
    dr = ImageDraw.Draw(img)
    # parks / water first
    for poly in radar.get("parks", []):
        dr.polygon([w2p(poly[k], poly[k + 1], b) for k in range(0, len(poly), 2)], fill=(52, 74, 46))
    for poly in radar.get("water", []):
        dr.polygon([w2p(poly[k], poly[k + 1], b) for k in range(0, len(poly), 2)], fill=(46, 70, 96))
    COL = {0: (235, 235, 235), 1: (200, 200, 200), 2: (140, 140, 140), 3: (90, 90, 90)}
    roads = sorted(radar["roads"], key=lambda r: r[1], reverse=True)
    for w, cls, pts in roads:
        px = [w2p(pts[k], pts[k + 1], b) for k in range(0, len(pts), 2)]
        if len(px) < 2:
            continue
        dr.line(px, fill=COL.get(cls, (120, 120, 120)), width=max(1, round(w * SCALE)))
    # world coordinate grid every 200 m, labelled
    for gx in range(int(b[0] // 200) * 200, int(b[2]) + 1, 200):
        x0, y0 = w2p(gx, b[1], b)
        x1, y1 = w2p(gx, b[3], b)
        dr.line([(x0, y0), (x1, y1)], fill=(70, 90, 120))
        dr.text((x0 + 2, 2), str(gx), fill=(150, 180, 220))
    for gz in range(int(b[1] // 200) * 200, int(b[3]) + 1, 200):
        x0, y0 = w2p(b[0], gz, b)
        x1, y1 = w2p(b[2], gz, b)
        dr.line([(x0, y0), (x1, y1)], fill=(70, 90, 120))
        dr.text((2, y0 + 1), str(gz), fill=(150, 180, 220))
    # origin cross
    ox, oy = w2p(0, 0, b)
    dr.line([(ox - 12, oy), (ox + 12, oy)], fill=(255, 80, 80))
    dr.line([(ox, oy - 12), (ox, oy + 12)], fill=(255, 80, 80))
    img.save(out)
    print(out, img.size)

    # a zoomed centre crop helps pick the start/finish boulevard
    crop = img.crop((max(0, int(ox - 700)), max(0, int(oy - 600)), min(W, int(ox + 700)), min(H, int(oy + 600))))
    c_out = out.replace("overview", "centre")
    crop.save(c_out)
    print(c_out, crop.size)


if __name__ == "__main__":
    main()
