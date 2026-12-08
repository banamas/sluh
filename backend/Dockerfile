# Build context: repository root (needs ../data for region packages).
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /srv/backend

COPY backend/requirements.txt ./requirements.txt
RUN pip install -r requirements.txt

COPY backend/ ./
COPY data/regions /srv/data/regions
ENV DATA_DIR=/srv/data

# On-premise vision model (YOLOX-nano, Apache-2.0). Build still succeeds offline; the API then
# reports the provider as unavailable instead of pretending.
RUN python -m app.scripts.download_models || echo "YOLOX model not downloaded; run download_models later"

EXPOSE 8000
CMD ["sh", "/srv/backend/docker-entrypoint.sh"]
