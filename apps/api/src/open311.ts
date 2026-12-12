import type { FastifyInstance } from 'fastify';
import { pool } from './db.js';

const OPEN311_URL = process.env.OPEN311_URL || 'http://open311-mock:4011';

const SERVICE_CODES: Record<string, string> = {
  curb_ramp_missing: 'ADA_CURB_RAMP',
  curb_ramp_damaged: 'ADA_CURB_RAMP',
  tactile_paving_damaged: 'ADA_TACTILE_PAVING',
  surface_heave: 'SIDEWALK_REPAIR',
  sidewalk_obstruction: 'SIDEWALK_OBSTRUCTION',
  missing_sidewalk: 'MISSING_SIDEWALK'
};

export async function open311Routes(app: FastifyInstance): Promise<void> {
  app.post<{ Params: { id: string } }>('/hazards/:id/dispatch', async (req, reply) => {
    const { id } = req.params;

    const hRes = await pool.query(
      `SELECT id, hazard_class, severity, status, confirmations, description, open311_id,
              ST_X(geom) AS lon, ST_Y(geom) AS lat
       FROM canonical_hazards
       WHERE id = $1`,
      [id]
    );
    if (hRes.rowCount === 0) {
      return reply.code(404).send({ error: 'Hazard not found' });
    }

    const hazard = hRes.rows[0];
    if (hazard.open311_id) {
      return reply.send({ status: 'already_dispatched', open311Id: hazard.open311_id });
    }

    const res = await fetch(`${OPEN311_URL}/georeport/v2/requests.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_code: SERVICE_CODES[hazard.hazard_class] || 'SIDEWALK_REPAIR',
        lat: hazard.lat,
        long: hazard.lon,
        description: `[TactilePath] Severity ${hazard.severity}/5 (${hazard.confirmations} reports): ${hazard.description || hazard.hazard_class}`
      })
    });

    if (!res.ok) {
      return reply.code(502).send({ error: `Open311 server returned HTTP ${res.status}` });
    }

    const data = (await res.json()) as Array<{ service_request_id: string }>;
    const ticketId = data?.[0]?.service_request_id;

    await pool.query(
      `UPDATE canonical_hazards
       SET status = 'DISPATCHED', open311_id = $2, updated_at = NOW()
       WHERE id = $1`,
      [id, ticketId]
    );

    return reply.send({ status: 'dispatched', hazardId: id, open311Id: ticketId });
  });

  app.get('/open311/requests', async () => {
    const res = await fetch(`${OPEN311_URL}/georeport/v2/requests.json`);
    const requests = res.ok ? await res.json() : [];
    return { count: Array.isArray(requests) ? requests.length : 0, requests };
  });
}
