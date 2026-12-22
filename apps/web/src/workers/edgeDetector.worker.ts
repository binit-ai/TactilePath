/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web';
import type { HazardClass } from '../lib/offlineQueue';

export type ModelClass = HazardClass | 'accessible_curb_ramp' | 'clear_sidewalk';

export interface PredictionScore {
  label: ModelClass;
  confidence: number;
}

export interface ScanResult {
  predictedClass: ModelClass;
  hazardClass: HazardClass | null;
  isHazard: boolean;
  confidence: number;
  topPredictions: PredictionScore[];
  privacyBoxes: Array<[number, number, number, number]>;
  latencyMs: number;
  backend: string;
}

const DEFAULT_CLASSES: ModelClass[] = [
  'accessible_curb_ramp',
  'clear_sidewalk',
  'curb_ramp_missing',
  'sidewalk_obstruction',
  'surface_heave'
];

const HAZARD_SET = new Set<string>([
  'curb_ramp_missing',
  'curb_ramp_damaged',
  'tactile_paving_damaged',
  'surface_heave',
  'sidewalk_obstruction',
  'missing_sidewalk'
]);

// Prefer quantized INT8 on WASM for compact offline caching; fall back to FP32 (WebGPU/WASM).
const MODEL_CANDIDATES: Array<{ url: string; label: string; providers: ort.InferenceSession.ExecutionProviderConfig[] }> = [
  { url: '/models/tactilepath-yolov8n-cls-int8.onnx', label: 'YOLOv8n-cls INT8', providers: ['wasm'] },
  { url: '/models/tactilepath-yolov8n-cls-fp32.onnx', label: 'YOLOv8n-cls FP32', providers: ['webgpu', 'wasm'] }
];

let session: ort.InferenceSession | null = null;
let classNames: ModelClass[] = DEFAULT_CLASSES;
let inputSize = 224;
let backendName = 'fallback-analyzer (add .onnx to public/models/)';
let ready = false;

// Serve WASM runtime assets locally for offline inference; guard thread count when SharedArrayBuffer is unavailable.
ort.env.wasm.wasmPaths = '/ort/';
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;

async function initModel() {
  if (ready) return;
  ready = true;

  try {
    const metaRes = await fetch('/models/classes.json');
    if (metaRes.ok) {
      const meta = (await metaRes.json()) as { classes?: ModelClass[]; imgsz?: number };
      if (Array.isArray(meta.classes) && meta.classes.length > 0) classNames = meta.classes;
      if (typeof meta.imgsz === 'number' && meta.imgsz > 0) inputSize = meta.imgsz;
    }
  } catch {
    // Keep DEFAULT_CLASSES when metadata is unavailable.
  }

  for (const candidate of MODEL_CANDIDATES) {
    try {
      const check = await fetch(candidate.url, { method: 'HEAD' });
      if (!check.ok) continue;

      const providers = candidate.providers.filter((p) => p !== 'webgpu' || 'gpu' in navigator);
      if (providers.length === 0) providers.push('wasm');

      session = await ort.InferenceSession.create(candidate.url, { executionProviders: providers });
      const runtime = providers[0] === 'webgpu' ? 'WebGPU' : 'WASM';
      backendName = `${candidate.label} · onnxruntime-web (${runtime})`;
      return;
    } catch {
      session = null;
    }
  }
}

// Match ml/train_cls.py preprocess_yolov8_cls: center-crop square, bilinear resize, RGB [0, 1] NCHW.
function preprocessCenterCropBilinear(rgba: Uint8ClampedArray, width: number, height: number, size: number): Float32Array {
  const crop = Math.min(width, height);
  const left = Math.floor((width - crop) / 2);
  const top = Math.floor((height - crop) / 2);

  const area = size * size;
  const input = new Float32Array(3 * area);
  const scale = crop / size;

  for (let y = 0; y < size; y++) {
    const fy = (y + 0.5) * scale - 0.5;
    const y0 = Math.max(0, Math.min(crop - 1, Math.floor(fy)));
    const y1 = Math.min(crop - 1, y0 + 1);
    const wy = Math.max(0, Math.min(1, fy - y0));

    for (let x = 0; x < size; x++) {
      const fx = (x + 0.5) * scale - 0.5;
      const x0 = Math.max(0, Math.min(crop - 1, Math.floor(fx)));
      const x1 = Math.min(crop - 1, x0 + 1);
      const wx = Math.max(0, Math.min(1, fx - x0));

      const i00 = ((top + y0) * width + (left + x0)) * 4;
      const i10 = ((top + y0) * width + (left + x1)) * 4;
      const i01 = ((top + y1) * width + (left + x0)) * 4;
      const i11 = ((top + y1) * width + (left + x1)) * 4;

      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;

      const dst = y * size + x;
      input[dst] = (rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11) / 255;
      input[area + dst] = (rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11) / 255;
      input[2 * area + dst] = (rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11) / 255;
    }
  }

  return input;
}

