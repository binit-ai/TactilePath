# TactilePath

Offline-first geospatial accessibility mapping and hazard-aware pedestrian routing platform, piloted around the Howard University / Ward 1 corridor in Washington, D.C.

## Repository Structure

```text
.
├── apps/
│   ├── web/                   # Offline-first React PWA (MapLibre GL, IndexedDB, Service Worker)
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

1. The React PWA caches its app shell and vector tiles via a Service Worker, queues reports offline in IndexedDB with unique UUIDs (`Idempotency-Key`), and flushes automatically on reconnection.
2. `POST /reports` validates input with Zod, enforces a `0.35` minimum confidence threshold, and persists raw reports idempotently.
3. Mid-confidence reports (`0.35–0.75`) publish to `hazard.reported` (`q.verify`) for server-side verification in `ml-worker`. High-confidence reports (`>= 0.75`) publish directly to `hazard.verified` (`q.geospatial`).
4. `geo-worker` snaps mobile GPS coordinates onto the nearest sidewalk edge (`ST_ClosestPoint`), merges duplicate hazards within 8 m (`ST_DWithin`), and recalculates length-scaled penalties using a Project Sidewalk (1–5 severity) and AccessMap-inspired cost model.
5. `GET /route` runs `pgr_dijkstra` with profile-aware penalties (`wheelchair`, `vision`, `standard`), excluding ADA/PROWAG Severity 5 impassable barriers (`cost = -1`) with graceful fallback if a destination is isolated.
6. `POST /hazards/:id/dispatch` submits verified hazards using Open311 GeoReport v2 and records the municipal service request ID.

## Quickstart

1. Copy the environment template and set local credentials:

```bash
cp .env.example .env
```

2. Build and start the full stack:

```bash
docker compose up -d --build
```

3. Open the local services:

- **React PWA:** `http://localhost:5173`
- **Fastify API:** `http://localhost:4000/health`
- **RabbitMQ Management:** `http://localhost:15672`
- **Open311 Mock:** `http://localhost:4011/georeport/v2/requests.json`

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
