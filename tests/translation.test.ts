import assert from "node:assert/strict";
import test from "node:test";

import {
  buildLibreTranslateBatches,
  parseTranslations,
} from "../src/background/translate-llm.ts";
import { isCueArray } from "../src/background/cache.ts";
import type { Cue } from "../src/shared/types.ts";

test("LibreTranslate batches respect cue-count and byte limits", () => {
  const cues: Cue[] = [
    { start: 0, end: 1, text: "æ".repeat(30_000) },
    { start: 1, end: 2, text: "x".repeat(30_000) },
  ];

  const batches = buildLibreTranslateBatches(cues, 25, 48_000);
  assert.equal(batches.length, 2);
  assert.deepEqual(batches[0]?.targetIndices, [0]);
  assert.deepEqual(batches[1]?.targetIndices, [1]);
});

test("parseTranslations accepts only requested integer cue ids", () => {
  const parsed = parseTranslations(
    'prefix {"translations":{"2":"Two","99":"Ignored","bad":"Ignored"}} suffix',
    [2, 3],
  );

  assert.equal(parsed.get(2), "Two");
  assert.equal(parsed.has(3), false);
  assert.equal(parsed.has(99), false);
});

test("isCueArray rejects malformed cache entries", () => {
  assert.equal(
    isCueArray([{ start: 0, end: 1.2, text: "Hello" }]),
    true,
  );
  assert.equal(
    isCueArray([{ start: 1, end: 0.5, text: "Bad timings" }]),
    false,
  );
  assert.equal(isCueArray([{ start: 0, end: 1, text: 42 }]), false);
});
