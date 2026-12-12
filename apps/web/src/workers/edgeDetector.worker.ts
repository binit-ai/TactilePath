/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web';
import type { HazardClass } from '../lib/offlineQueue';

const MODEL_URL = '/models/tactilepath-yolov8n-int8.onnx';
const INPUT_SIZE = 416;

// Class order matches ml/dataset.yaml (6 hazard classes + 2 privacy classes).
const CLASS_NAMES: Array<HazardClass | 'privacy_face' | 'privacy_license_plate'> = [
  'curb_ramp_missing',
  'curb_ramp_damaged',
  'tactile_paving_damaged',
  'surface_heave',
  'sidewalk_obstruction',
  'missing_sidewalk',
  'privacy_face',
  'privacy_license_plate'
];

let session: ort.InferenceSession | null = null;
let backendName = 'fallback-analyzer (no INT8 ONNX model mounted)';
let ready = false;

async function initModel() {
  if (ready) return;
  ready = true;
  try {
    const check = await fetch(MODEL_URL, { method: 'HEAD' });
    if (!check.ok) return;

    const providers: ort.InferenceSession.ExecutionProviderConfig[] = [];
    if ('gpu' in navigator) providers.push('webgpu');
    providers.push('wasm');

    session = await ort.InferenceSession.create(MODEL_URL, { executionProviders: providers });
    backendName = 'gpu' in navigator ? 'onnxruntime-web (WebGPU)' : 'onnxruntime-web (WASM)';
  } catch {
    session = null;
  }
}

async function runOnnx(rgba: Uint8ClampedArray, width: number, height: number) {
  const t0 = performance.now();

  const input = new Float32Array(3 * INPUT_SIZE * INPUT_SIZE);
  for (let y = 0; y < INPUT_SIZE; y++) {
    const sy = Math.min(height - 1, Math.floor((y * height) / INPUT_SIZE));
    for (let x = 0; x < INPUT_SIZE; x++) {
      const sx = Math.min(width - 1, Math.floor((x * width) / INPUT_SIZE));
      const p = (sy * width + sx) * 4;
      const dst = y * INPUT_SIZE + x;
      input[dst] = rgba[p] / 255;
      input[INPUT_SIZE * INPUT_SIZE + dst] = rgba[p + 1] / 255;
      input[2 * INPUT_SIZE * INPUT_SIZE + dst] = rgba[p + 2] / 255;
    }
  }

  const tensor = new ort.Tensor('float32', input, [1, 3, INPUT_SIZE, INPUT_SIZE]);
  const outputs = await session!.run({ [session!.inputNames[0]]: tensor });
  const out = outputs[session!.outputNames[0]];
  const data = out.data as Float32Array;
  const [, channels, boxes] = out.dims;

  let bestClass: HazardClass = 'surface_heave';
  let bestScore = 0;
  const privacyBoxes: Array<[number, number, number, number]> = [];

  for (let i = 0; i < boxes; i++) {
    let topScore = 0;
    let topIdx = 0;
    for (let c = 4; c < Math.min(channels, 4 + CLASS_NAMES.length); c++) {
      const score = data[c * boxes + i];
      if (score > topScore) {
        topScore = score;
        topIdx = c - 4;
      }
    }
    if (topScore < 0.35) continue;

    const label = CLASS_NAMES[topIdx];
    const cx = (data[0 * boxes + i] / INPUT_SIZE) * width;
    const cy = (data[1 * boxes + i] / INPUT_SIZE) * height;
    const bw = (data[2 * boxes + i] / INPUT_SIZE) * width;
    const bh = (data[3 * boxes + i] / INPUT_SIZE) * height;

    if (label === 'privacy_face' || label === 'privacy_license_plate') {
      privacyBoxes.push([
        Math.max(0, Math.round(cx - bw / 2)),
        Math.max(0, Math.round(cy - bh / 2)),
        Math.round(bw),
        Math.round(bh)
      ]);
    } else if (topScore > bestScore) {
      bestScore = topScore;
      bestClass = label;
    }
  }

  return {
    hazardClass: bestClass,
    confidence: Math.round(Math.max(bestScore, 0.45) * 100) / 100,
    privacyBoxes,
    latencyMs: Math.round((performance.now() - t0) * 10) / 10,
    backend: backendName
  };
}

// Heuristic fallback when custom ONNX weights are not mounted in public/models/.
function runFallback(rgba: Uint8ClampedArray, width: number, height: number, hint?: HazardClass) {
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
    hazardClass,
    confidence,
    privacyBoxes: [[0, 0, width, Math.round(height * 0.18)] as [number, number, number, number]],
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
