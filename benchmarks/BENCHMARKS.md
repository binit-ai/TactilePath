# TactilePath — Verified Local & Edge-AI Benchmarks

## 1. Full-Stack Platform Benchmarks (7-Container Docker Compose Stack)

Measured against the live stack (`postgres` + PostGIS/pgRouting, `rabbitmq`, `api`, `ml-worker`, `geo-worker`, `open311-mock`, `web`) using `python3 benchmarks/run_benchmarks.py`.

| Subsystem | Test | Measured Result |
| :--- | :--- | :--- |
| **Idempotency & Gate** | Confidence `< 0.35` rejection & duplicate UUID replay | `422` rejected; `202 -> 200` (`0%` duplicates) |
| **RabbitMQ + Workers** | Mid-confidence ML audit -> 8 m PostGIS spatial merge | `100%` delivered, `0` DLQ messages |
| **PostGIS Vector Tiles** | 30 fetches of Howard Univ tile (`15/9373/12532.mvt`, 519 B) | **`1.77 ms` p50**, **`6.48 ms` p95** |
| **Accessible Routing** | 20 runs of `pgRouting` wheelchair detour (`cost = -1` Sev 5 exclusion) | **`3.95 ms` p50**, **`5.18 ms` p95** |
| **Ingestion Burst** | 40 concurrent unique `POST /reports` requests (10 threads) | **`192.5 req/s`** (`18.66 ms` p50, `116.68 ms` p95) |

## 2. Fine-Tuned Edge-AI Model (`YOLOv8n-cls` on Project Sidewalk)

Fine-tuned from `yolov8n-cls.pt` on **13,469** real Project Sidewalk street-view crops (`8,597` train / `2,433` val / `2,439` held-out test, official splits preserved with zero leakage) across 5 classes on an `NVIDIA RTX A5000` GPU (`21` epochs with `patience=8` early stopping; best weights from Epoch `13` in `311.2 s`).

| Model Variant | File Size | Held-Out Test Top-1 Acc (`n=2,439`) | Macro F1 | Server CPU Latency (p50 / p95) | Browser `onnxruntime-web` WASM (Warm, 1-Thread) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **FP32 ONNX** (`tactilepath-yolov8n-cls-fp32.onnx`) | `5.79 MB` | **`73.39%`** | **`74.33%`** | `6.20 ms` / `24.33 ms` | `38.0–51.7 ms` |
| **INT8 ONNX** (`tactilepath-yolov8n-cls-int8.onnx`, default PWA) | **`1.52 MB`** (`3.8x` smaller) | **`70.48%`** (`-2.91%`) | **`72.87%`** | `9.41 ms` / `9.99 ms` | `41.9–51.7 ms` |

### Per-Class Held-Out Test F1 (`n = 2,439`)

| Class | Role in App | Test Support | FP32 F1 (P / R) | INT8 F1 (P / R) |
| :--- | :--- | :---: | :---: | :---: |
| `accessible_curb_ramp` | Safe / Non-Hazard | 129 | **`0.9084`** (`0.934` / `0.884`) | **`0.9206`** (`0.943` / `0.899`) |
| `curb_ramp_missing` | Hazard (Sev 5 Wheelchair Blocker) | 797 | **`0.8542`** (`0.879` / `0.831`) | **`0.8232`** (`0.916` / `0.748`) |
| `surface_heave` | Hazard (Sidewalk Heave / Crack) | 620 | **`0.7297`** (`0.758` / `0.703`) | **`0.7069`** (`0.747` / `0.671`) |
| `sidewalk_obstruction` | Hazard (Blocked Sidewalk) | 443 | **`0.7089`** (`0.657` / `0.770`) | **`0.6908`** (`0.653` / `0.734`) |
| `clear_sidewalk` | Safe / Hard-Negative Control | 450 | **`0.5152`** (`0.504` / `0.527`) | **`0.5019`** (`0.436` / `0.591`) |

## Reproducing

```bash
# 1. Start stack and run live platform benchmarks
docker compose up -d --build
python3 benchmarks/run_benchmarks.py --api http://localhost:4000 --web http://localhost:5173 --burst 40

# 2. Reproduce YOLOv8n-cls dataset download, fine-tuning, ONNX export, and held-out evaluation (GPU recommended)
python3 ml/prepare_dataset.py --out-dir dataset --max-train-per-class 2000
python3 ml/train_cls.py --data dataset --epochs 25 --imgsz 224 --batch 64 --out-dir artifacts
```
