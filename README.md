# TactilePath

Offline-first geospatial accessibility mapping and hazard-aware pedestrian routing platform, piloted around the Howard University / Ward 1 corridor in Washington, D.C.

## Repository Structure

```text
.
├── apps/
│   ├── web/                   # Offline-first React PWA (YOLOv8 ONNX Worker, Privacy Blur, MapLibre, IndexedDB)
│   └── api/                   # Fastify REST, PostGIS MVT tiles, pgRouting & Open311 API
├── services/
│   ├── ml-worker/             # Python RabbitMQ consumer for mid-confidence report verification
│   ├── geo-worker/            # PostGIS GPS snapping, 8 m deduplication & severity penalty sync
│   └── open311-mock/          # Local Open311 GeoReport v2 municipal ticket mock server
├── ml/
│   ├── dataset.yaml           # 6 sidewalk hazard classes + 2 auxiliary privacy classes
│   ├── train.py               # YOLOv8n training script (416x416 mobile input)
│   └── export_onnx.py         # FP32 / INT8 ONNX export pipeline for onnxruntime-web
├── benchmarks/
│   ├── run_benchmarks.py      # End-to-end verification & latency/throughput suite
│   └── BENCHMARKS.md          # Recorded local benchmark metrics
├── db/
│   ├── 01_schema.sql          # PostGIS + pgRouting tables and GIST spatial indexes
│   └── 02_seed.sql            # Howard University sidewalk corridor and sample hazards
├── infra/
│   └── postgres/
│       └── Dockerfile         # PostgreSQL 16 with PostGIS 3 and pgRouting
├── docker-compose.yml         # Full 7-container local stack
└── .env.example               # Environment variable template
```

## Architecture Pipeline

1. **Edge-AI & Privacy (Browser):** A dedicated Web Worker executes quantized INT8 `YOLOv8n` via `onnxruntime-web` (WebGPU with WASM fallback) and blurs detected faces and license plates client-side before local persistence.
2. **Offline-First Sync:** The PWA caches its shell and vector tiles via a Service Worker, queues reports in IndexedDB with unique UUIDs (`Idempotency-Key`), and flushes automatically on reconnection.
3. **Async Queueing (RabbitMQ):** `POST /reports` validates input with Zod, enforces a `0.35` minimum confidence gate, and writes raw observations idempotently. Mid-confidence reports (`0.35–0.75`) route through `q.verify` (`ml-worker`); high-confidence reports (`>= 0.75`) route directly to `q.geospatial` (`geo-worker`). Unprocessable messages isolate in `q.dlq`.
4. **PostGIS Spatial Intelligence:** `geo-worker` snaps noisy mobile GPS onto the nearest sidewalk edge (`ST_ClosestPoint`), merges duplicates within 8 m (`ST_DWithin`), and updates length-scaled penalties modeled on Project Sidewalk (1–5 severity) and AccessMap.
5. **Accessible Routing & Open311:** `GET /route` runs `pgr_dijkstra` for `wheelchair`, `vision`, and `standard` profiles, excluding ADA/PROWAG Severity 5 impassable barriers (`cost = -1`) with fallback if isolated. `POST /hazards/:id/dispatch` submits verified hazards using Open311 GeoReport v2.

## Quickstart

```bash
cp .env.example .env
docker compose up -d --build
python3 benchmarks/run_benchmarks.py --api http://localhost:4000 --web http://localhost:5173
```

### Local Endpoints

- **React PWA:** `http://localhost:5173`
- **Fastify API:** `http://localhost:4000/health`
- **RabbitMQ Management:** `http://localhost:15672`
- **Open311 Mock:** `http://localhost:4011/georeport/v2/requests.json`

## Custom Edge YOLOv8 Weights

Train and export INT8 ONNX weights directly into the PWA:

```bash
python3 ml/train.py --data ml/dataset.yaml --imgsz 416
python3 ml/export_onnx.py --weights runs/detect/train/weights/best.pt --out-dir apps/web/public/models
```

When `apps/web/public/models/tactilepath-yolov8n-int8.onnx` is present, the Web Worker runs it automatically via WebGPU/WASM; otherwise it runs the built-in heuristic fallback analyzer.

## Verified Local Benchmarks

See [`benchmarks/BENCHMARKS.md`](benchmarks/BENCHMARKS.md) for methodology:

- **PostGIS MVT Vector Tiles (`ST_AsMVT`):** `2.03 ms` p50, `2.97 ms` p95
- **Wheelchair `pgRouting` Detour (`cost = -1` Sev 5 exclusion):** `4.12 ms` p50, `5.40 ms` p95
- **Concurrent Report Ingestion (40 burst reqs):** `167.0 req/s` (`25.0 ms` p50, `0%` duplicates, `0` DLQ messages)

## License

MIT
