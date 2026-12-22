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

  await putCachedCues(
    "episode-1",
    hash,
    "libretranslate",
    "libretranslate",
    "http://127.0.0.1:5000/translate",
    cues,
  );

  assert.deepEqual(
    await getCachedCues(
      "episode-1",
      hash,
      "libretranslate",
      "libretranslate",
      "http://127.0.0.1:5000/translate",
    ),
    cues,
  );
  const stats = await getCacheStats();
  assert.equal(stats.entries, 1);
  assert.ok(stats.bytes > 0);

  await clearCache();
  assert.deepEqual(await getCacheStats(), { entries: 0, bytes: 0 });
});

test("cache key separates providers and endpoints", async () => {
  await clearCache();
  await putCachedCues(
    "episode-2",
    "hash",
    "openai-compatible",
    "model-a",
    "http://localhost:8080/v1/chat/completions",
    [{ start: 0, end: 1, text: "Local" }],
  );

  assert.equal(
    await getCachedCues(
      "episode-2",
      "hash",
      "openai-compatible",
      "model-a",
      "https://remote.example/v1/chat/completions",
    ),
    null,
  );
});
