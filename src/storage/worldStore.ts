import { ChunkManager } from '../engine/chunkManager';
import { normalizeSeed } from '../engine/seed';
import {
  CURRENT_WORLD_GEN_VERSION,
  Elevation,
  WorldRecord,
} from '../types/world';

const DB_NAME = 'isoterra_worlds_db';
const DB_VERSION = 1;
const STORE_NAME = 'worlds';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser.'));
      return;
    }

    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('lastPlayedAt', 'lastPlayedAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(req.error ?? new Error('Failed to open persistent world storage.'));
  });
}

function runTransaction<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return openDatabase().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, mode);
        const store = tx.objectStore(STORE_NAME);
        let resultValue: T;
        let hasResult = false;

        const req = fn(store);
        req.onsuccess = () => {
          resultValue = req.result;
          hasResult = true;
        };
        req.onerror = () => {
          reject(req.error ?? new Error('Storage request failed.'));
        };
        tx.oncomplete = () => {
          db.close();
          resolve(hasResult ? resultValue : (undefined as unknown as T));
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error ?? new Error('Storage transaction failed.'));
        };
        tx.onabort = () => {
          db.close();
          reject(tx.error ?? new Error('Storage transaction aborted.'));
        };
      })
  );
}

function createWorldId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `world_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function listSavedWorlds(): Promise<WorldRecord[]> {
  const records = await runTransaction<WorldRecord[]>('readonly', (store) =>
    store.getAll()
  );
  return [...(records ?? [])].sort((a, b) => b.lastPlayedAt - a.lastPlayedAt);
}

export async function createWorldFromManager(
  name: string,
  manager: ChunkManager
): Promise<WorldRecord> {
  const trimmedName = name.trim();
  if (!trimmedName) {
    throw new Error('World name is required.');
  }
  const spawn = manager.findNearestOpenTile(0, 0);
  const startZ: Elevation = manager.getElevationAt(spawn.x, spawn.y);
  const now = Date.now();

  const record: WorldRecord = {
    id: createWorldId(),
    name: trimmedName,
    seed: manager.seed,
    worldGenVersion: manager.worldGenVersion,
    createdAt: now,
    lastPlayedAt: now,
    playerX: spawn.x,
    playerY: spawn.y,
    playerZ: startZ,
  };

  await runTransaction('readwrite', (store) => store.add(record));
  return record;
}

export async function createWorld(name: string, rawSeed: number | string): Promise<WorldRecord> {
  const trimmedName = name.trim();
  if (!trimmedName) {
    throw new Error('World name is required.');
  }
  const seed = normalizeSeed(rawSeed);
  const manager = new ChunkManager(seed, CURRENT_WORLD_GEN_VERSION);
  manager.preloadAround(0, 0, 1);
  return createWorldFromManager(trimmedName, manager);
}

export async function getWorldById(id: string): Promise<WorldRecord | undefined> {
  return runTransaction<WorldRecord | undefined>('readonly', (store) => store.get(id));
}

export async function renameSavedWorld(id: string, newName: string): Promise<WorldRecord> {
  const trimmed = newName.trim();
  if (!trimmed) {
    throw new Error('World name cannot be empty.');
  }
  const existing = await getWorldById(id);
  if (!existing) {
    throw new Error('World not found.');
  }
  const updated: WorldRecord = {
    ...existing,
    name: trimmed,
  };
  await runTransaction('readwrite', (store) => store.put(updated));
  return updated;
}

export async function saveWorldProgress(
  id: string,
  playerX: number,
  playerY: number,
  playerZ: Elevation
): Promise<WorldRecord> {
  const existing = await getWorldById(id);
  if (!existing) {
    throw new Error('World record no longer exists.');
  }
  const updated: WorldRecord = {
    ...existing,
    playerX,
    playerY,
    playerZ,
    lastPlayedAt: Date.now(),
  };
  await runTransaction('readwrite', (store) => store.put(updated));
  return updated;
}

export async function deleteSavedWorld(id: string): Promise<void> {
  await runTransaction('readwrite', (store) => store.delete(id));
}
