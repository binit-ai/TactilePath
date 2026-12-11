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

UPDATE sidewalk_edges SET wheelchair_penalty = 10000
WHERE street_name = 'Georgia Ave NW' AND source_vertex = 1;

UPDATE sidewalk_edges SET vision_penalty = 900
WHERE street_name = 'Howard Pl NW';
