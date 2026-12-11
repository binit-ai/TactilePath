# TactilePath

Offline-first geospatial accessibility mapping and hazard-aware pedestrian routing platform, piloted around the Howard University / Ward 1 corridor in Washington, D.C.

## Repository Structure

```text
.
├── db/
│   ├── 01_schema.sql          # PostGIS + pgRouting tables and GIST spatial indexes
│   └── 02_seed.sql            # Howard University sidewalk corridor and sample hazards
├── infra/
│   └── postgres/
│       └── Dockerfile         # PostgreSQL 16 with PostGIS 3 and pgRouting
├── docker-compose.yml         # Local containerized database stack
└── .env.example               # Environment variable template
```

## Quickstart

1. Copy the environment template and set a local database password:

```bash
cp .env.example .env
```

2. Start PostgreSQL with PostGIS and pgRouting:

```bash
docker compose up -d --build
```

3. Verify the seeded sidewalk graph and spatial queries:

```bash
docker exec tactilepath-db psql -U tactilepath -d tactilepath \
  -c "SELECT id, street_name, length_m, wheelchair_penalty, vision_penalty FROM sidewalk_edges ORDER BY id;"
```

## Data Model

- `sidewalk_vertices`: Street intersections (`Point`, SRID 4326).
- `sidewalk_edges`: Pedestrian sidewalk blocks (`LineString`, SRID 4326 + generated SRID 3857) with metric length and accessibility routing penalties.
- `canonical_hazards`: Deduplicated map hazards linked to snapped sidewalk edges, indexed with GIST for bounding-box and proximity queries.
- `raw_observations`: Immutable citizen upload log using a unique `client_report_id` UUID to prevent duplicate offline sync retries.

## License

MIT
