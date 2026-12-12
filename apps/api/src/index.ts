import Fastify from 'fastify';
import cors from '@fastify/cors';
import { z } from 'zod';
import { pool } from './db.js';
import { getRabbitChannel, publishEvent } from './rabbit.js';
import { routingRoutes } from './routing.js';
import { open311Routes } from './open311.js';

const MIN_EDGE_CONFIDENCE = 0.35;
const AUTO_VERIFY_THRESHOLD = 0.75;

const app = Fastify({ logger: true });
await app.register(cors, { origin: true });

const ReportSchema = z.object({
  hazardClass: z.enum([
    'curb_ramp_missing',
    'curb_ramp_damaged',
    'tactile_paving_damaged',
    'surface_heave',
    'sidewalk_obstruction',
    'missing_sidewalk'
  ]),
  edgeConfidence: z.number().min(0).max(1),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  notes: z.string().max(500).optional()
});

app.get('/health', async () => {
  await pool.query('SELECT 1');
  return { status: 'ok', service: 'tactilepath-api' };
});

app.get('/hazards', async () => {
  const res = await pool.query(`
    SELECT
      id, hazard_class, severity, status, confirmations, confidence, description,
      ST_X(geom) AS lon,
      ST_Y(geom) AS lat
    FROM canonical_hazards
    ORDER BY created_at DESC
  `);

  return {
    type: 'FeatureCollection',
    features: res.rows.map((r) => ({
      type: 'Feature',
      id: r.id,
      geometry: { type: 'Point', coordinates: [r.lon, r.lat] },
      properties: {
        hazard_class: r.hazard_class,
        severity: r.severity,
        status: r.status,
        confirmations: r.confirmations,
        confidence: r.confidence,
        description: r.description
      }
    }))
  };
});

app.post('/reports', async (req, reply) => {
  const idempotencyKey = req.headers['idempotency-key'];
  if (typeof idempotencyKey !== 'string' || !z.string().uuid().safeParse(idempotencyKey).success) {
    return reply.code(400).send({ error: 'Header Idempotency-Key must be a valid UUID' });
  }

  const parsed = ReportSchema.safeParse(req.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: 'Invalid report body', details: parsed.error.flatten() });
  }

  const { hazardClass, edgeConfidence, lat, lon, notes } = parsed.data;

  // Reject low-confidence edge detections before ingestion to limit map noise.
  if (edgeConfidence < MIN_EDGE_CONFIDENCE) {
    return reply.code(422).send({ error: 'Confidence below minimum threshold (0.35)' });
  }

  // Unique client_report_id makes offline sync retries idempotent.
  const insert = await pool.query(
    `INSERT INTO raw_observations (client_report_id, hazard_class, edge_confidence, notes, raw_geom)
     VALUES ($1, $2, $3, $4, ST_SetSRID(ST_MakePoint($5, $6), 4326))
     ON CONFLICT (client_report_id) DO NOTHING
     RETURNING id, client_report_id`,
    [idempotencyKey, hazardClass, edgeConfidence, notes || null, lon, lat]
  );

  if (insert.rowCount === 0) {
    return reply.code(200).send({
      status: 'duplicate_ignored',
      idempotent: true,
      clientReportId: idempotencyKey
    });
  }

  // Route mid-confidence observations through server verification; fast-track high-confidence ones.
  const needsVerify = edgeConfidence < AUTO_VERIFY_THRESHOLD;
  const routingKey = needsVerify ? 'hazard.reported' : 'hazard.verified';

  await publishEvent(routingKey, {
    observationId: insert.rows[0].id,
    clientReportId: idempotencyKey,
    hazardClass,
    edgeConfidence,
    lat,
    lon,
    notes: notes || null
  });

  return reply.code(202).send({
    status: 'accepted',
    idempotent: false,
    observationId: insert.rows[0].id,
    clientReportId: idempotencyKey,
    nextStage: needsVerify ? 'ml_worker' : 'geo_worker'
  });
});

// Serve hazards directly as Mapbox Vector Tiles clipped to EPSG:3857 tile envelopes.
app.get<{ Params: { z: string; x: string; y: string } }>(
  '/tiles/hazards/:z/:x/:y',
  async (req, reply) => {
    const z = Number(req.params.z);
    const x = Number(req.params.x);
    const y = Number(req.params.y.replace(/\.mvt$/, ''));

    if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) {
      return reply.code(400).send({ error: 'Invalid tile coordinates' });
    }

    const res = await pool.query(
      `WITH tile_box AS (
         SELECT ST_TileEnvelope($1, $2, $3) AS box
       ),
       clipped AS (
         SELECT
           id::text,
           hazard_class,
           severity,
           status,
           confirmations,
           ST_AsMVTGeom(geom_3857, tile_box.box, 4096, 64, true) AS geom
         FROM canonical_hazards, tile_box
         WHERE geom_3857 && tile_box.box
           AND status IN ('ACTIVE', 'DISPATCHED')
       )
       SELECT ST_AsMVT(clipped.*, 'hazards', 4096, 'geom') AS mvt
       FROM clipped`,
      [z, x, y]
    );

    const tileBytes: Buffer = res.rows[0]?.mvt || Buffer.alloc(0);
    return reply
      .header('Content-Type', 'application/vnd.mapbox-vector-tile')
      .send(tileBytes);
  }
);

const PORT = Number(process.env.PORT || 4000);
await app.register(routingRoutes);
await app.register(open311Routes);
await getRabbitChannel();
await app.listen({ port: PORT, host: '0.0.0.0' });
