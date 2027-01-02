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

import type { Cue, CueSettings } from "../shared/types.js";

const DB_NAME = "drtv-en-translations";
const STORE = "translations";
const META_STORE = "translation-metadata";
const VERSION = 3;
const MAX_CACHE_ENTRIES = 100;
const CREATED_AT_INDEX = "createdAt";

let dbPromise: Promise<IDBDatabase> | undefined;

/** Serialized translation record stored in IndexedDB. */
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

/** Composite identity used to locate an episode translation. */
export interface CacheIdentity {
  episodeId: string;
  sourceVttHash: string;
  provider: string;
  model: string;
  endpoint: string;
}

/** Cached size metadata used for cache inspection and reconciliation. */
interface CacheMetadata {
  key: string;
  bytes: number;
  createdAt: number;
}

/**
 * Validate an unknown value as a complete cue array.
 *
 * @param value - Untrusted cached or external cue data.
 * @returns True when every cue and optional cue setting is valid.
 */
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
        typeof candidate.text === "string" &&
        (candidate.id === undefined || typeof candidate.id === "string") &&
        (candidate.vttText === undefined || typeof candidate.vttText === "string") &&
        (candidate.settings === undefined || isCueSettings(candidate.settings))
      );
    })
  );
}

/**
 * Validate optional WebVTT cue positioning settings.
 *
 * @param value - Untrusted cue settings object.
 * @returns True for a supported settings shape.
 */
function isCueSettings(value: unknown): value is CueSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const settings = value as Record<string, unknown>;
  const line = settings.line;
  const position = settings.position;

  return (
    (settings.vertical === undefined ||
      settings.vertical === "rl" ||
      settings.vertical === "lr") &&
    (line === undefined ||
      (typeof line === "object" &&
        line !== null &&
        !Array.isArray(line) &&
        "value" in line &&
        typeof line.value === "number" &&
        Number.isFinite(line.value) &&
        "snapToLines" in line &&
        typeof line.snapToLines === "boolean" &&
        (!("align" in line) ||
          line.align === "start" ||
          line.align === "center" ||
          line.align === "end"))) &&
    (position === undefined ||
      (typeof position === "object" &&
        position !== null &&
        !Array.isArray(position) &&
        "value" in position &&
        typeof position.value === "number" &&
        Number.isFinite(position.value) &&
        position.value >= 0 &&
        position.value <= 100 &&
        (!("align" in position) ||
          position.align === "line-left" ||
          position.align === "center" ||
          position.align === "line-right"))) &&
    (settings.size === undefined ||
      (typeof settings.size === "number" &&
        Number.isFinite(settings.size) &&
        settings.size >= 0 &&
        settings.size <= 100)) &&
    (settings.align === undefined ||
      settings.align === "start" ||
      settings.align === "center" ||
      settings.align === "end" ||
      settings.align === "left" ||
      settings.align === "right") &&
    (settings.region === undefined || typeof settings.region === "string")
  );
}

/**
 * Build the composite IndexedDB cache key.
 *
 * @param identity - Episode and provider identity.
 * @returns Stable serialized cache key.
 */
function makeKey(identity: CacheIdentity): string {
  return JSON.stringify([
    identity.episodeId,
    identity.sourceVttHash,
    identity.provider,
    identity.model,
    identity.endpoint,
  ]);
}

/** Open the translation database and migrate cache metadata when needed. */
function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: "key" });
      }
      const metadataStore = req.transaction?.objectStore(META_STORE);
      if (metadataStore && !metadataStore.indexNames.contains(CREATED_AT_INDEX)) {
        metadataStore.createIndex(CREATED_AT_INDEX, "createdAt");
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
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        if (dbPromise === opening) dbPromise = undefined;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  dbPromise = opening;
  void opening.catch(() => {
    if (dbPromise === opening) dbPromise = undefined;
  });
  return opening;
}

/**
 * Convert an aborted IndexedDB transaction into a descriptive error.
 *
 * @param tx - Aborted transaction.
 * @returns Error containing the transaction failure reason.
 */
function transactionAbortError(tx: IDBTransaction): Error {
  return new Error(
    `IndexedDB transaction aborted: ${tx.error?.message ?? "unknown reason"}`
  );
}

/**
 * Read a cached translation for a composite cache identity.
 *
 * @param identity - Episode, source, and provider identity.
 * @returns Valid cached cues, or null on a miss or invalid record.
 */
