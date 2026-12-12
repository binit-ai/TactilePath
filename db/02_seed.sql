-- Pilot pedestrian sidewalk network and sample hazards for Howard University / Ward 1, D.C.

INSERT INTO sidewalk_vertices (id, name, geom) VALUES
  (1, 'Georgia Ave & Bryant St NW',   ST_SetSRID(ST_MakePoint(-77.0219, 38.9208), 4326)),
  (2, 'Georgia Ave & Howard Pl NW',   ST_SetSRID(ST_MakePoint(-77.0219, 38.9227), 4326)),
  (3, 'Georgia Ave & Fairmont St NW', ST_SetSRID(ST_MakePoint(-77.0219, 38.9247), 4326)),
  (4, '6th St & Bryant St NW',        ST_SetSRID(ST_MakePoint(-77.0200, 38.9208), 4326)),
  (5, '6th St & Howard Pl NW',        ST_SetSRID(ST_MakePoint(-77.0200, 38.9227), 4326)),
  (6, '6th St & Fairmont St NW',      ST_SetSRID(ST_MakePoint(-77.0200, 38.9247), 4326));

SELECT setval('sidewalk_vertices_id_seq', 6);

INSERT INTO sidewalk_edges (street_name, source_vertex, target_vertex, length_m, geom)
SELECT
  s.street_name,
  v1.id,
  v2.id,
  ROUND(ST_Length(ST_MakeLine(v1.geom, v2.geom)::geography)::numeric, 1),
  ST_MakeLine(v1.geom, v2.geom)
FROM (VALUES
  ('Georgia Ave NW', 1, 2),
  ('Georgia Ave NW', 2, 3),
  ('6th St NW',      4, 5),
  ('6th St NW',      5, 6),
  ('Bryant St NW',   1, 4),
  ('Howard Pl NW',   2, 5),
  ('Fairmont St NW', 3, 6)
) AS s(street_name, a, b)
JOIN sidewalk_vertices v1 ON v1.id = s.a
JOIN sidewalk_vertices v2 ON v2.id = s.b;

INSERT INTO canonical_hazards (hazard_class, severity, confirmations, confidence, description, snapped_edge_id, geom)
VALUES
  ('curb_ramp_missing', 5, 3, 0.91, 'Missing curb ramp on Georgia Ave near Bryant St',
   (SELECT id FROM sidewalk_edges WHERE street_name = 'Georgia Ave NW' AND source_vertex = 1),
   ST_SetSRID(ST_MakePoint(-77.0219, 38.9216), 4326)),
  ('tactile_paving_damaged', 4, 2, 0.86, 'Broken yellow warning domes on Howard Pl NW',
   (SELECT id FROM sidewalk_edges WHERE street_name = 'Howard Pl NW'),
   ST_SetSRID(ST_MakePoint(-77.0209, 38.9227), 4326));

-- Length-scaled AccessMap / Project Sidewalk (1-5 severity) routing penalties.
UPDATE sidewalk_edges e
SET wheelchair_penalty = COALESCE((
      SELECT ROUND(SUM(
        e.length_m
        * (ARRAY[0.25, 0.75, 2.0, 5.0, 25.0])[h.severity]
        * CASE h.hazard_class
            WHEN 'curb_ramp_missing'      THEN 1.5
            WHEN 'missing_sidewalk'       THEN 1.5
            WHEN 'curb_ramp_damaged'      THEN 1.2
            WHEN 'sidewalk_obstruction'   THEN 1.0
            WHEN 'surface_heave'          THEN 0.9
            WHEN 'tactile_paving_damaged' THEN 0.15
            ELSE 0.5 END
      )::numeric, 1)
      FROM canonical_hazards h
      WHERE h.snapped_edge_id = e.id AND h.status IN ('ACTIVE', 'DISPATCHED')
    ), 0),
    vision_penalty = COALESCE((
      SELECT ROUND(SUM(
        e.length_m
        * (ARRAY[0.25, 0.75, 2.0, 5.0, 25.0])[h.severity]
        * CASE h.hazard_class
            WHEN 'missing_sidewalk'       THEN 1.5
            WHEN 'tactile_paving_damaged' THEN 1.3
            WHEN 'sidewalk_obstruction'   THEN 1.2
            WHEN 'surface_heave'          THEN 0.7
            WHEN 'curb_ramp_missing'      THEN 0.4
            WHEN 'curb_ramp_damaged'      THEN 0.4
            ELSE 0.5 END
      )::numeric, 1)
      FROM canonical_hazards h
      WHERE h.snapped_edge_id = e.id AND h.status IN ('ACTIVE', 'DISPATCHED')
    ), 0);
