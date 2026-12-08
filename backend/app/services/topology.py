"""Topology checks of the pedestrian network: likely gaps and how well important places connect.

A *gap* is a dead end of the walking network that comes within a few metres of another part of the
network but is far from it along the network (or not connected at all). In OpenStreetMap this is
usually a missing junction (a footway drawn up to a kerb or a pier without a shared node). It can
also be a real barrier — a fence, a kerb, water — so gaps are only *reported* for a check on site;
they are never joined automatically.
"""

from __future__ import annotations

import heapq
import math
from collections.abc import Callable, Iterable
from typing import Any

from shapely.geometry import Point
from shapely.geometry.base import BaseGeometry

from app.services.routing import PedestrianGraph, RoutingError

NodeKey = Any


def network_distances(graph: PedestrianGraph, source: NodeKey, cutoff: float) -> dict[NodeKey, float]:
    """Shortest walking distance (m) from one node to every node closer than ``cutoff``."""
    dist: dict[NodeKey, float] = {source: 0.0}
    heap: list[tuple[float, int, NodeKey]] = [(0.0, 0, source)]
    tie = 1
    while heap:
        d, _, n = heapq.heappop(heap)
        if d > dist.get(n, math.inf):
            continue
        for ei in graph.adj[n]:
            e = graph.edges[ei]
            m = e.v if e.u == n else e.u
            nd = d + e.length
            if nd <= cutoff and nd < dist.get(m, math.inf):
                dist[m] = nd
                heapq.heappush(heap, (nd, tie, m))
                tie += 1
    return dist


PROBABLE_JUNCTION_M = 15.0  # closer than this a missing shared node is the most likely explanation
REPORT_WALK_CUTOFF_M = 5000.0


def find_gaps(
    graph: PedestrianGraph,
    *,
    max_gap_m: float = 60.0,
    min_detour_m: float = 200.0,
    detour_factor: float = 8.0,
    boundary: BaseGeometry | None = None,
    edge_margin_m: float = 30.0,
    ref_of: Callable[[int], str | None] | None = None,
) -> list[dict[str, Any]]:
    """Dead ends that are within ``max_gap_m`` of another edge but more than
    ``max(min_detour_m, detour_factor × gap)`` away from it along the network.

    Dead ends outside the coverage polygon or closer than ``edge_margin_m`` to its edge are skipped:
    there the network is cut by the zone boundary, not broken. Not-connected gaps come first, then
    the ones whose missing link would save the most walking."""
    cutoff = max(min_detour_m, detour_factor * max_gap_m) + 1.0
    zone = graph.proj.geom_to_m(boundary) if boundary is not None else None
    zone_edge = (
        zone.exterior
        if zone is not None and zone.geom_type == "Polygon"
        else (zone.boundary if zone is not None else None)
    )
    best: dict[tuple[int, int], dict[str, Any]] = {}
    for node, (lon, lat) in graph.nodes.items():
        if graph.degree(node) != 1:
            continue
        own_edge = graph.edges[graph.adj[node][0]]
        p = Point(graph.proj.to_xy(lon, lat))
        if zone is not None and (not zone.contains(p) or zone_edge.distance(p) < edge_margin_m):
            continue
        near = []
        for idx in graph.tree.query(p.buffer(max_gap_m), predicate="intersects"):
            idx = int(idx)
            if idx == own_edge.idx:
                continue
            d = graph.edge_geoms_m[idx].distance(p)
            if d <= max_gap_m:
                near.append((d, idx))
        if not near:
            continue
        dist = network_distances(graph, node, cutoff)
        for gap, idx in sorted(near):
            e = graph.edges[idx]
            g = graph.edge_geoms_m[idx]
            t = g.project(p) / g.length if g.length else 0.0
            walk = min(dist.get(e.u, math.inf) + t * e.length, dist.get(e.v, math.inf) + (1 - t) * e.length)
            if walk <= max(min_detour_m, detour_factor * gap):
                continue  # a short way round exists: not a gap
            pair = tuple(sorted((own_edge.segment.id, e.segment.id)))
            if pair in best and best[pair]["gap_m"] <= gap:
                break  # the other end of the same pair is closer
            connected = graph.component[node] == graph.component[e.u]
            if connected and not math.isfinite(walk):
                far = network_distances(graph, node, REPORT_WALK_CUTOFF_M)
                walk = min(far.get(e.u, math.inf) + t * e.length, far.get(e.v, math.inf) + (1 - t) * e.length)
            best[pair] = {
                "lon": round(lon, 6),
                "lat": round(lat, 6),
                "gap_m": round(gap, 1),
                # None: not connected, or longer than REPORT_WALK_CUTOFF_M along the network
                "walk_m": round(walk) if math.isfinite(walk) else None,
                "kind": "detour" if connected else "not_connected",
                "probable_missing_junction": gap <= PROBABLE_JUNCTION_M,
                "in_main_component": graph.component[node] == graph.main_component,
                "dead_end": {
                    "segment_id": own_edge.segment.id,
                    "type": own_edge.segment.kind,
                    "street": own_edge.segment.street_name,
                    "ref": ref_of(own_edge.segment.id) if ref_of else None,
                },
                "near": {
                    "segment_id": e.segment.id,
                    "type": e.segment.kind,
                    "street": e.segment.street_name,
                    "ref": ref_of(e.segment.id) if ref_of else None,
                },
            }
            break
    out = list(best.values())
    out.sort(key=lambda x: (x["kind"] != "not_connected", -(x["walk_m"] or 1e9) + x["gap_m"]))
    return out


def gap_summary(gaps: list[dict[str, Any]], top: int = 10) -> dict[str, Any]:
    return {
        "total": len(gaps),
        "not_connected": sum(1 for g in gaps if g["kind"] == "not_connected"),
        "detour": sum(1 for g in gaps if g["kind"] == "detour"),
        "probable_missing_junction": sum(1 for g in gaps if g["probable_missing_junction"]),
        "top": gaps[:top],
    }


def approach_checks(
    graph: PedestrianGraph,
    places: Iterable[tuple[str, str | None, float, float]],
    *,
    near_m: float = 15.0,
    far_m: float = 40.0,
) -> dict[str, dict[str, Any]]:
    """For each category of important places (entrances, stops, crossings…): how many can be
    reached from the main walking network within ``near_m`` / ``far_m`` metres (straight line from
    the place to the nearest usable edge). Places farther than ``far_m`` cannot be a route goal
    without a long final walk over unmapped ground."""
    res: dict[str, dict[str, Any]] = {}
    for category, name, lon, lat in places:
        r = res.setdefault(category, {"total": 0, "near": 0, "far": 0, "unreachable": 0, "worst": []})
        r["total"] += 1
        try:
            _, _, _, d = graph.snap(lon, lat, set(), max_dist=far_m, avoid_roads=False)
        except RoutingError:
            r["unreachable"] += 1
            r["worst"].append({"name": name, "lon": round(lon, 6), "lat": round(lat, 6), "distance_m": None})
            continue
        if d <= near_m:
            r["near"] += 1
        else:
            r["far"] += 1
            r["worst"].append({"name": name, "lon": round(lon, 6), "lat": round(lat, 6), "distance_m": round(d, 1)})
    for r in res.values():
        r["worst"] = sorted(r["worst"], key=lambda w: -(w["distance_m"] or 1e9))[:5]
        r["near_share"] = round(r["near"] / r["total"], 4) if r["total"] else None
    return res
