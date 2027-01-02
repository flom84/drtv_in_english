import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test from "node:test";

import {
  clearCache,
  getCacheStats,
  getCachedCues,
  putCachedCues,
  sha256Hex,
} from "../src/background/cache.ts";

test("cache stores, retrieves, and clears cues", async () => {
  await clearCache();
  const hash = await sha256Hex("source-vtt");
  const cues = [{ start: 1, end: 2, text: "Hello" }];
  const identity = {
    episodeId: "episode-1",
    sourceVttHash: hash,
    provider: "libretranslate",
    model: "libretranslate",
    endpoint: "http://127.0.0.1:5000/translate",
  };

  await putCachedCues(identity, cues);

  assert.deepEqual(await getCachedCues(identity), cues);
  const stats = await getCacheStats();
  assert.equal(stats.entries, 1);
  assert.ok(stats.bytes > 0);

  await clearCache();
  assert.deepEqual(await getCacheStats(), { entries: 0, bytes: 0 });
});

test("cache key separates providers and endpoints", async () => {
  await clearCache();
  await putCachedCues(
    {
      episodeId: "episode-2",
      sourceVttHash: "hash",
      provider: "openai-compatible",
      model: "model-a",
      endpoint: "http://localhost:8080/v1/chat/completions",
    },
    [{ start: 0, end: 1, text: "Local" }]
  );

  assert.equal(
    await getCachedCues({
      episodeId: "episode-2",
      sourceVttHash: "hash",
      provider: "openai-compatible",
      model: "model-a",
      endpoint: "https://remote.example/v1/chat/completions",
    }),
    null
  );
});

test("cache keys remain distinct when fields contain separators", async () => {
  await clearCache();
  await putCachedCues(
    {
      episodeId: "episode|1",
      sourceVttHash: "hash",
      provider: "provider",
      model: "model",
      endpoint: "endpoint",
    },
    [{ start: 0, end: 1, text: "First" }]
  );
  await putCachedCues(
    {
      episodeId: "episode",
      sourceVttHash: "1|hash",
      provider: "provider",
      model: "model",
      endpoint: "endpoint",
    },
    [{ start: 0, end: 1, text: "Second" }]
  );

  assert.deepEqual(
    await getCachedCues({
      episodeId: "episode|1",
      sourceVttHash: "hash",
      provider: "provider",
      model: "model",
      endpoint: "endpoint",
    }),
    [{ start: 0, end: 1, text: "First" }]
  );
  assert.deepEqual(
    await getCachedCues({
      episodeId: "episode",
      sourceVttHash: "1|hash",
      provider: "provider",
      model: "model",
      endpoint: "endpoint",
    }),
    [{ start: 0, end: 1, text: "Second" }]
  );
  assert.equal((await getCacheStats()).entries, 2);
});

test("cache stats backfill metadata for legacy entries", async () => {
  await clearCache();
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("drtv-en-translations");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("translations", "readwrite");
    tx.objectStore("translations").put({
      key: "legacy-key",
      episodeId: "legacy",
      sourceVttHash: "hash",
      provider: "openai-compatible",
      model: "model",
      endpoint: "https://example.test",
      cuesJson: JSON.stringify([{ start: 0, end: 1, text: "Hello" }]),
      createdAt: Date.now(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();

  const stats = await getCacheStats();
  assert.equal(stats.entries, 1);
  assert.ok(stats.bytes > 0);
});

test("cache rejects malformed cue arrays", async () => {
  await clearCache();
  await assert.rejects(
    putCachedCues(
      {
        episodeId: "episode-invalid",
        sourceVttHash: "hash",
        provider: "provider",
        model: "model",
        endpoint: "endpoint",
      },
      [{ start: 2, end: 1, text: "Invalid" }] as unknown as Parameters<
        typeof putCachedCues
      >[1]
    ),
    /malformed cue array/
  );
  assert.deepEqual(await getCacheStats(), { entries: 0, bytes: 0 });
});

test("cache retains no more than the configured entry limit", async () => {
  await clearCache();
  for (let index = 0; index < 101; index++) {
    await putCachedCues(
      {
        episodeId: `episode-${index}`,
        sourceVttHash: "hash",
        provider: "provider",
        model: "model",
        endpoint: "endpoint",
      },
      [{ start: 0, end: 1, text: "Subtitle" }]
    );
  }

  assert.equal((await getCacheStats()).entries, 100);
});
