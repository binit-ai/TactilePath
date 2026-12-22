import { useCallback, useEffect, useRef, useState } from 'react';
import {
  API_URL,
  listQueuedReports,
  loadCachedHazards,
  queueReportOffline,
  saveCachedHazards,
  syncOutbox,
  type HazardClass,
  type HazardFeature,
  type QueuedReport
} from './lib/offlineQueue';
import { playAlertChime, speakText, vibrateWarning } from './lib/alerts';
import { blurPrivacyAreas } from './lib/privacyBlur';
import { HazardMap, type RouteOverlay } from './components/HazardMap';

interface Intersection {
  id: number;
  name: string;
  lon: number;
  lat: number;
}

interface RouteResult {
  profile: string;
  detourPercent: number;
  strictImpassableExcluded: boolean;
  accessibleRoute: { distanceM: number; streets: string[]; geometry: { type: 'LineString'; coordinates: number[][] } };
  shortestRoute: { distanceM: number; streets: string[]; geometry: { type: 'LineString'; coordinates: number[][] } };
  avoidedHazards: Array<{ id: string; hazard_class: string; description: string | null }>;
}

const HAZARD_LABELS: Record<HazardClass, string> = {
  curb_ramp_missing: 'Missing Curb Ramp',
  curb_ramp_damaged: 'Damaged Curb Ramp',
  tactile_paving_damaged: 'Broken Tactile Paving',
  surface_heave: 'Sidewalk Heave / Crack',
  sidewalk_obstruction: 'Blocked Sidewalk',
  missing_sidewalk: 'Missing Sidewalk'
};

const ALL_CLASS_LABELS: Record<string, string> = {
  ...HAZARD_LABELS,
  accessible_curb_ramp: 'Accessible Curb Ramp (Clear)',
  clear_sidewalk: 'Clear Sidewalk (No Hazard)'
};