// Ultralytics classification exports post-softmax probabilities; apply softmax only for raw logits.
function toProbabilities(raw: Float32Array): number[] {
  const vals = Array.from(raw);
  const sum = vals.reduce((a, b) => a + b, 0);
  const allNonNeg = vals.every((v) => v >= -1e-4);
  if (allNonNeg && Math.abs(sum - 1) < 0.02) {
    return vals.map((v) => Math.max(0, Math.min(1, v)));
  }
  const maxV = Math.max(...vals);
  const exps = vals.map((v) => Math.exp(v - maxV));
  const expSum = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / expSum);
}

async function runOnnx(rgba: Uint8ClampedArray, width: number, height: number): Promise<ScanResult> {
  const t0 = performance.now();
  const input = preprocessCenterCropBilinear(rgba, width, height, inputSize);
  const tensor = new ort.Tensor('float32', input, [1, 3, inputSize, inputSize]);

  const outputs = await session!.run({ [session!.inputNames[0]]: tensor });
  const out = outputs[session!.outputNames[0]];
  const probs = toProbabilities(out.data as Float32Array);

  const ranked: PredictionScore[] = classNames
    .map((label, idx) => ({
      label,
      confidence: Math.round((probs[idx] ?? 0) * 1000) / 1000
    }))
    .sort((a, b) => b.confidence - a.confidence);

  const top = ranked[0] || { label: 'clear_sidewalk' as ModelClass, confidence: 0 };
  const isHazard = HAZARD_SET.has(top.label);

  // Empty boxes signal privacyBlur.ts to apply its full-resolution upper-horizon redaction band.
  const privacyBoxes: Array<[number, number, number, number]> = [];

  return {
    predictedClass: top.label,
    hazardClass: isHazard ? (top.label as HazardClass) : null,
    isHazard,
    confidence: Math.round(top.confidence * 100) / 100,
    topPredictions: ranked.slice(0, 3),
    privacyBoxes,
    latencyMs: Math.round((performance.now() - t0) * 10) / 10,
    backend: backendName
  };
}

// Lightweight heuristic fallback when ONNX weights are absent from public/models/.
function runFallback(rgba: Uint8ClampedArray, width: number, height: number, hint?: HazardClass): ScanResult {
  const t0 = performance.now();
  let yellowHits = 0;
  let sharpEdges = 0;
  let total = 0;

  for (let y = 1; y < height - 1; y += 6) {
    for (let x = 1; x < width - 1; x += 6) {
      const i = (y * width + x) * 4;
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      if (r > 165 && g > 140 && b < 110) yellowHits++;
      if (Math.abs(r - rgba[i - 4]) > 38) sharpEdges++;
      total++;
    }
  }

  const yellowRatio = yellowHits / Math.max(total, 1);
  const edgeRatio = sharpEdges / Math.max(total, 1);

  let hazardClass: HazardClass = hint || 'surface_heave';
  if (!hint) {
    if (yellowRatio > 0.04) hazardClass = 'tactile_paving_damaged';
    else if (edgeRatio > 0.16) hazardClass = 'sidewalk_obstruction';
    else if (edgeRatio > 0.08) hazardClass = 'curb_ramp_damaged';
  }

  const confidence = Math.round(Math.min(0.92, Math.max(0.55, 0.6 + edgeRatio + yellowRatio)) * 100) / 100;
  return {
    predictedClass: hazardClass,
    hazardClass,
    isHazard: true,
    confidence,
    topPredictions: [{ label: hazardClass, confidence }],
    privacyBoxes: [],
    latencyMs: Math.round((performance.now() - t0) * 10) / 10,
    backend: backendName
  };
}

self.onmessage = async (event: MessageEvent) => {
  const { id, type, rgba, width, height, hint } = event.data;
  if (type === 'INIT') {
    await initModel();
    self.postMessage({ id, type: 'READY', backend: backendName });
    return;
  }
  if (type === 'SCAN') {
    await initModel();
    const result = session ? await runOnnx(rgba, width, height) : runFallback(rgba, width, height, hint);
    self.postMessage({ id, type: 'RESULT', result });
  }
};
