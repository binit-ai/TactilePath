# TactilePath

Offline-first geospatial accessibility mapping and hazard-aware pedestrian routing platform, piloted around the Howard University / Ward 1 corridor in Washington, D.C.

## Repository Structure

```text
.
├── apps/
│   └── api/                   # Fastify REST, PostGIS MVT tile server & RabbitMQ publisher
├── services/
│   ├── ml-worker/             # Python RabbitMQ consumer for mid-confidence report verification
│   └── geo-worker/            # PostGIS GPS snapping, 8 m deduplication & penalty updater
├── db/
│   ├── 01_schema.sql          # PostGIS + pgRouting tables and GIST spatial indexes
│   └── 02_seed.sql            # Howard University sidewalk corridor and sample hazards
├── infra/
│   └── postgres/
│       └── Dockerfile         # PostgreSQL 16 with PostGIS 3 and pgRouting
├── docker-compose.yml         # Local containerized stack
└── .env.example               # Environment variable template
```

## Architecture Pipeline

1. `POST /reports` validates input with Zod, enforces a `0.35` minimum confidence threshold, and persists raw reports idempotently via `Idempotency-Key`.
2. Mid-confidence reports (`0.35–0.75`) publish to `hazard.reported` (`q.verify`) for server-side verification in `ml-worker`. High-confidence reports (`>= 0.75`) publish directly to `hazard.verified` (`q.geospatial`).
3. `geo-worker` snaps mobile GPS coordinates onto the nearest sidewalk edge (`ST_ClosestPoint`), merges duplicate hazards within 8 m (`ST_DWithin`), and recalculates `wheelchair_penalty` and `vision_penalty`.
4. Unprocessable payloads dead-letter to `dlx.hazards` -> `q.dlq`.

## Quickstart

1. Copy the environment template and set local credentials:

```bash
cp .env.example .env
```

2. Build and start PostgreSQL/PostGIS, RabbitMQ, the API, and both workers:

```bash
docker compose up -d --build
```

3. Verify the API, vector tiles, and RabbitMQ management console (`http://localhost:15672`):

```bash
curl http://localhost:4000/health
curl http://localhost:4000/hazards
curl -I http://localhost:4000/tiles/hazards/15/9373/12532.mvt
```

## API Endpoints

- `GET /health`: Verifies API and PostgreSQL connectivity.
- `GET /hazards`: Returns canonical hazards as a GeoJSON `FeatureCollection`.
- `POST /reports`: Accepts hazard reports with UUID `Idempotency-Key` deduplication and publishes events to RabbitMQ.
- `GET /tiles/hazards/:z/:x/:y.mvt`: Generates Mapbox Vector Tiles directly from PostGIS (`ST_AsMVT`).

## License

MIT