export function App() {
  const [browserOnline, setBrowserOnline] = useState(navigator.onLine);
  const [simulateOffline, setSimulateOffline] = useState(false);
  const [hazards, setHazards] = useState<HazardFeature[]>([]);
  const [intersections, setIntersections] = useState<Intersection[]>([]);
  const [outbox, setOutbox] = useState<QueuedReport[]>([]);
  const [tileVersion, setTileVersion] = useState(1);
  const [statusMsg, setStatusMsg] = useState('');

  const [profile, setProfile] = useState<'wheelchair' | 'vision' | 'standard'>('wheelchair');
  const [fromIdx, setFromIdx] = useState(0);
  const [toIdx, setToIdx] = useState(2);
  const [routeResult, setRouteResult] = useState<RouteResult | null>(null);

  const workerRef = useRef<Worker | null>(null);
  const [aiBackend, setAiBackend] = useState('loading worker...');
  const [aiPreview, setAiPreview] = useState<{
    url: string;
    latencyMs: number;
    blurred: number;
    predictedLabel: string;
    isHazard: boolean;
    topPredictions: Array<{ label: string; confidence: number }>;
  } | null>(null);
  const [reportClass, setReportClass] = useState<HazardClass>('sidewalk_obstruction');
  const [reportLocIdx, setReportLocIdx] = useState(4);
  const [reportConf, setReportConf] = useState(0.85);
  const [reportNotes, setReportNotes] = useState('');

  useEffect(() => {
    const worker = new Worker(new URL('./workers/edgeDetector.worker.ts', import.meta.url), { type: 'module' });
    workerRef.current = worker;
    worker.onmessage = (e) => {
      if (e.data.type === 'READY') setAiBackend(String(e.data.backend));
    };
    worker.postMessage({ id: 'init', type: 'INIT' });
    return () => worker.terminate();
  }, []);

  async function scanBitmapWithEdgeAi(bitmap: ImageBitmap, hint?: HazardClass) {
    const c = document.createElement('canvas');
    c.width = Math.min(bitmap.width, 480);
    c.height = Math.round((bitmap.height / bitmap.width) * c.width);
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0, c.width, c.height);
    const rgba = ctx.getImageData(0, 0, c.width, c.height).data;

    const detected = await new Promise<{
      predictedClass: string;
      hazardClass: HazardClass | null;
      isHazard: boolean;
      confidence: number;
      topPredictions: Array<{ label: string; confidence: number }>;
      privacyBoxes: Array<[number, number, number, number]>;
      latencyMs: number;
      backend: string;
    }>((resolve) => {
      const w = workerRef.current!;
      const reqId = crypto.randomUUID();
      const onMsg = (e: MessageEvent) => {
        if (e.data.id === reqId && e.data.type === 'RESULT') {
          w.removeEventListener('message', onMsg);
          resolve(e.data.result);
        }
      };
      w.addEventListener('message', onMsg);
      w.postMessage({ id: reqId, type: 'SCAN', rgba, width: c.width, height: c.height, hint });
    });

    const redacted = await blurPrivacyAreas(bitmap, detected.privacyBoxes);
    const readableLabel = ALL_CLASS_LABELS[detected.predictedClass] || detected.predictedClass;
    if (detected.isHazard && detected.hazardClass) {
      setReportClass(detected.hazardClass);
      setReportConf(Math.min(0.99, Math.max(0.4, detected.confidence)));
    }
    setAiBackend(detected.backend);
    setAiPreview({
      url: redacted.previewUrl,
      latencyMs: detected.latencyMs,
      blurred: redacted.regionsBlurred,
      predictedLabel: readableLabel,
      isHazard: detected.isHazard,
      topPredictions: detected.topPredictions
    });
    const pct = Math.round(detected.confidence * 100);
    const msg = detected.isHazard
      ? `Edge-AI detected ${readableLabel} (${pct}%) in ${detected.latencyMs} ms. Privacy blur applied.`
      : `Edge-AI checked photo: ${readableLabel} (${pct}%) in ${detected.latencyMs} ms. No hazard auto-filed.`;
    setStatusMsg(msg);
    speakText(msg);
  }

  async function handlePhotoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    await scanBitmapWithEdgeAi(await createImageBitmap(file));
  }

  async function handleTestEdgeFrame() {
    const c = document.createElement('canvas');
    c.width = 416;
    c.height = 280;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#64748b';
    ctx.fillRect(0, 0, 416, 280);
    ctx.fillStyle = '#eab308';
    ctx.fillRect(90, 155, 230, 80);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(40, 200);
    ctx.lineTo(380, 180);
    ctx.stroke();
    await scanBitmapWithEdgeAi(await createImageBitmap(c), reportClass);
  }

  const isOnline = browserOnline && !simulateOffline;

  const refreshData = useCallback(async () => {
    setOutbox(await listQueuedReports());
    if (!isOnline) {
      setHazards(await loadCachedHazards());
      return;
    }
    try {
      const [hRes, iRes] = await Promise.all([
        fetch(`${API_URL}/hazards`),
        fetch(`${API_URL}/intersections`)
      ]);
      if (hRes.ok) {
        const fc = (await hRes.json()) as { features: HazardFeature[] };
        setHazards(fc.features || []);
        await saveCachedHazards(fc.features || []);
        setTileVersion((v) => v + 1);
      }
      if (iRes.ok) {
        const data = (await iRes.json()) as { intersections: Intersection[] };
        setIntersections(data.intersections || []);
      }
    } catch {
      setHazards(await loadCachedHazards());
    }
  }, [isOnline]);

  const handleSync = useCallback(async () => {
    const count = await syncOutbox(simulateOffline);
    setOutbox(await listQueuedReports());
    if (count > 0) {
      const msg = `Synced ${count} queued report(s) to RabbitMQ pipeline.`;
      setStatusMsg(msg);
      speakText(msg);
      setTimeout(() => void refreshData(), 900);
    }
  }, [simulateOffline, refreshData]);

  useEffect(() => {
    void refreshData();
  }, [refreshData]);

  useEffect(() => {
    const onOnline = () => { setBrowserOnline(true); void handleSync(); };
    const onOffline = () => setBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    const onSw = (e: MessageEvent) => {
      if (e.data?.type === 'SYNC_OUTBOX') void handleSync();
    };
    navigator.serviceWorker?.addEventListener('message', onSw);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      navigator.serviceWorker?.removeEventListener('message', onSw);
    };
  }, [handleSync]);

  useEffect(() => {
    if (isOnline) void handleSync();
  }, [isOnline, handleSync]);

  async function handleFindRoute() {
    if (intersections.length < 2) return;
    const start = intersections[fromIdx];
    const end = intersections[toIdx];
    const qs = new URLSearchParams({
      fromLat: String(start.lat),
      fromLon: String(start.lon),
      toLat: String(end.lat),
      toLon: String(end.lon),
      profile
    });
    const res = await fetch(`${API_URL}/route?${qs.toString()}`);
    if (!res.ok) return;
    const data = (await res.json()) as RouteResult;
    setRouteResult(data);
    const msg = `${profile} route ready: ${data.accessibleRoute.distanceM} meters, avoiding ${data.avoidedHazards.length} hazard(s).`;
    setStatusMsg(msg);
    speakText(msg);
  }

  async function handleSubmitReport(e: React.FormEvent) {
    e.preventDefault();
    const loc = intersections[reportLocIdx] || { lat: 38.9227, lon: -77.0200, name: '6th St & Howard Pl NW' };
    await queueReportOffline({
      hazardClass: reportClass,
      edgeConfidence: reportConf,
      lat: loc.lat,
      lon: loc.lon,
      notes: reportNotes || `${HAZARD_LABELS[reportClass]} near ${loc.name}`
    });
    setReportNotes('');
    setOutbox(await listQueuedReports());

    if (isOnline) {
      await handleSync();
    } else {
      const msg = 'Saved offline in IndexedDB! Toggle online to sync automatically.';
      setStatusMsg(msg);
      speakText(msg);
    }
  }

  async function handleDispatch311(hazardId: string) {
    const res = await fetch(`${API_URL}/hazards/${hazardId}/dispatch`, { method: 'POST' });
    if (!res.ok) return;
    const data = (await res.json()) as { open311Id: string };
    const msg = `Dispatched to City 311! Ticket ID: ${data.open311Id}`;
    setStatusMsg(msg);
    speakText(msg);
    await refreshData();
  }

  function handleTestAudioAlert() {
    const first = hazards[0];
    const label = first ? HAZARD_LABELS[first.properties.hazard_class] : 'Missing Curb Ramp';
    const sev = first ? first.properties.severity : 5;
    const msg = `Caution. ${label} 12 meters ahead. Severity ${sev} of 5.`;
    playAlertChime(sev);
    vibrateWarning(sev);
    speakText(msg);
    setStatusMsg(msg);
  }

  const routeOverlay: RouteOverlay | null = routeResult
    ? {
        accessibleGeometry: routeResult.accessibleRoute.geometry,
        shortestGeometry: routeResult.shortestRoute.geometry
      }
    : null;

  return (
    <div className="app">
      <div className="sr-only" role="status" aria-live="assertive" aria-atomic="true">
        {statusMsg}
      </div>

      <header className="topbar">
        <div>
          <h1>TactilePath</h1>
          <span className="sub">Offline-First Sidewalk Hazard Map &amp; Accessible Routing</span>
        </div>

        <div className="status-row">
          <span className={`pill ${isOnline ? 'online' : 'offline'}`}>
            {isOnline ? 'Online' : 'Offline Mode'}
          </span>
          <span className="pill">Queued Offline: {outbox.length}</span>
          <button
            type="button"
            className="btn"
            aria-pressed={simulateOffline}
            onClick={() => setSimulateOffline((v) => !v)}
          >
            {simulateOffline ? 'Go Online & Sync' : 'Simulate Offline'}
          </button>
          <button type="button" className="btn" onClick={handleTestAudioAlert}>
            Test Audio Alert
          </button>
        </div>
      </header>

      {statusMsg && <div className="banner">{statusMsg}</div>}

      <main id="main-content" className="layout">
        <aside className="sidebar">
          <section className="card" aria-label="Safe walking route finder">
            <h2>1. Safe Route Finder (pgRouting)</h2>
            <label className="field">
              <span>Accessibility Profile</span>
              <select value={profile} onChange={(e) => setProfile(e.target.value as 'wheelchair' | 'vision' | 'standard')}>
                <option value="wheelchair">Wheelchair (closes Sev 5 missing curb ramps)</option>
                <option value="vision">Blind / Low-Vision (avoids broken tactile domes)</option>
                <option value="standard">Standard Shortest Walk</option>
              </select>
            </label>
            <label className="field">
              <span>Start Corner</span>
              <select value={fromIdx} onChange={(e) => setFromIdx(Number(e.target.value))}>
                {intersections.map((c, i) => <option key={c.id} value={i}>{c.name}</option>)}
              </select>
            </label>
            <label className="field">
              <span>Destination Corner</span>
              <select value={toIdx} onChange={(e) => setToIdx(Number(e.target.value))}>
                {intersections.map((c, i) => <option key={c.id} value={i}>{c.name}</option>)}
              </select>
            </label>
            <button type="button" className="btn primary" onClick={() => void handleFindRoute()} disabled={!isOnline}>
              Find Safe Route
            </button>

            {routeResult && (
              <div className="route-summary">
                <div><strong>Safe:</strong> {routeResult.accessibleRoute.distanceM} m ({routeResult.accessibleRoute.streets.join(' → ')})</div>
                <div><strong>Shortest:</strong> {routeResult.shortestRoute.distanceM} m (+{routeResult.detourPercent}% detour)</div>
                <div><strong>Avoided:</strong> {routeResult.avoidedHazards.length > 0 ? routeResult.avoidedHazards.map((h) => h.hazard_class).join(', ') : 'None needed'}</div>
              </div>
            )}
          </section>

          <form className="card" onSubmit={handleSubmitReport} aria-label="Submit a sidewalk hazard">
            <h2>2. Edge-AI Capture &amp; Offline Report</h2>
            <div className="meta">Worker: {aiBackend}</div>
            <div className="status-row">
              <label className="btn" style={{ cursor: 'pointer' }}>
                Scan Photo / Camera
                <input type="file" accept="image/*" capture="environment" onChange={(e) => void handlePhotoUpload(e)} className="sr-only" />
              </label>
              <button type="button" className="btn" onClick={() => void handleTestEdgeFrame()}>
                Run Edge Test Frame
              </button>
            </div>
            {aiPreview && (
              <div className="route-summary">
                <img src={aiPreview.url} alt="Privacy-blurred hazard preview" style={{ width: '100%', maxHeight: 130, objectFit: 'cover', borderRadius: 6 }} />
                <div>
                  <strong>{aiPreview.isHazard ? 'Hazard:' : 'Clear:'}</strong> {aiPreview.predictedLabel}
                </div>
                <div className="meta">
                  {aiPreview.topPredictions.map((p) => `${ALL_CLASS_LABELS[p.label] || p.label} ${Math.round(p.confidence * 100)}%`).join(' · ')}
                </div>
                <div className="meta">{aiPreview.latencyMs} ms in Web Worker · {aiPreview.blurred} privacy area(s) blurred</div>
              </div>
            )}
            <label className="field">
              <span>Hazard Type</span>
              <select value={reportClass} onChange={(e) => setReportClass(e.target.value as HazardClass)}>
                {Object.entries(HAZARD_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <label className="field">
              <span>Near Intersection</span>
              <select value={reportLocIdx} onChange={(e) => setReportLocIdx(Number(e.target.value))}>
                {intersections.map((c, i) => <option key={c.id} value={i}>{c.name}</option>)}
              </select>
            </label>
            <label className="field">
              <span>Confidence Score ({Math.round(reportConf * 100)}%)</span>
              <input
                type="range"
                min="0.4"
                max="0.99"
                step="0.01"
                value={reportConf}
                onChange={(e) => setReportConf(Number(e.target.value))}
              />
            </label>
            <label className="field">
              <span>Notes</span>
              <input
                type="text"
                value={reportNotes}
                onChange={(e) => setReportNotes(e.target.value)}
                placeholder="e.g., Broken concrete lip near crosswalk"
              />
            </label>
            <button type="submit" className="btn primary">
              {isOnline ? 'Submit Report' : 'Save to Offline Queue (IndexedDB)'}
            </button>
          </form>

          <section className="card" aria-label="Mapped hazards list">
            <h2>3. Mapped Hazards ({hazards.length})</h2>
            <ul className="hazard-list">
              {hazards.map((h) => (
                <li key={h.id} className="hazard-item">
                  <div className="hazard-top">
                    <strong>{HAZARD_LABELS[h.properties.hazard_class] || h.properties.hazard_class}</strong>
                    <span className="tag">{h.properties.status}</span>
                  </div>
                  <div className="meta">
                    Sev {h.properties.severity}/5 · {h.properties.confirmations} report(s) · {Math.round(h.properties.confidence * 100)}%
                  </div>
                  {h.properties.description && <div className="meta">{h.properties.description}</div>}
                  {h.properties.status === 'ACTIVE' && (
                    <button
                      type="button"
                      className="btn small"
                      disabled={!isOnline}
                      onClick={() => void handleDispatch311(h.id)}
                    >
                      Dispatch to City 311
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </aside>

        <HazardMap tileVersion={tileVersion} routeOverlay={routeOverlay} />
      </main>
    </div>
  );
}

export default App;
