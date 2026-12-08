"""Coverage boundary (v3: v2 + city centre + «Болашак сарайы»), map status and the beacon registry."""

import io
import json

from app.core.config import get_settings

PLAN = json.loads(
    (get_settings().data_dir / "regions" / "kokshetau-pilot" / "beacon_plan.geojson").read_text(encoding="utf-8")
)
PLANNED_SITES = len(PLAN["features"])
# «Болашак сарайы» (OSM relation/19054543), venue of AQMOLA POWER — inside v3 only.
BOLASHAK = {"lat": 53.3130, "lon": 69.3813}

# A point on the embankment footway "Жагалау" (OSM way/1554475184) — inside v2, outside v1.
ZHAGALAU = {"lat": 53.29845, "lon": 69.37935}
# Inside the v2 bounding rectangle but outside the coverage polygon (lake water / not covered).
OUTSIDE_POLYGON = {"lat": 53.3005, "lon": 69.3620}


def test_map_status_separates_map_and_verified_objects(client, admin_h):
    s = client.get("/admin/map/status", headers=admin_h)
    assert s.status_code == 200, s.text
    s = s.json()
    cov = s["coverage"]
    assert cov["boundary_kind"] == "polygon" and cov["boundary"]["type"] in ("Polygon", "MultiPolygon")
    assert cov["previous"]["area"]["km2"] < cov["area"]["km2"]
    assert cov["land_area"]["m2"] < cov["area"]["m2"] and "embankment" in cov["zones"]
    assert s["map_objects"]["buildings"] > 1000 and s["map_objects"]["bus_stops"] > 0
    b = s["beacons"]
    assert b["planned"] == PLANNED_SITES and b["virtual_demo"] == 5
    assert PLANNED_SITES > 30  # the 30 v2 sites are kept, v3 adds sites in the centre and at Bolashak
    # Physical beacons are only installed + verified; planned/virtual are never added to that figure.
    assert b["physical_total"] == b["installed"] + b["verified"]
    assert s["verified_accessibility"]["territory_share"] is None
    assert 0 < s["network"]["with_osm_accessibility_tags_share"] < 1
    assert s["network"]["connectivity"]["main_component_share"] > 0.9
    assert client.get("/admin/map/status", headers={}).status_code == 401


def test_verifying_an_object_is_counted_separately(client, admin_h):
    before = client.get("/admin/map/status", headers=admin_h).json()["verified_accessibility"]["by_layer"][
        "street_features"
    ]
    f = client.post(
        "/admin/street_features",
        headers=admin_h,
        json={
            "type": "railing",
            "name": "Ограждение у воды (проверено)",
            "geometry": {"type": "Point", "coordinates": [ZHAGALAU["lon"], ZHAGALAU["lat"]]},
            "verified": True,
        },
    )
    assert f.status_code == 201, f.text
    assert f.json()["properties"]["last_verified_at"]
    after = client.get("/admin/map/status", headers=admin_h).json()["verified_accessibility"]["by_layer"][
        "street_features"
    ]
    assert after == before + 1
    fid = f.json()["properties"]["id"]
    un = client.put(f"/admin/street_features/{fid}", headers=admin_h, json={"verified": False}).json()
    assert un["properties"]["last_verified_at"] is None
    client.delete(f"/admin/street_features/{fid}", headers=admin_h)


def test_routes_work_on_the_embankment(client, university_poi_id):
    r = client.post(
        "/routes/calculate", json={"start": ZHAGALAU, "destination": {"poi_id": university_poi_id}, "save": False}
    )
    assert r.status_code == 200, r.text
    assert 1500 < r.json()["distance_m"] < 3500
    out = client.post(
        "/routes/calculate",
        json={"start": OUTSIDE_POLYGON, "destination": {"poi_id": university_poi_id}, "save": False},
    )
    assert out.status_code == 422 and out.json()["error"]["code"] == "out_of_coverage"
    w = client.get("/map/where", params=ZHAGALAU).json()
    assert w["in_coverage"] is True
    assert client.get("/map/where", params=OUTSIDE_POLYGON).json()["in_coverage"] is False


def test_bundle_has_boundary_and_no_planned_beacons(client):
    b = client.get("/sync/bundle").json()
    assert b["region"]["boundary"]["type"] in ("Polygon", "MultiPolygon")
    assert b["region"]["dataset_version"].startswith("v3")
    statuses = {f["properties"]["installation_status"] for f in b["layers"]["beacons"]["features"]}
    assert "planned" not in statuses and "virtual_demo" in statuses
    assert "coverage" not in b["region"]["config"]
    public = client.get("/map/beacons").json()["features"]
    assert all(f["properties"]["installation_status"] != "planned" for f in public)
    planned = client.get("/map/beacons", params={"include_planned": True}).json()["features"]
    assert sum(1 for f in planned if f["properties"]["installation_status"] == "planned") == PLANNED_SITES


CSV_OK = """name,beacon_type,latitude,longitude,uuid,major,minor,installation_status,last_verified_at,source,confidence,description,associated_entrance,purpose
Вход на набережную (тест),ibeacon,53.29845,69.37935,E2C56DB5-DFFB-48D2-B060-D0F5A71096E0,500,1,installed,,field-test,0.8,Установлен на столбе,,embankment
Остановка (план),ibeacon,53.2825673,69.3769255,,,,planned,,plan,,,,stop
"""
CSV_BAD = """name;latitude;longitude;uuid;major;minor;installation_status;last_verified_at
Без UUID;53.2846;69.3754;;;;installed;
Проверенный без даты;53.2846;69.3754;E2C56DB5-DFFB-48D2-B060-D0F5A71096E0;500;9;verified;
Вне зоны;53.25;69.30;;;;planned;
"""


