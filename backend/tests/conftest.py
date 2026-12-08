"""Test fixtures. API tests run against a real PostGIS database (TEST_DATABASE_URL, default
postgresql+psycopg://sluh:sluh@localhost:5432/sluh_test) loaded with the Kokshetau pilot package."""

import os

TEST_DB = os.environ.get("TEST_DATABASE_URL", "postgresql+psycopg://sluh:sluh@localhost:5432/sluh_test")
os.environ["DATABASE_URL"] = TEST_DB
os.environ.setdefault("JWT_SECRET", "test-secret-key-for-sluh-pytest-000001")
os.environ["TELEGRAM_BOT_TOKEN"] = ""
os.environ["ANTHROPIC_API_KEY"] = ""
os.environ["MONITOR_INTERVAL_S"] = "0"
# Never reach the real Expo service from tests: a closed local port fails fast; tests that check
# push behaviour monkeypatch httpx.post.
os.environ["EXPO_PUSH_URL"] = "http://127.0.0.1:9/push"
os.environ["EXPO_RECEIPTS_URL"] = "http://127.0.0.1:9/receipts"

import pytest  # noqa: E402
from alembic.config import Config  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import text  # noqa: E402

from alembic import command  # noqa: E402
from app.core.config import get_settings  # noqa: E402

get_settings.cache_clear()

from app.db.session import SessionLocal, engine  # noqa: E402
from app.importers.region_loader import load_region  # noqa: E402
from app.scripts.seed import seed_accounts  # noqa: E402

PASSWORD = get_settings().demo_password
REGION_DIR = get_settings().data_dir / "regions" / "kokshetau-pilot"


@pytest.fixture(scope="session", autouse=True)
def database():
    with engine.begin() as c:
        c.execute(text("DROP SCHEMA public CASCADE; CREATE SCHEMA public;"))
    cfg = Config(os.path.join(os.path.dirname(__file__), "..", "alembic.ini"))
    cfg.set_main_option("script_location", os.path.join(os.path.dirname(__file__), "..", "alembic"))
    command.upgrade(cfg, "head")
    with SessionLocal() as db:
        load_region(db, REGION_DIR, with_demo=True)
        seed_accounts(db)
        db.commit()
    yield


@pytest.fixture(scope="session")
def client(database):
    from app.main import app

    with TestClient(app) as c:
        yield c


def _login(client, email):
    r = client.post("/auth/login", json={"email": email, "password": PASSWORD})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest.fixture(scope="session")
def user_h(client):
    return _login(client, "user@demo.sluh.kz")


@pytest.fixture(scope="session")
def caregiver_h(client):
    return _login(client, "caregiver@demo.sluh.kz")


@pytest.fixture(scope="session")
def admin_h(client):
    return _login(client, "admin@demo.sluh.kz")


# Real coordinates from the OSM extract (see data/regions/kokshetau-pilot).
STOP_UNIVERMAG = {"lat": 53.2825673, "lon": 69.3769255}
KU_MAIN_ENTRANCE = (69.3706017, 53.2833539)


@pytest.fixture(scope="session")
def university_poi_id(client):
    r = client.get("/map/search", params={"q": "университет", **STOP_UNIVERMAG})
    assert r.status_code == 200
    top = r.json()[0]
    assert top["category"] == "university"
    return top["id"]
