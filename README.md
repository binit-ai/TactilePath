# TactilePath

Offline-first geospatial accessibility mapping and hazard-aware pedestrian routing platform, piloted around the Howard University / Ward 1 corridor in Washington, D.C.

## Repository Structure

```text
.
├── apps/
│   └── api/                   # Fastify REST, PostGIS MVT tiles, pgRouting & Open311 API
├── services/
│   ├── ml-worker/             # Python RabbitMQ consumer for mid-confidence report verification
│   ├── geo-worker/            # PostGIS GPS snapping, 8 m deduplication & severity penalty sync
│   └── open311-mock/          # Local Open311 GeoReport v2 municipal ticket mock server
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
3. `geo-worker` snaps mobile GPS coordinates onto the nearest sidewalk edge (`ST_ClosestPoint`), merges duplicate hazards within 8 m (`ST_DWithin`), and recalculates length-scaled penalties using a Project Sidewalk (1–5 severity) and AccessMap-inspired cost model.
4. `GET /route` runs `pgr_dijkstra` with profile-aware penalties (`wheelchair`, `vision`, `standard`), excluding ADA/PROWAG Severity 5 impassable barriers (`cost = -1`) with graceful fallback if a destination is isolated.
5. `POST /hazards/:id/dispatch` submits verified hazards using the Open311 GeoReport v2 specification and records the returned municipal service request ID.

## Quickstart

1. Copy the environment template and set local credentials:

```bash
cp .env.example .env
```

2. Build and start the containerized stack:

```bash
docker compose up -d --build
```

3. Verify health, accessible routing, vector tiles, and Open311 dispatch:

```bash
curl http://localhost:4000/health
curl "http://localhost:4000/route?fromLat=38.9208&fromLon=-77.0219&toLat=38.9247&toLon=-77.0219&profile=wheelchair"
curl -I http://localhost:4000/tiles/hazards/15/9373/12532.mvt
curl http://localhost:4000/open311/requests
```

## API Endpoints

- `GET /health`: Verifies API and PostgreSQL connectivity.
- `GET /hazards`: Returns canonical hazards as a GeoJSON `FeatureCollection`.
- `POST /reports`: Accepts hazard reports with UUID `Idempotency-Key` deduplication and publishes events to RabbitMQ.
- `GET /tiles/hazards/:z/:x/:y.mvt`: Generates Mapbox Vector Tiles directly from PostGIS (`ST_AsMVT`).
- `GET /intersections`: Lists pedestrian graph vertices for route selection.
- `GET /route`: Computes profile-aware accessible routes (`pgRouting`) compared against the shortest baseline path.
- `POST /hazards/:id/dispatch`: Submits a canonical hazard to an Open311 GeoReport v2 endpoint and updates its status to `DISPATCHED`.
- `GET /open311/requests`: Lists municipal repair tickets submitted to the configured Open311 endpoint.

## License

MIT
