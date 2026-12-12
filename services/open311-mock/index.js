import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT || 4011);
const tickets = new Map();

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

// Lightweight Open311 GeoReport v2 mock for local dispatch verification.
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, { status: 'ok', tickets: tickets.size });
  }

  if (req.method === 'GET' && url.pathname === '/georeport/v2/requests.json') {
    return sendJson(res, 200, Array.from(tickets.values()));
  }

  if (req.method === 'POST' && url.pathname === '/georeport/v2/requests.json') {
    const body = await readJson(req);
    const id = `DC311-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const ticket = {
      service_request_id: id,
      status: 'open',
      service_code: body.service_code || 'SIDEWALK_REPAIR',
      description: body.description || '',
      lat: Number(body.lat),
      long: Number(body.long),
      agency: 'DC Dept. of Transportation (DDOT)',
      requested_datetime: new Date().toISOString()
    };
    tickets.set(id, ticket);
    console.log(`[open311-mock] Created ticket ${id} (${ticket.service_code})`);

    return sendJson(res, 201, [{ service_request_id: id, service_notice: 'Queued for DDOT repair' }]);
  }

  return sendJson(res, 404, { error: 'Not found' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[open311-mock] Listening on :${PORT}`);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
