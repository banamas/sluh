#!/bin/sh
set -e
echo "Waiting for database..."
python - <<'PY'
import time, sqlalchemy
from app.core.config import get_settings
url = get_settings().database_url
for i in range(60):
    try:
        sqlalchemy.create_engine(url).connect().close()
        break
    except Exception:
        time.sleep(1)
else:
    raise SystemExit("database is not reachable")
PY
alembic upgrade head
if [ "${SEED_ON_START:-true}" = "true" ]; then
  python -m app.scripts.seed
fi
exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-8000}" --proxy-headers --forwarded-allow-ips='*'
