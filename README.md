# TactilePath

Offline-first geospatial accessibility mapping and hazard-aware pedestrian routing platform, piloted around the Howard University / Ward 1 corridor in Washington, D.C.

## Repository Structure

```text
.
├── apps/
│   └── api/                   # Fastify REST & PostGIS MVT vector tile API
├── db/
│   ├── 01_schema.sql          # PostGIS + pgRouting tables and GIST spatial indexes
│   └── 02_seed.sql            # Howard University sidewalk corridor and sample hazards
├── infra/
│   └── postgres/
│       └── Dockerfile         # PostgreSQL 16 with PostGIS 3 and pgRouting
├── docker-compose.yml         # Local containerized stack
└── .env.example               # Environment variable template
```

## Quickstart

1. Copy the environment template and set a local database password:

```bash
cp .env.example .env
```

2. Build and start PostgreSQL/PostGIS and the API:

```bash
docker compose up -d --build
```

3. Verify the API and vector tile server:

```bash
curl http://localhost:4000/health
curl http://localhost:4000/hazards
curl -I http://localhost:4000/tiles/hazards/15/9373/12532.mvt
```

## API Endpoints

- `GET /health`: Verifies API and PostgreSQL connectivity.
- `GET /hazards`: Returns canonical hazards as a GeoJSON `FeatureCollection`.
- `POST /reports`: Validates citizen hazard reports, enforces a `0.35` minimum confidence gate, and deduplicates offline retries using the `Idempotency-Key` UUID header.
- `GET /tiles/hazards/:z/:x/:y.mvt`: Generates Mapbox Vector Tiles directly from PostGIS (`ST_AsMVT`).

## Data Model

- `sidewalk_vertices`: Street intersections (`Point`, SRID 4326).
- `sidewalk_edges`: Pedestrian sidewalk blocks (`LineString`, SRID 4326 + generated SRID 3857) with metric length and accessibility routing penalties.
- `canonical_hazards`: Deduplicated map hazards linked to snapped sidewalk edges, indexed with GIST for bounding-box and proximity queries.
- `raw_observations`: Immutable citizen upload log using a unique `client_report_id` UUID to prevent duplicate offline sync retries.

## License

MIT
