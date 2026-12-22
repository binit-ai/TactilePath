import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

const rawApiUrl = (import.meta.env.VITE_API_URL || '/api').replace(/\/+$/, '');
export const API_URL = rawApiUrl.startsWith('/')
  ? `${window.location.origin}${rawApiUrl}`
  : rawApiUrl;

export type HazardClass =
  | 'curb_ramp_missing'
  | 'curb_ramp_damaged'
  | 'tactile_paving_damaged'
  | 'surface_heave'
  | 'sidewalk_obstruction'
  | 'missing_sidewalk';

export interface QueuedReport {
  id: string;
  hazardClass: HazardClass;
  edgeConfidence: number;
  lat: number;
  lon: number;
  notes: string;
  createdAt: string;
}

export interface HazardFeature {
  type: 'Feature';
  id: string;
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: {
    hazard_class: HazardClass;
    severity: number;
    status: string;
    confirmations: number;
    confidence: number;
    description: string | null;
  };
}

interface LocalDB extends DBSchema {
  outbox: { key: string; value: QueuedReport };
  cached_hazards: { key: string; value: HazardFeature };
}

let dbPromise: Promise<IDBPDatabase<LocalDB>> | null = null;

function getDb() {
  if (!dbPromise) {
    dbPromise = openDB<LocalDB>('tactilepath-local', 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('outbox')) {
          db.createObjectStore('outbox', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('cached_hazards')) {
          db.createObjectStore('cached_hazards', { keyPath: 'id' });
        }
      }
    });
  }
  return dbPromise;
}

export async function queueReportOffline(input: Omit<QueuedReport, 'id' | 'createdAt'>) {
  const db = await getDb();
  const report: QueuedReport = {
    ...input,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString()
  };
  await db.put('outbox', report);

  if ('serviceWorker' in navigator && 'SyncManager' in window) {
    try {
      const reg = await navigator.serviceWorker.ready;
      const syncReg = reg as ServiceWorkerRegistration & { sync?: { register: (t: string) => Promise<void> } };
      await syncReg.sync?.register('sync-reports');
    } catch {
      // Fall back to explicit online-event sync when Background Sync is unavailable.
    }
  }
  return report;
}

export async function listQueuedReports(): Promise<QueuedReport[]> {
  const db = await getDb();
  return db.getAll('outbox');
}

export async function syncOutbox(simulateOffline: boolean): Promise<number> {
  if (simulateOffline || !navigator.onLine) return 0;

  const db = await getDb();
  const items = await db.getAll('outbox');
  let synced = 0;

  for (const item of items) {
    try {
      const res = await fetch(`${API_URL}/reports`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': item.id
        },
        body: JSON.stringify({
          hazardClass: item.hazardClass,
          edgeConfidence: item.edgeConfidence,
          lat: item.lat,
          lon: item.lon,
          notes: item.notes
        })
      });

      // Both 202 (new) and 200 (idempotent duplicate) confirm server persistence.
      if (res.status === 202 || res.status === 200) {
        await db.delete('outbox', item.id);
        synced++;
      }
    } catch {
      // Retain failed items in IndexedDB for subsequent sync attempts.
    }
  }
  return synced;
}

export async function saveCachedHazards(features: HazardFeature[]) {
  const db = await getDb();
  const tx = db.transaction('cached_hazards', 'readwrite');
  await tx.store.clear();
  for (const f of features) await tx.store.put(f);
  await tx.done;
}

export async function loadCachedHazards(): Promise<HazardFeature[]> {
  const db = await getDb();
  return db.getAll('cached_hazards');
}
