import amqp from 'amqplib';
import { Pool } from 'pg';

const DB_URL = process.env.DATABASE_URL;
const RMQ_URL = process.env.RABBITMQ_URL;
if (!DB_URL || !RMQ_URL) {
  throw new Error('DATABASE_URL and RABBITMQ_URL environment variables are required');
}

const EXCHANGE = 'hazards.events';
const DLX = 'dlx.hazards';
const SNAP_RADIUS_M = 25;
const DEDUP_RADIUS_M = 8;

const DEFAULT_SEVERITY = {
  curb_ramp_missing: 5,
  missing_sidewalk: 5,
  curb_ramp_damaged: 4,
  tactile_paving_damaged: 4,
  sidewalk_obstruction: 4,
  surface_heave: 3
};

const pool = new Pool({ connectionString: DB_URL });

// Recompute length-scaled AccessMap / Project Sidewalk (1-5 severity) penalties for an edge.
async function updateEdgePenalties(edgeId) {
  if (!edgeId) return;
  await pool.query(
    `UPDATE sidewalk_edges e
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
           WHERE h.snapped_edge_id = $1 AND h.status IN ('ACTIVE', 'DISPATCHED')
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
           WHERE h.snapped_edge_id = $1 AND h.status IN ('ACTIVE', 'DISPATCHED')
         ), 0)
     WHERE e.id = $1`,
    [edgeId]
  );
}

async function handleVerifiedReport(msg) {
  const { observationId, hazardClass, edgeConfidence, serverConfidence, lat, lon, notes } = msg;
  const conf = serverConfidence ?? edgeConfidence;
  const severity = DEFAULT_SEVERITY[hazardClass] || 3;

  // Snap noisy mobile GPS coordinates to the nearest pedestrian graph edge within SNAP_RADIUS_M.
  const snapRes = await pool.query(
    `SELECT
       id AS edge_id,
       ST_X(ST_ClosestPoint(geom, ST_SetSRID(ST_MakePoint($1, $2), 4326))) AS snapped_lon,
       ST_Y(ST_ClosestPoint(geom, ST_SetSRID(ST_MakePoint($1, $2), 4326))) AS snapped_lat
     FROM sidewalk_edges
     WHERE ST_DWithin(geom::geography, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, $3)
     ORDER BY geom <-> ST_SetSRID(ST_MakePoint($1, $2), 4326)
     LIMIT 1`,
    [lon, lat, SNAP_RADIUS_M]
  );

  const edgeId = snapRes.rows[0]?.edge_id ?? null;
  const finalLon = snapRes.rows[0]?.snapped_lon ?? lon;
  const finalLat = snapRes.rows[0]?.snapped_lat ?? lat;

  // Merge reports of the same hazard class within DEDUP_RADIUS_M into a single canonical record.
  const existing = await pool.query(
    `SELECT id, confirmations, confidence
     FROM canonical_hazards
     WHERE hazard_class = $1
       AND status IN ('ACTIVE', 'DISPATCHED')
       AND ST_DWithin(geom::geography, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, $4)
     LIMIT 1`,
    [hazardClass, finalLon, finalLat, DEDUP_RADIUS_M]
  );

  let canonicalId;

  if (existing.rowCount > 0) {
    const row = existing.rows[0];
    canonicalId = row.id;
    const nextConfs = row.confirmations + 1;
    const nextConf = Math.min(0.99, Math.max(row.confidence, conf) + 0.02);

    await pool.query(
      `UPDATE canonical_hazards
       SET confirmations = $2, confidence = $3, updated_at = NOW()
       WHERE id = $1`,
      [canonicalId, nextConfs, nextConf]
    );
    console.log(`[geo-worker] Merged into ${canonicalId} (confirmations=${nextConfs})`);
  } else {
    const created = await pool.query(
      `INSERT INTO canonical_hazards
         (hazard_class, severity, confirmations, confidence, description, snapped_edge_id, geom)
       VALUES ($1, $2, 1, $3, $4, $5, ST_SetSRID(ST_MakePoint($6, $7), 4326))
       RETURNING id`,
      [hazardClass, severity, conf, notes || hazardClass, edgeId, finalLon, finalLat]
    );
    canonicalId = created.rows[0].id;
    console.log(`[geo-worker] Created ${canonicalId} snapped to edge ${edgeId}`);
  }

  await pool.query(
    `UPDATE raw_observations SET canonical_hazard_id = $2 WHERE id = $1`,
    [observationId, canonicalId]
  );

  await updateEdgePenalties(edgeId);
}

async function main() {
  let conn;
  for (let i = 1; i <= 20; i++) {
    try {
      conn = await amqp.connect(RMQ_URL);
      break;
    } catch {
      console.log(`[geo-worker] Waiting for RabbitMQ (attempt ${i})...`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  if (!conn) {
    throw new Error('Could not connect to RabbitMQ');
  }

  const ch = await conn.createChannel();
  await ch.prefetch(10);

  await ch.assertExchange(EXCHANGE, 'topic', { durable: true });
  await ch.assertExchange(DLX, 'topic', { durable: true });
  await ch.assertQueue('q.dlq', { durable: true });
  await ch.bindQueue('q.dlq', DLX, '#');
  await ch.assertQueue('q.geospatial', {
    durable: true,
    arguments: { 'x-dead-letter-exchange': DLX, 'x-dead-letter-routing-key': 'q.geospatial.dead' }
  });
  await ch.bindQueue('q.geospatial', EXCHANGE, 'hazard.verified');

  console.log('[geo-worker] Listening on q.geospatial');
  ch.consume('q.geospatial', async (msg) => {
    if (!msg) return;
    try {
      await handleVerifiedReport(JSON.parse(msg.content.toString('utf8')));
      ch.ack(msg);
    } catch (err) {
      console.error('[geo-worker] Error -> DLQ:', err);
      ch.nack(msg, false, false);
    }
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
