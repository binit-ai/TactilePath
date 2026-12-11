-- Geospatial schema storing WGS84 (EPSG:4326) geometries with generated
-- Web Mercator (EPSG:3857) projections for MVT serving.

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgrouting;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE sidewalk_vertices (
    id           BIGSERIAL PRIMARY KEY,
    name         TEXT NOT NULL,
    geom         GEOMETRY(Point, 4326) NOT NULL
);
CREATE INDEX idx_vertices_geom ON sidewalk_vertices USING GIST (geom);

CREATE TABLE sidewalk_edges (
    id                  BIGSERIAL PRIMARY KEY,
    street_name         TEXT NOT NULL,
    source_vertex       BIGINT NOT NULL REFERENCES sidewalk_vertices(id),
    target_vertex       BIGINT NOT NULL REFERENCES sidewalk_vertices(id),
    length_m            DOUBLE PRECISION NOT NULL,
    wheelchair_penalty  DOUBLE PRECISION NOT NULL DEFAULT 0,
    vision_penalty      DOUBLE PRECISION NOT NULL DEFAULT 0,
    geom                GEOMETRY(LineString, 4326) NOT NULL,
    geom_3857           GEOMETRY(LineString, 3857) GENERATED ALWAYS AS (ST_Transform(geom, 3857)) STORED
);
CREATE INDEX idx_edges_geom ON sidewalk_edges USING GIST (geom);
CREATE INDEX idx_edges_geom_3857 ON sidewalk_edges USING GIST (geom_3857);

-- Deduplicated hazard records linked to snapped pedestrian graph edges.
CREATE TABLE canonical_hazards (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    hazard_class        TEXT NOT NULL CHECK (hazard_class IN (
                            'curb_ramp_missing',
                            'curb_ramp_damaged',
                            'tactile_paving_damaged',
                            'surface_heave',
                            'sidewalk_obstruction',
                            'missing_sidewalk'
                        )),
    severity            INT NOT NULL CHECK (severity BETWEEN 1 AND 5),
    status              TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN (
                            'ACTIVE', 'DISPATCHED', 'VERIFIED_FIXED'
                        )),
    confirmations       INT NOT NULL DEFAULT 1,
    confidence          DOUBLE PRECISION NOT NULL,
    description         TEXT,
    snapped_edge_id     BIGINT REFERENCES sidewalk_edges(id),
    open311_id          TEXT,
    geom                GEOMETRY(Point, 4326) NOT NULL,
    geom_3857           GEOMETRY(Point, 3857) GENERATED ALWAYS AS (ST_Transform(geom, 3857)) STORED,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_hazards_geom ON canonical_hazards USING GIST (geom);
CREATE INDEX idx_hazards_geom_3857 ON canonical_hazards USING GIST (geom_3857);

-- Immutable ingestion audit log; unique client_report_id enforces offline sync idempotency.
CREATE TABLE raw_observations (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_report_id    UUID UNIQUE NOT NULL,
    canonical_hazard_id UUID REFERENCES canonical_hazards(id),
    hazard_class        TEXT NOT NULL,
    edge_confidence     DOUBLE PRECISION NOT NULL,
    server_confidence   DOUBLE PRECISION,
    notes               TEXT,
    raw_geom            GEOMETRY(Point, 4326) NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
