"""Topology checks: likely gaps in the walking network and approaches to places (no database for
the unit part; the API part uses the pilot zone loaded by the test fixtures)."""

from shapely.geometry import box

from app.services.geo import LocalProjection
from app.services.routing import PedestrianGraph, SegmentInput
from app.services.topology import approach_checks, find_gaps, gap_summary

CENTER = (69.37, 53.28)
P = LocalProjection(*CENTER)


def ll(x: float, y: float) -> tuple[float, float]:
    return P.to_lonlat(x, y)


def seg(i, *pts, kind="footway"):
    return SegmentInput(i, kind, [ll(*p) for p in pts])


def pier_like_network():
    """A long U: the west path (1) ends 10 m from the east path (3), but walking between their ends
    takes the whole loop (≈ 1 km). Segment 4 is an island 8 m from path 3 with no connection at all.
    Segment 5 is a short spur whose end is 12 m from path 1 but only ~26 m away along the network.
    Segment 6 is drawn up to the middle of path 1 without a shared node: a classic OSM T-junction error."""
    return PedestrianGraph(
        [
            seg(1, (0, 0), (0, 300), (0, 400)),
            seg(2, (0, 400), (220, 400), (220, 0)),
            seg(3, (220, 0), (10, 0)),  # ends 10 m east of path 1's southern end: a gap
            seg(4, (228, 100), (228, 160)),  # island next to the east side of the loop
            seg(5, (0, 300), (12, 290)),  # spur near path 1: not a gap
            seg(6, (-40, 350), (0, 350)),  # touches path 1 between its nodes: a gap of 0 m
        ],
        CENTER,
    )


def test_gap_detector_finds_missing_junction_and_island_but_not_short_spur():
    g = pier_like_network()
    gaps = find_gaps(g, ref_of=lambda i: f"way/{i}")
    pairs = {tuple(sorted((x["dead_end"]["ref"], x["near"]["ref"]))): x for x in gaps}
    loop_gap = pairs[("way/1", "way/3")]
    assert loop_gap["kind"] == "detour" and loop_gap["probable_missing_junction"]
    assert 9 <= loop_gap["gap_m"] <= 11 and loop_gap["walk_m"] > 800
    island = next(x for x in gaps if "way/4" in (x["dead_end"]["ref"], x["near"]["ref"]))
    assert island["kind"] == "not_connected" and island["walk_m"] is None
    assert not any("way/5" in (x["dead_end"]["ref"], x["near"]["ref"]) for x in gaps)
    t_junction = pairs[("way/1", "way/6")]
    assert t_junction["gap_m"] == 0 and t_junction["kind"] == "not_connected"
    # Not-connected gaps are listed first.
    assert gaps[0]["kind"] == "not_connected"
    s = gap_summary(gaps)
    assert s["total"] == len(gaps) and s["not_connected"] >= 1 and s["probable_missing_junction"] >= 1


def test_dead_ends_cut_by_the_zone_boundary_are_not_gaps():
    g = pier_like_network()
    # The zone ends 5 m south of y=0: both ends of the loop gap lie on the zone edge -> skipped.
    zone = box(*ll(-50, -5), *ll(300, 500))
    gaps = find_gaps(g, boundary=zone, ref_of=lambda i: f"way/{i}")
    assert not any({x["dead_end"]["ref"], x["near"]["ref"]} == {"way/1", "way/3"} for x in gaps)


def test_approach_checks_count_near_far_and_unreachable_places():
    g = pier_like_network()
    places = [
        ("entrance", "у дорожки", *ll(5, 200)),  # 5 m from path 1
        ("entrance", "во дворе", *ll(25, 200)),  # 25 m
        ("entrance", "далеко", *ll(110, 200)),  # 110 m from any edge
    ]
    r = approach_checks(g, places)["entrance"]
    assert (r["total"], r["near"], r["far"], r["unreachable"]) == (3, 1, 1, 1)
    assert r["worst"][0]["name"] == "далеко" and r["worst"][0]["distance_m"] is None


def test_map_status_reports_topology_and_the_pier_gap(client, admin_h):
    s = client.get("/admin/map/status", headers=admin_h).json()
    topo = s["network"]["topology"]
    assert topo["gaps"]["total"] > 0
    # The pier gap found earlier by the detour check (OSM way/1131541986) is detected automatically.
    assert any("1131541986" in str(g) for g in topo["gaps"]["top"]) or any(
        "Береговая" in str(g) for g in topo["gaps"]["top"]
    )
    assert topo["approaches"]["bus_stop"]["total"] > 0
    assert topo["approaches"]["bus_stop"]["near"] == topo["approaches"]["bus_stop"]["total"]


def test_map_checked_beacon_is_a_site_not_a_transmitter(client, admin_h):
    r = client.post(
        "/admin/beacons",
        headers=admin_h,
        json={
            "type": "ibeacon",
            "name": "Место у причала (проверено по карте)",
            "geometry": {"type": "Point", "coordinates": [69.37935, 53.29845]},  # embankment footway
            "attributes": {"installation_status": "map_checked", "purpose": "landmark"},
        },
    )
    assert r.status_code == 201, r.text
    bid = r.json()["properties"]["id"]
    stats = client.get("/admin/beacons/stats", headers=admin_h).json()
    assert stats["map_checked"] >= 1
    assert stats["physical_total"] == stats["installed"] + stats["verified"]
    # A reviewed site is never shipped to phones as a beacon to listen for.
    bundle = client.get("/sync/bundle").json()
    assert not any(
        f["properties"].get("installation_status") == "map_checked" for f in bundle["layers"]["beacons"]["features"]
    )
    client.delete(f"/admin/beacons/{bid}", headers=admin_h)
