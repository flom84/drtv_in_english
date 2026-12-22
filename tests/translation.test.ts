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

test("parseTranslations rejects malformed JSON and empty values", () => {
  assert.equal(parseTranslations("not json", [0]).size, 0);
  assert.equal(
    parseTranslations(
      '{"translations":{"0":"  ","1":"Hello","2":123}}',
      [0, 1, 2],
    ).get(1),
    "Hello",
  );
});

test("parseTranslations extracts JSON from surrounding model prose", () => {
  const parsed = parseTranslations(
    'Here is the result:\n{"translations":{"4":"Hej","5":"Farvel"}}\nThanks',
    [4, 5],
  );
  assert.equal(parsed.get(4), "Hej");
  assert.equal(parsed.get(5), "Farvel");
});

test("LibreTranslate batches keep a single oversized cue intact", () => {
  const cues: Cue[] = [
    { start: 0, end: 1, text: "x".repeat(60_000) },
  ];
  const batches = buildLibreTranslateBatches(cues, 25, 48_000);
  assert.deepEqual(batches.map((batch) => batch.targetIndices), [[0]]);
});
