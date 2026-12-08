"""SLUH safety router.

Pedestrian graph built from the region's walkable network (OSM sidewalks, crossings, stairs,
roads) plus a safety layer: known obstacles, danger zones and safe zones re-weight or block edges
at query time, so a newly reported barrier changes routes immediately without rebuilding the graph.

The same algorithm is mirrored in the mobile app (mobile/src/routing) for offline navigation.
"""

from __future__ import annotations

import heapq
import itertools
import math
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any

from shapely.geometry import LineString, Point
from shapely.geometry.base import BaseGeometry
from shapely.strtree import STRtree

from app.services import safety_model as sm
from app.services.geo import LocalProjection, haversine_m

NodeKey = tuple[float, float] | str


class RoutingError(Exception):
    """Raised with a user-facing code when no route can be produced."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class SegmentInput:
    id: int
    kind: str
    coords: list[tuple[float, float]]
    street_name: str | None = None
    has_traffic_signals: bool = False
    crossing_type: str | None = None


@dataclass
class HazardInput:
    key: str  # "obstacle:12", "danger_zone:3", "safe_zone:1"
    source: str  # obstacle | danger_zone | safe_zone
    type: str
    severity: str
    geom: BaseGeometry  # lon/lat
    warning_radius_m: float = 20.0
    blocks_passage: bool = False
    name: str | None = None
    description: str | None = None
    voice: dict[str, str | None] = field(default_factory=dict)
    is_demo: bool = False


@dataclass
class Edge:
    idx: int
    u: NodeKey
    v: NodeKey
    a: tuple[float, float]
    b: tuple[float, float]
    length: float
    segment: SegmentInput
    seg_length: float


@dataclass
class Piece:
    """A traversed (possibly partial) edge in walking direction."""

    edge_idx: int | None
    start: tuple[float, float]
    end: tuple[float, float]
    length: float
    kind: str
    street_name: str | None
    segment_id: int | None
    has_traffic_signals: bool = False
    crossing_type: str | None = None
    node_at_end: NodeKey | None = None


@dataclass
class RoutePlan:
    pieces: list[Piece]
    length_m: float
    cost: float
    risk: float = 0.0
    start_snap_m: float = 0.0
    end_snap_m: float = 0.0

    @property
    def coords(self) -> list[tuple[float, float]]:
        if not self.pieces:
            return []
        pts = [self.pieces[0].start]
        for p in self.pieces:
            if p.end != pts[-1]:
                pts.append(p.end)
        return pts


@dataclass
class EdgeWeights:
    cost: list[float]
    blocked: set[int]
    hits: dict[int, list[HazardInput]]


def _key(c: tuple[float, float]) -> tuple[float, float]:
    return (round(c[0], 7), round(c[1], 7))


class PedestrianGraph:
    def __init__(self, segments: list[SegmentInput], center: tuple[float, float]):
        self.proj = LocalProjection(*center)
        self.nodes: dict[NodeKey, tuple[float, float]] = {}
        self.edges: list[Edge] = []
        self.adj: dict[NodeKey, list[int]] = defaultdict(list)
        self.segments = {s.id: s for s in segments}
        for seg in segments:
            if len(seg.coords) < 2:
                continue
            seg_len = sum(haversine_m(*seg.coords[i], *seg.coords[i + 1]) for i in range(len(seg.coords) - 1))
            for a, b in itertools.pairwise(seg.coords):
                ka, kb = _key(a), _key(b)
                if ka == kb:
                    continue
                e = Edge(len(self.edges), ka, kb, a, b, haversine_m(*a, *b), seg, max(seg_len, 0.01))
                self.edges.append(e)
                self.nodes[ka] = a
                self.nodes[kb] = b
                self.adj[ka].append(e.idx)
                self.adj[kb].append(e.idx)
        if not self.edges:
            raise RoutingError("no_network", "В этой зоне нет данных о пешеходной сети")
        self.edge_geoms_m = [LineString([self.proj.to_xy(*e.a), self.proj.to_xy(*e.b)]) for e in self.edges]
        self.tree = STRtree(self.edge_geoms_m)
        self.component = self._components()
        sizes: dict[int, int] = defaultdict(int)
        for c in self.component.values():
            sizes[c] += 1
        self.main_component = max(sizes, key=sizes.get)

    def _components(self) -> dict[NodeKey, int]:
        """Connected components; OSM fragments (e.g. an isolated courtyard path) are not used for
        snapping so a start or goal never lands on an island with no way out."""
        comp: dict[NodeKey, int] = {}
        cid = 0
        for start in self.nodes:
            if start in comp:
                continue
            stack = [start]
            comp[start] = cid
            while stack:
                n = stack.pop()
                for ei in self.adj[n]:
                    e = self.edges[ei]
                    m = e.v if e.u == n else e.u
                    if m not in comp:
                        comp[m] = cid
                        stack.append(m)
            cid += 1
        return comp

    def degree(self, node: NodeKey) -> int:
        return len(self.adj.get(node, ()))

    # --- safety layer --------------------------------------------------------------------
    def base_cost(self, e: Edge) -> float:
        seg = e.segment
        share = e.length / e.seg_length
        cost = e.length * sm.KIND_FACTOR.get(seg.kind, 1.2) + sm.KIND_PENALTY.get(seg.kind, 0.0) * share
        if seg.kind == "crosswalk":
            cost += sm.crossing_penalty(seg.crossing_type, seg.has_traffic_signals) * share
        return cost

    def weights(self, hazards: list[HazardInput], profile: str = "safest") -> EdgeWeights:
        hits: dict[int, list[HazardInput]] = defaultdict(list)
        blocked: set[int] = set()
        if profile == "shortest":
            cost = [e.length for e in self.edges]
        else:
            cost = [self.base_cost(e) for e in self.edges]
        for h in hazards:
            gm = self.proj.geom_to_m(h.geom)
            is_area = gm.geom_type in ("Polygon", "MultiPolygon")
            query = gm.buffer(2.0) if is_area else gm.buffer(sm.OBSTACLE_INFLUENCE_M)
            for idx in self.tree.query(query, predicate="intersects"):
                idx = int(idx)
                hits[idx].append(h)
                blocks = h.source == "obstacle" and (h.blocks_passage or h.type in sm.BLOCKING_TYPES)
                if blocks:
                    blocked.add(idx)
                    continue
                if profile == "shortest":
                    continue
                e = self.edges[idx]
                if h.source == "obstacle":
                    cost[idx] = cost[idx] * sm.SEVERITY_FACTOR.get(h.severity, 1.0) + sm.SEVERITY_PENALTY.get(
                        h.severity, 0.0
                    )
                elif h.source == "danger_zone":
                    cost[idx] *= sm.DANGER_ZONE_FACTOR.get(h.severity, 1.5)
                elif h.source == "safe_zone":
                    cost[idx] = max(e.length * 0.8, cost[idx] * sm.SAFE_ZONE_FACTOR)
        return EdgeWeights(cost, blocked, hits)

    # --- snapping ----------------------------------------------------------------------------
    def snap(
        self, lon: float, lat: float, blocked: set[int], max_dist: float = 80.0, avoid_roads: bool = True
    ) -> tuple[Edge, tuple[float, float], float, float]:
        """Nearest usable edge. Sidewalks/footways are preferred over carriageways."""
        pt = Point(self.proj.to_xy(lon, lat))
        best: tuple[float, int, float, float] | None = None
        for idx in self.tree.query(pt.buffer(max_dist), predicate="intersects"):
            idx = int(idx)
            if idx in blocked or self.component[self.edges[idx].u] != self.main_component:
                continue
            g = self.edge_geoms_m[idx]
            d = g.distance(pt)
            kind = self.edges[idx].segment.kind
            score = d
            if avoid_roads and kind == "road_main":
                score += 25
            elif avoid_roads and kind.startswith("road_"):
                score += 8
            elif kind == "crosswalk":
                score += 6
            if best is None or score < best[0]:
                best = (score, idx, g.project(pt), d)
        if best is None:
            raise RoutingError("out_of_coverage", "Точка находится вне пилотной зоны или далеко от пешеходных путей")
        _, idx, along, dist = best
        e = self.edges[idx]
        t = 0.0 if e.length == 0 else min(1.0, max(0.0, along / self.edge_geoms_m[idx].length))
        snapped = (e.a[0] + (e.b[0] - e.a[0]) * t, e.a[1] + (e.b[1] - e.a[1]) * t)
        return e, snapped, t, dist

    # --- search --------------------------------------------------------------------------------
    def route(
        self,
        start: tuple[float, float],
        goal: tuple[float, float],
        hazards: list[HazardInput] | None = None,
        profile: str = "safest",
        weights: EdgeWeights | None = None,
    ) -> RoutePlan:
        hazards = hazards or []
        w = weights or self.weights(hazards, profile)
        se, s_pt, s_t, s_dist = self.snap(*start, w.blocked)
        te, t_pt, t_t, t_dist = self.snap(*goal, w.blocked)

        def piece(
            e: Edge, frm: tuple[float, float], to: tuple[float, float], length: float, end_node: NodeKey | None
        ) -> Piece:
            s = e.segment
            return Piece(
                e.idx, frm, to, length, s.kind, s.street_name, s.id, s.has_traffic_signals, s.crossing_type, end_node
            )

        # Virtual adjacency for the snapped start "S" and goal "T".
        extra: dict[NodeKey, list[tuple[NodeKey, float, Piece]]] = defaultdict(list)

        def unit_cost(e: Edge) -> float:
            return w.cost[e.idx] / e.length if e.length > 0 else 1.0

        for name, e, pt, t in (("S", se, s_pt, s_t), ("T", te, t_pt, t_t)):
            la, lb = e.length * t, e.length * (1 - t)
            uc = unit_cost(e)
            if name == "S":
                extra["S"].append((e.u, la * uc, piece(e, pt, e.a, la, e.u)))
                extra["S"].append((e.v, lb * uc, piece(e, pt, e.b, lb, e.v)))
            else:
                extra[e.u].append(("T", la * uc, piece(e, e.a, pt, la, "T")))
                extra[e.v].append(("T", lb * uc, piece(e, e.b, pt, lb, "T")))
        if se.idx == te.idx:
            d = abs(t_t - s_t) * se.length
            extra["S"].append(("T", d * unit_cost(se), piece(se, s_pt, t_pt, d, "T")))

        goal_xy = t_pt
        counter = itertools.count()
        open_heap: list[tuple[float, int, NodeKey]] = [(0.0, next(counter), "S")]
        g_score: dict[NodeKey, float] = {"S": 0.0}
        came: dict[NodeKey, tuple[NodeKey, Piece]] = {}
        closed: set[NodeKey] = set()

        def coord_of(n: NodeKey) -> tuple[float, float]:
            if n == "S":
                return s_pt
            if n == "T":
                return t_pt
            return self.nodes[n]

        while open_heap:
            _, _, node = heapq.heappop(open_heap)
            if node in closed:
                continue
            if node == "T":
                break
            closed.add(node)
            neighbours: list[tuple[NodeKey, float, Piece]] = list(extra.get(node, ()))
            if node not in ("S", "T"):
                for ei in self.adj[node]:
                    if ei in w.blocked:
                        continue
                    e = self.edges[ei]
                    if e.u == node:
                        neighbours.append((e.v, w.cost[ei], piece(e, e.a, e.b, e.length, e.v)))
                    else:
                        neighbours.append((e.u, w.cost[ei], piece(e, e.b, e.a, e.length, e.u)))
            for nbr, c, pc in neighbours:
                if nbr in closed:
                    continue
                ng = g_score[node] + c
                if ng < g_score.get(nbr, math.inf):
                    g_score[nbr] = ng
                    came[nbr] = (node, pc)
                    h = 0.8 * haversine_m(*coord_of(nbr), *goal_xy)
                    heapq.heappush(open_heap, (ng + h, next(counter), nbr))

        if "T" not in came:
            raise RoutingError("no_route", "Не удалось найти пешеходный маршрут с учётом известных препятствий")
        pieces: list[Piece] = []
        n: NodeKey = "T"
        while n != "S":
            prev, pc = came[n]
            pieces.append(pc)
            n = prev
        pieces.reverse()
        pieces = [p for p in pieces if p.length > 0.05]
        length = sum(p.length for p in pieces)
        plan = RoutePlan(pieces, length, g_score["T"], start_snap_m=s_dist, end_snap_m=t_dist)
        plan.risk = self.risk_of(plan, hazards)
        return plan

    def risk_of(self, plan: RoutePlan, hazards: list[HazardInput]) -> float:
        """Extra 'equivalent metres' of risk along a plan under the full safety model."""
        sw = self.weights(hazards, "safest")
        risk = 0.0
        for p in plan.pieces:
            if p.edge_idx is None:
                continue
            e = self.edges[p.edge_idx]
            frac = p.length / e.length if e.length else 0
            risk += max(0.0, sw.cost[e.idx] - e.length) * frac
            if e.idx in sw.blocked:
                risk += 10_000
        return round(risk, 1)


def plan_with_comparison(
    graph: PedestrianGraph, start: tuple[float, float], goal: tuple[float, float], hazards: list[HazardInput]
) -> dict[str, Any]:
    """Safety-weighted route plus the baseline a conventional navigator would give (pure shortest
    path, unaware of obstacles). The baseline's risk is evaluated with the same hazard data so the
    user can be told honestly how much longer the safer option is."""
    safest = graph.route(start, goal, hazards, "safest")
    try:
        baseline = graph.route(start, goal, [], "shortest")
        baseline.risk = graph.risk_of(baseline, hazards)
    except RoutingError:
        baseline = safest
    extra = safest.length_m - baseline.length_m
    chosen_safer = extra > 5 and safest.risk + 1 < baseline.risk
    return {
        "plan": safest,
        "shortest": baseline,
        "extra_m": round(max(0.0, extra), 1),
        "safer_alternative_chosen": chosen_safer,
    }
