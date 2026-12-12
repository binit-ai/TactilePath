import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool } from './db.js';

const RouteQuerySchema = z.object({
  fromLat: z.coerce.number().min(-90).max(90),
  fromLon: z.coerce.number().min(-180).max(180),
  toLat: z.coerce.number().min(-90).max(90),
  toLon: z.coerce.number().min(-180).max(180),
  profile: z.enum(['wheelchair', 'vision', 'standard']).default('wheelchair')
});

// ADA/PROWAG barriers treated as strictly impassable (cost = -1) at Severity 5.
const HARD_BLOCKERS: Record<'wheelchair' | 'vision', string[]> = {
  wheelchair: ['curb_ramp_missing', 'missing_sidewalk'],
  vision: ['missing_sidewalk']
};

async function runDijkstra(
  startId: number,
  endId: number,
  profile: 'wheelchair' | 'vision' | 'standard',
  strictImpassable: boolean
) {
  const penaltyCol =
    profile === 'wheelchair' ? 'wheelchair_penalty'
    : profile === 'vision' ? 'vision_penalty'
    : null;

  let costExpr = penaltyCol ? `e.length_m + e.${penaltyCol}` : 'e.length_m';

  if (strictImpassable && profile !== 'standard') {
    const classesSql = HARD_BLOCKERS[profile].map((c) => `'${c}'`).join(', ');
    costExpr = `CASE WHEN EXISTS (
      SELECT 1 FROM canonical_hazards h
      WHERE h.snapped_edge_id = e.id
        AND h.status IN ('ACTIVE', 'DISPATCHED')
        AND h.severity = 5
        AND h.hazard_class IN (${classesSql})
    ) THEN -1 ELSE ${costExpr} END`;
  }

  const graphSql = `SELECT e.id, e.source_vertex AS source, e.target_vertex AS target, ${costExpr} AS cost, ${costExpr} AS reverse_cost FROM sidewalk_edges e`;

  const res = await pool.query(
    `WITH steps AS (
       SELECT seq, node, edge
       FROM pgr_dijkstra($1, $2::bigint, $3::bigint, directed := false)
       WHERE edge > 0
     )
     SELECT
       s.seq,
       e.id AS edge_id,
       e.street_name,
       e.length_m,
       CASE
         WHEN e.source_vertex = s.node THEN ST_AsGeoJSON(e.geom)::json
         ELSE ST_AsGeoJSON(ST_Reverse(e.geom))::json
       END AS geojson
     FROM steps s
     JOIN sidewalk_edges e ON e.id = s.edge
     ORDER BY s.seq`,
    [graphSql, startId, endId]
  );

  const coordinates: number[][] = [];
  const edgeIds: number[] = [];
  const streets: string[] = [];
  let distanceM = 0;

  for (const row of res.rows) {
    distanceM += Number(row.length_m);
    edgeIds.push(Number(row.edge_id));
    if (streets[streets.length - 1] !== row.street_name) {
      streets.push(row.street_name);
    }
    const line: number[][] = row.geojson.coordinates;
    for (let i = 0; i < line.length; i++) {
      if (coordinates.length === 0 || i > 0) coordinates.push(line[i]);
    }
  }

  return {
    found: edgeIds.length > 0 || startId === endId,
    distanceM: Math.round(distanceM * 10) / 10,
    streets,
    edgeIds,
    geometry: { type: 'LineString' as const, coordinates }
  };
}

export async function routingRoutes(app: FastifyInstance): Promise<void> {
  app.get('/intersections', async () => {
    const res = await pool.query(
      `SELECT id, name, ST_X(geom) AS lon, ST_Y(geom) AS lat FROM sidewalk_vertices ORDER BY id`
    );
    return { intersections: res.rows };
  });

  app.get('/route', async (req, reply) => {
    const parsed = RouteQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid route params', details: parsed.error.flatten() });
    }

    const { fromLat, fromLon, toLat, toLon, profile } = parsed.data;

    const [originRes, destRes] = await Promise.all([
      pool.query(
        `SELECT id, name, ST_X(geom) AS lon, ST_Y(geom) AS lat
         FROM sidewalk_vertices
         ORDER BY geom <-> ST_SetSRID(ST_MakePoint($1, $2), 4326) LIMIT 1`,
        [fromLon, fromLat]
      ),
      pool.query(
        `SELECT id, name, ST_X(geom) AS lon, ST_Y(geom) AS lat
         FROM sidewalk_vertices
         ORDER BY geom <-> ST_SetSRID(ST_MakePoint($1, $2), 4326) LIMIT 1`,
        [toLon, toLat]
      )
    ]);

    const origin = originRes.rows[0];
    const destination = destRes.rows[0];
    if (!origin || !destination) {
      return reply.code(404).send({ error: 'No sidewalk network loaded' });
    }

    // Prefer strictly unblocked paths; fall back to high-cost weighted path if destination is isolated.
    const [strictAccessible, shortestRoute] = await Promise.all([
      runDijkstra(Number(origin.id), Number(destination.id), profile, true),
      runDijkstra(Number(origin.id), Number(destination.id), 'standard', false)
    ]);

    let accessibleRoute = strictAccessible;
    let impassableFallback = false;
    if (!strictAccessible.found) {
      accessibleRoute = await runDijkstra(Number(origin.id), Number(destination.id), profile, false);
      impassableFallback = true;
    }

    const skippedEdges = shortestRoute.edgeIds.filter((id) => !accessibleRoute.edgeIds.includes(id));
    const avoidedRes =
      skippedEdges.length > 0
        ? await pool.query(
            `SELECT id, hazard_class, severity, description
             FROM canonical_hazards
             WHERE snapped_edge_id = ANY($1::bigint[])
               AND status IN ('ACTIVE', 'DISPATCHED')`,
            [skippedEdges]
          )
        : { rows: [] };

    const detourPercent =
      shortestRoute.distanceM > 0
        ? Math.round(((accessibleRoute.distanceM - shortestRoute.distanceM) / shortestRoute.distanceM) * 1000) / 10
        : 0;

    return {
      profile,
      costModel: 'project-sidewalk-severity-1-to-5 + accessmap-length-scaled',
      strictImpassableExcluded: !impassableFallback,
      origin,
      destination,
      detourPercent,
      accessibleRoute,
      shortestRoute,
      avoidedHazards: avoidedRes.rows
    };
  });
}
