// IndexedDB-backed cache of completed translations.
//
// Keyed by (episodeId, sourceVttHash, provider, model, endpoint) so that:
//   - if DR re-issues the Danish VTT for an episode, hash mismatch
//     forces a re-translate;
//   - switching providers/models gives you that provider's translation
//     without clobbering the previous one.
//
// chrome.storage.local has a 10MB quota; translations easily exceed
// that. IDB has no fixed quota.

import type { Cue } from "../shared/types.js";

const DB_NAME = "drtv-en-translations";
const STORE = "translations";
const META_STORE = "translation-metadata";
const VERSION = 2;
const MAX_CACHE_ENTRIES = 100;

export interface CacheEntry {
  key: string; // composite key — see makeKey
  episodeId: string;
  sourceVttHash: string;
  provider: string;
  model: string;
  endpoint: string;
  cuesJson: string;
  createdAt: number;
}

interface CacheMetadata {
  key: string;
  bytes: number;
  createdAt: number;
}

export function isCueArray(value: unknown): value is Cue[] {
  return (
    Array.isArray(value) &&
    value.every((cue) => {
      if (!cue || typeof cue !== "object") return false;
      const candidate = cue as Record<string, unknown>;
      return (
        typeof candidate.start === "number" &&
        Number.isFinite(candidate.start) &&
        typeof candidate.end === "number" &&
        Number.isFinite(candidate.end) &&
        candidate.end >= candidate.start &&
        typeof candidate.text === "string"
      );
    })
  );
}

function makeKey(
  episodeId: string,
  hash: string,
  provider: string,
  model: string,
  endpoint: string,
): string {
  return JSON.stringify([episodeId, hash, provider, model, endpoint]);
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: "key" });
      }
      const tx = req.transaction;
      if (tx) {
        const entriesReq = tx.objectStore(STORE).getAll();
        entriesReq.onsuccess = () => {
          for (const entry of entriesReq.result as CacheEntry[]) {
            const metadata: CacheMetadata = {
              key: entry.key,
              bytes: new TextEncoder().encode(entry.cuesJson).length,
              createdAt: entry.createdAt,
            };
            tx.objectStore(META_STORE).put(metadata);
          }
        };
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function transactionAbortError(tx: IDBTransaction): Error {
  return new Error(
    `IndexedDB transaction aborted: ${tx.error?.message ?? "unknown reason"}`,
  );
}

export async function getCachedCues(
  episodeId: string,
  hash: string,
  provider: string,
  model: string,
  endpoint: string,
): Promise<Cue[] | null> {
  const db = await openDb();
  try {
    return await new Promise<Cue[] | null>((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(
        makeKey(episodeId, hash, provider, model, endpoint),
      );
      req.onsuccess = () => {
        const entry = req.result as CacheEntry | undefined;
        if (!entry) return resolve(null);
        try {
          const parsed: unknown = JSON.parse(entry.cuesJson);
          if (!isCueArray(parsed)) {
            resolve(null);
            return;
          }
          resolve(parsed);
        } catch {
          resolve(null);
        }
      };
      req.onerror = () => reject(req.error);
      tx.onabort = () => reject(transactionAbortError(tx));
    });
  } finally {
    db.close();
  }
}

export async function putCachedCues(
  episodeId: string,
  hash: string,
  provider: string,
  model: string,
  endpoint: string,
  cues: Cue[],
): Promise<void> {
  if (!isCueArray(cues)) {
    throw new TypeError("Cannot cache malformed cue array");
  }
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE, META_STORE], "readwrite");
      const entry: CacheEntry = {
        key: makeKey(episodeId, hash, provider, model, endpoint),
        episodeId,
        sourceVttHash: hash,
        provider,
        model,
        endpoint,
        cuesJson: JSON.stringify(cues),
        createdAt: Date.now(),
      };
      const metadata: CacheMetadata = {
        key: entry.key,
        bytes: new TextEncoder().encode(entry.cuesJson).length,
        createdAt: entry.createdAt,
      };
      tx.objectStore(STORE).put(entry);
      tx.objectStore(META_STORE).put(metadata);
      const cleanup = tx.objectStore(STORE).getAll();
      cleanup.onsuccess = () => {
        const entries = (cleanup.result as CacheEntry[]).sort(
          (a, b) => b.createdAt - a.createdAt,
        );
        for (const oldEntry of entries.slice(MAX_CACHE_ENTRIES)) {
          tx.objectStore(STORE).delete(oldEntry.key);
          tx.objectStore(META_STORE).delete(oldEntry.key);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(transactionAbortError(tx));
    });
  } finally {
    db.close();
  }
}

export async function getCacheStats(): Promise<{
  entries: number;
  bytes: number;
}> {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction([STORE, META_STORE], "readwrite");
      const entriesReq = tx.objectStore(STORE).getAll();
      const metadataReq = tx.objectStore(META_STORE).getAll();
      let stats: { entries: number; bytes: number } | null = null;
      entriesReq.onsuccess = () => {
        const entries = (entriesReq.result ?? []) as CacheEntry[];
        const metadataByKey = new Map<string, CacheMetadata>();
        stats = {
          entries: entries.length,
          bytes: entries.reduce(
            (total, entry) =>
              total + new TextEncoder().encode(entry.cuesJson).length,
            0,
          ),
        };
        const reconcile = () => {
          const metadataEntries = metadataReq.result as
            | CacheMetadata[]
            | undefined;
          for (const metadata of metadataEntries ?? []) {
            metadataByKey.set(metadata.key, metadata);
          }
          for (const entry of entries) {
            let metadata = metadataByKey.get(entry.key);
            if (!metadata) {
              metadata = {
                key: entry.key,
                bytes: new TextEncoder().encode(entry.cuesJson).length,
                createdAt: entry.createdAt,
              };
              tx.objectStore(META_STORE).put(metadata);
            }
          }
          for (const metadata of metadataByKey.values()) {
            if (!entries.some((entry) => entry.key === metadata.key)) {
              tx.objectStore(META_STORE).delete(metadata.key);
            }
          }
        };
        if (metadataReq.readyState === "done") reconcile();
        else metadataReq.onsuccess = reconcile;
      };
      tx.oncomplete = () => {
        resolve(stats ?? { entries: 0, bytes: 0 });
      };
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(transactionAbortError(tx));
    });
  } finally {
    db.close();
  }
}

export async function clearCache(): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE, META_STORE], "readwrite");
      tx.objectStore(STORE).clear();
      tx.objectStore(META_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(transactionAbortError(tx));
    });
  } finally {
    db.close();
  }
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const arr = Array.from(new Uint8Array(digest));
  return arr.map((b) => b.toString(16).padStart(2, "0")).join("");
}
