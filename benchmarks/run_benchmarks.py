#!/usr/bin/env python3
"""End-to-end verification and performance benchmark suite using Python stdlib only."""

import argparse
import concurrent.futures
import json
import time
import urllib.error
import urllib.request
import uuid


def req_json(url: str, method: str = "GET", body: dict | None = None, headers: dict | None = None):
    hdrs = {"Accept": "application/json", **(headers or {})}
    data = json.dumps(body).encode("utf-8") if body is not None else None
    if data is not None:
        hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read()
            return resp.status, json.loads(raw.decode("utf-8")) if raw else {}, (time.perf_counter() - t0) * 1000
    except urllib.error.HTTPError as err:
        raw = err.read()
        return err.code, json.loads(raw.decode("utf-8")) if raw else {}, (time.perf_counter() - t0) * 1000


def req_bytes(url: str):
    t0 = time.perf_counter()
    with urllib.request.urlopen(url, timeout=15) as resp:
        raw = resp.read()
        return resp.status, len(raw), (time.perf_counter() - t0) * 1000


def pct(vals: list[float], p: float) -> float:
    s = sorted(vals)
    return round(s[min(len(s) - 1, int(round((p / 100.0) * (len(s) - 1))))], 2)


def main():
    parser = argparse.ArgumentParser(description="Benchmark live TactilePath stack")
    parser.add_argument("--api", default="http://localhost:4000")
    parser.add_argument("--web", default="http://localhost:5173")
    parser.add_argument("--burst", type=int, default=40)
    args = parser.parse_args()
    api = args.api.rstrip("/")
    web = args.web.rstrip("/")

    st, health, h_ms = req_json(f"{api}/health")
    assert st == 200 and health.get("status") == "ok"
    w_st, w_bytes, _ = req_bytes(f"{web}/")
    assert w_st == 200 and w_bytes > 0
    print(f"[PASS] API healthy ({h_ms:.1f} ms) & PWA live ({w_bytes} B)")

    st_low, _, _ = req_json(
        f"{api}/reports",
        method="POST",
        headers={"Idempotency-Key": str(uuid.uuid4())},
        body={"hazardClass": "surface_heave", "edgeConfidence": 0.20, "lat": 38.9227, "lon": -77.0219},
    )
    assert st_low == 422

    same_uuid = str(uuid.uuid4())
    sample = {
        "hazardClass": "surface_heave",
        "edgeConfidence": 0.62,
        "lat": 38.9247,
        "lon": -77.0209,
        "notes": "Benchmark test crack on Fairmont St NW",
    }
    st1, b1, _ = req_json(f"{api}/reports", method="POST", headers={"Idempotency-Key": same_uuid}, body=sample)
    st2, b2, _ = req_json(f"{api}/reports", method="POST", headers={"Idempotency-Key": same_uuid}, body=sample)
    assert st1 == 202 and b1.get("nextStage") == "ml_worker"
    assert st2 == 200 and b2.get("idempotent") is True
    print("[PASS] Confidence gate (422) & UUID idempotency replay (202 -> 200)")

    sample2 = {**sample, "edgeConfidence": 0.88, "lat": 38.92472, "lon": -77.02091}
    st3, _, _ = req_json(f"{api}/reports", method="POST", headers={"Idempotency-Key": str(uuid.uuid4())}, body=sample2)
    assert st3 == 202
    time.sleep(2.0)

    _, fc, _ = req_json(f"{api}/hazards")
    fairmont = [f for f in fc.get("features", []) if "Fairmont St NW" in (f["properties"].get("description") or "")]
    assert len(fairmont) == 1 and fairmont[0]["properties"]["confirmations"] >= 2
    print(f"[PASS] RabbitMQ ML + Geo 8m deduplication (confirmations={fairmont[0]['properties']['confirmations']})")

    mvt_times = []
    mvt_size = 0
    for _ in range(30):
        t_st, mvt_size, t_ms = req_bytes(f"{api}/tiles/hazards/15/9373/12532.mvt")
        assert t_st == 200 and mvt_size > 0
        mvt_times.append(t_ms)
    print(f"[BENCH] ST_AsMVT tile ({mvt_size} B): p50={pct(mvt_times, 50)} ms | p95={pct(mvt_times, 95)} ms")

    route_url = f"{api}/route?fromLat=38.9208&fromLon=-77.0219&toLat=38.9247&toLon=-77.0219&profile=wheelchair"
    route_times = []
    last_route = {}
    for _ in range(20):
        r_st, last_route, r_ms = req_json(route_url)
        assert r_st == 200 and last_route.get("strictImpassableExcluded") is True
        route_times.append(r_ms)
    print(
        f"[BENCH] pgRouting wheelchair ({last_route['accessibleRoute']['distanceM']} m vs "
        f"{last_route['shortestRoute']['distanceM']} m): p50={pct(route_times, 50)} ms | p95={pct(route_times, 95)} ms"
    )

    def send_one(i: int) -> float:
        s, _, ms = req_json(
            f"{api}/reports",
            method="POST",
            headers={"Idempotency-Key": str(uuid.uuid4())},
            body={
                "hazardClass": "surface_heave",
                "edgeConfidence": 0.85,
                "lat": 38.9247,
                "lon": -77.0209,
                "notes": f"Bench burst #{i}",
            },
        )
        assert s == 202
        return ms

    t0 = time.perf_counter()
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        ingest_times = list(ex.map(send_one, range(args.burst)))
    elapsed = time.perf_counter() - t0
    rps = round(args.burst / elapsed, 1)
    print(f"[BENCH] Ingestion burst ({args.burst} reqs): {rps} req/s | p50={pct(ingest_times, 50)} ms | p95={pct(ingest_times, 95)} ms")
    print("\nALL E2E CHECKS & BENCHMARKS PASSED!")


if __name__ == "__main__":
    main()
