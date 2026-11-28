"""Road network from the map's radar JSON, for building race routes.

The radar JSON (public/assets/maps/<map>/<map>_radar.json) is produced by
tools/maps/bl_build_osm.py from the same OSM road list as the 3D map, so a
polyline that runs along a radar centreline runs on real asphalt.

Format: {"bounds": [x0, z0, x1, z1], "roads": [[width m, class 0..3, [x,z,...]]], ...}
class 0 = motorway/primary, 1 = secondary/tertiary(+link), 2 = minor, 3 = service/pedestrian.
"""
from __future__ import annotations

import heapq
import json
import math


def load_radar(path: str) -> dict:
    return json.load(open(path))


class Net:
    def __init__(self, radar: dict, min_width: float = 5.0):
        self.roads = [r for r in radar["roads"] if r[0] >= min_width]
        self.bounds = radar["bounds"]
        self.pos: list[tuple[float, float]] = []  # node -> (x, z)
        self.adj: list[list[tuple[int, float, int, int]]] = []  # node -> [(nbr, dist, class, road_idx)]
        self._index: dict[tuple[int, int], int] = {}
        self._cell = 4.0  # merge radius for junction vertices
        self._build()

    def _node(self, x: float, z: float) -> int:
        key = (round(x / self._cell), round(z / self._cell))
        for dx in (-1, 0, 1):
            for dz in (-1, 0, 1):
                i = self._index.get((key[0] + dx, key[1] + dz))
                if i is not None:
                    px, pz = self.pos[i]
                    if (px - x) ** 2 + (pz - z) ** 2 <= self._cell * self._cell:
                        return i
        i = len(self.pos)
        self.pos.append((x, z))
        self.adj.append([])
        self._index[key] = i
        return i

    def _build(self) -> None:
        CLS_MULT = {0: 1.0, 1: 1.0, 2: 1.7, 3: 4.0}
        for ri, (w, cls, pts) in enumerate(self.roads):
            prev = None
            for k in range(0, len(pts) - 1, 2):
                n = self._node(pts[k], pts[k + 1])
                if prev is not None and n != prev:
                    ax, az = self.pos[prev]
                    bx, bz = self.pos[n]
                    d = math.hypot(bx - ax, bz - az) * CLS_MULT.get(cls, 2.0)
                    self.adj[prev].append((n, d, cls, ri))
                    self.adj[n].append((prev, d, cls, ri))
                prev = n

    def nearest(self, x: float, z: float, max_cls: int | None = None) -> int:
        best, bd = -1, float("inf")
        for i, (px, pz) in enumerate(self.pos):
            if max_cls is not None and self._node_max_cls(i) > max_cls:
                continue
            d = (px - x) ** 2 + (pz - z) ** 2
            if d < bd:
                best, bd = i, d
        return best

    def _node_max_cls(self, i: int) -> int:
        c = getattr(self, "_nm", None)
        if c is None:
            c = self._nm = [9] * len(self.pos)
            for n in range(len(self.adj)):
                for nbr, _d, cls, _ri in self.adj[n]:
                    c[n] = min(c[n], cls)
        return c[i]

    def path(self, a: int, b: int, penalty: dict[int, float] | None = None) -> list[int] | None:
        """Dijkstra node path a..b; penalty maps an edge (lo node, hi node) -> extra cost multiplier."""
        n = len(self.pos)
        dist = [float("inf")] * n
        prev = [-1] * n
        dist[a] = 0.0
        pq = [(0.0, a)]
        while pq:
            d, u = heapq.heappop(pq)
            if u == b:
                break
            if d > dist[u]:
                continue
            for v, w, _cls, ri in self.adj[u]:
                mul = penalty.get((min(u, v), max(u, v)), 1.0) if penalty else 1.0
                nd = d + w * mul
                if nd < dist[v]:
                    dist[v] = nd
                    prev[v] = u
                    heapq.heappush(pq, (nd, v))
        if dist[b] == float("inf"):
            return None
        out = [b]
        while out[-1] != a:
            out.append(prev[out[-1]])
        out.reverse()
        return out

    def polyline(self, nodes: list[int]) -> list[tuple[float, float]]:
        return [self.pos[i] for i in nodes]

    def length(self, nodes: list[int]) -> float:
        L = 0.0
        for i in range(len(nodes) - 1):
            ax, az = self.pos[nodes[i]]
            bx, bz = self.pos[nodes[i + 1]]
            L += math.hypot(bx - ax, bz - az)
        return L

    def road_at(self, a: int, b: int) -> tuple[float, int]:
        """(length, class) of the direct edge a->b; class 9 when not connected."""
        ax, az = self.pos[a]
        bx, bz = self.pos[b]
        d = math.hypot(bx - ax, bz - az)
        for nbr, _w, cls, _ri in self.adj[a]:
            if nbr == b:
                return d, cls
        return d, 9