def _upload(client, h, text, name, dry):
    return client.post(
        "/admin/beacons/import",
        headers=h,
        files={"file": (name, io.BytesIO(text.encode("utf-8")), "text/csv")},
        data={"dry_run": "true" if dry else "false"},
    ).json()


def test_beacon_csv_import_is_validated_and_all_or_nothing(client, admin_h):
    bad = _upload(client, admin_h, CSV_BAD, "bad.csv", dry=False)
    assert bad["ok"] is False and bad["created"] == 0 and len(bad["errors"]) == 3
    msgs = " ".join(m for e in bad["errors"] for m in e["messages"])
    assert "обязательны uuid" in msgs and "last_verified_at" in msgs and "вне зоны покрытия" in msgs
    dry = _upload(client, admin_h, CSV_OK, "ok.csv", dry=True)
    assert dry["ok"] and dry["valid"] == 2 and dry["created"] == 0
    stats0 = client.get("/admin/beacons/stats", headers=admin_h).json()
    done = _upload(client, admin_h, CSV_OK, "ok.csv", dry=False)
    assert done["created"] == 2
    stats = client.get("/admin/beacons/stats", headers=admin_h).json()
    assert stats["installed"] == stats0["installed"] + 1 and stats["planned"] == stats0["planned"] + 1
    # duplicates are rejected on re-import
    again = _upload(client, admin_h, CSV_OK, "ok.csv", dry=True)
    assert not again["ok"] and "уже есть в реестре" in " ".join(again["errors"][0]["messages"])
    csv_out = client.get("/admin/beacons/registry.csv", headers=admin_h)
    assert csv_out.status_code == 200 and "Вход на набережную (тест)" in csv_out.text
    reg = client.get("/admin/beacons/registry", headers=admin_h, params={"status": "installed"}).json()
    for b in reg:
        if b["source"] == "field-test":
            client.delete(f"/admin/beacons/{b['id']}", headers=admin_h)
    for b in client.get("/admin/beacons/registry", headers=admin_h, params={"status": "planned"}).json():
        if b["source"] == "plan" and b["name"] == "Остановка (план)":
            client.delete(f"/admin/beacons/{b['id']}", headers=admin_h)


def test_geojson_import_and_virtual_beacons_are_demo(client, admin_h):
    gj = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [69.3725, 53.2840]},
                "properties": {"name": "Виртуальный ориентир (тест)", "installation_status": "virtual_demo"},
            }
        ],
    }
    import json

    res = client.post(
        "/admin/beacons/import",
        headers=admin_h,
        files={"file": ("b.geojson", io.BytesIO(json.dumps(gj).encode()), "application/geo+json")},
        data={"dry_run": "false"},
    ).json()
    assert res["created"] == 1
    row = [
        b
        for b in client.get("/admin/beacons/registry", headers=admin_h, params={"status": "virtual_demo"}).json()
        if b["name"] == "Виртуальный ориентир (тест)"
    ][0]
    assert row["is_demo"] is True and row["beacon_type"] == "virtual" and row["uuid"] is None
    client.delete(f"/admin/beacons/{row['id']}", headers=admin_h)


def test_planned_beacon_needs_no_uuid_but_installed_does(client, admin_h):
    ok = client.post(
        "/admin/beacons",
        headers=admin_h,
        json={
            "type": "planned_site",
            "name": "План",
            "geometry": {"type": "Point", "coordinates": [69.3706, 53.2834]},
            "attributes": {"installation_status": "planned"},
        },
    )
    assert ok.status_code == 201 and ok.json()["properties"]["uuid"] is None
    bid = ok.json()["properties"]["id"]
    up = client.put(f"/admin/beacons/{bid}", headers=admin_h, json={"attributes": {"installation_status": "installed"}})
    assert up.status_code == 422
    client.delete(f"/admin/beacons/{bid}", headers=admin_h)


def test_v3_is_four_square_kilometres_and_keeps_v2_for_rollback(client, admin_h):
    cov = client.get("/admin/map/status", headers=admin_h).json()["coverage"]
    assert abs(cov["area"]["km2"] - 4.0) < 0.005
    assert abs(cov["previous"]["area"]["km2"] - 2.4135) < 0.001
    assert cov["previous"]["dataset_version"].startswith("v2")
    root = get_settings().data_dir / "regions" / "kokshetau-pilot" / "versions"
    assert (root / "v2" / "region.json").exists() and (root / "v2" / "boundary.geojson").exists()


def test_bolashak_palace_is_covered_findable_and_reachable(client, university_poi_id):
    w = client.get("/map/where", params=BOLASHAK).json()
    assert w["in_coverage"] is True
    found = client.get("/map/search", params={"q": "Болашак", **BOLASHAK}).json()
    palace = next(p for p in found if p["category"] == "community_centre")
    assert "Болашак" in palace["name"]
    # The first planned beacon site of the new area is the palace door (to be found on site).
    assert any("Болашак" in f["properties"]["name"] for f in PLAN["features"][30:32])
    r = client.post(
        "/routes/calculate", json={"start": BOLASHAK, "destination": {"poi_id": university_poi_id}, "save": False}
    )
    assert r.status_code == 200, r.text
    assert 3000 < r.json()["distance_m"] < 5000


def test_public_service_centres_are_searchable_as_tson(client):
    found = client.get("/map/search", params={"q": "ЦОН", "lat": 53.2857, "lon": 69.3829}).json()
    names = [p["name"] for p in found if p["category"] == "public_service"]
    assert any("№1" in n for n in names) and any("№2" in n for n in names)