export async function getCachedCues(identity: CacheIdentity): Promise<Cue[] | null> {
  const db = await openDb();
  return new Promise<Cue[] | null>((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(makeKey(identity));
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
}

/**
 * Store a translated cue array and enforce the cache entry limit.
 *
 * @param identity - Episode, source, and provider identity.
 * @param cues - Valid translated cues to store.
 * @throws TypeError when cues are malformed.
 */
export async function putCachedCues(
  identity: CacheIdentity,
  cues: Cue[]
): Promise<void> {
  if (!isCueArray(cues)) {
    throw new TypeError("Cannot cache malformed cue array");
  }
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE, META_STORE], "readwrite");
    const entries = tx.objectStore(STORE);
    const metadataStore = tx.objectStore(META_STORE);
    const entry: CacheEntry = {
      key: makeKey(identity),
      ...identity,
      cuesJson: JSON.stringify(cues),
      createdAt: Date.now(),
    };
    const metadata: CacheMetadata = {
      key: entry.key,
      bytes: new TextEncoder().encode(entry.cuesJson).length,
      createdAt: entry.createdAt,
    };
    entries.put(entry);
    metadataStore.put(metadata);

    let retained = 0;
    const cleanup = metadataStore.index(CREATED_AT_INDEX).openCursor(null, "prev");
    cleanup.onsuccess = () => {
      const cursor = cleanup.result;
      if (!cursor) return;
      retained++;
      if (retained > MAX_CACHE_ENTRIES) {
        const oldMetadata = cursor.value as CacheMetadata;
        entries.delete(oldMetadata.key);
        cursor.delete();
      }
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(transactionAbortError(tx));
  });
}

/**
 * Return cache entry count and reconcile size metadata.
 *
 * @returns Entry count and serialized cue bytes.
 */
export async function getCacheStats(): Promise<{
  entries: number;
  bytes: number;
}> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE, META_STORE], "readwrite");
    const entriesStore = tx.objectStore(STORE);
    const metadataStore = tx.objectStore(META_STORE);
    const entryKeysReq = entriesStore.getAllKeys();
    const metadataReq = metadataStore.getAll();
    let entryCount = 0;
    let totalBytes = 0;
    let reconciled = false;

    const reconcile = () => {
      if (
        reconciled ||
        entryKeysReq.readyState !== "done" ||
        metadataReq.readyState !== "done"
      ) {
        return;
      }
      reconciled = true;
      const entryKeys = entryKeysReq.result as string[];
      const metadataByKey = new Map<string, CacheMetadata>();
      for (const metadata of metadataReq.result as CacheMetadata[]) {
        metadataByKey.set(metadata.key, metadata);
      }
      const entryKeySet = new Set(entryKeys);
      entryCount = entryKeys.length;

      for (const key of entryKeys) {
        const metadata = metadataByKey.get(key);
        if (metadata) {
          totalBytes += metadata.bytes;
          metadataByKey.delete(key);
          continue;
        }
        const entryReq = entriesStore.get(key);
        entryReq.onsuccess = () => {
          const entry = entryReq.result as CacheEntry | undefined;
          if (!entry) return;
          const repaired: CacheMetadata = {
            key: entry.key,
            bytes: new TextEncoder().encode(entry.cuesJson).length,
            createdAt: entry.createdAt,
          };
          totalBytes += repaired.bytes;
          metadataStore.put(repaired);
        };
      }
      for (const metadata of metadataByKey.values()) {
        if (!entryKeySet.has(metadata.key)) metadataStore.delete(metadata.key);
      }
    };

    entryKeysReq.onsuccess = reconcile;
    metadataReq.onsuccess = reconcile;
    tx.oncomplete = () => resolve({ entries: entryCount, bytes: totalBytes });
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(transactionAbortError(tx));
  });
}

/**
 * Remove all translations and cache metadata.
 */
export async function clearCache(): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE, META_STORE], "readwrite");
    tx.objectStore(STORE).clear();
    tx.objectStore(META_STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(transactionAbortError(tx));
  });
}

/**
 * Hash an arbitrary string with SHA-256.
 *
 * @param input - String to hash.
 * @returns Lowercase hexadecimal digest.
 */
export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const arr = Array.from(new Uint8Array(digest));
  return arr.map((b) => b.toString(16).padStart(2, "0")).join("");
}
