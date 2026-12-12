# TactilePath — Verified Local Benchmarks

Measured against the full 7-container Docker Compose stack (`postgres` + PostGIS/pgRouting, `rabbitmq`, `api`, `ml-worker`, `geo-worker`, `open311-mock`, `web`) using `python3 benchmarks/run_benchmarks.py`.

| Subsystem | Test | Measured Result |
| :--- | :--- | :--- |
| **Idempotency & Gate** | Confidence `< 0.35` rejection & duplicate UUID replay | `422` rejected; `202 -> 200` (`0%` duplicates) |
| **RabbitMQ + Workers** | Mid-confidence ML audit -> 8 m PostGIS spatial merge | `100%` delivered, `0` DLQ messages |
| **PostGIS Vector Tiles** | 30 fetches of Howard Univ tile (`15/9373/12532.mvt`, 448 B) | **`2.03 ms` p50**, **`2.97 ms` p95** |
| **Accessible Routing** | 20 runs of `pgRouting` wheelchair detour (`cost = -1` Sev 5 exclusion) | **`4.12 ms` p50**, **`5.40 ms` p95** |
| **Ingestion Burst** | 40 concurrent unique `POST /reports` requests (10 threads) | **`167.0 req/s`** (`25.0 ms` p50, `140.9 ms` p95) |

## Reproducing

```bash
docker compose up -d --build
python3 benchmarks/run_benchmarks.py --api http://localhost:4000 --web http://localhost:5173 --burst 40
```
