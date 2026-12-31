import assert from "node:assert/strict";
import test from "node:test";

import {
  extractEpisodeId,
  isCurrentEpisodeUrl,
  isFetchUrlMessage,
  isVttUrlMessage,
} from "../src/shared/messaging.ts";
import { isPortMessage } from "../src/shared/types.ts";

test("extractEpisodeId supports DR on-demand URLs", () => {
  assert.equal(
    extractEpisodeId("https://www.dr.dk/drtv/se/en-saga-i-flest-slag_12345"),
    "12345",
  );
  assert.equal(
    extractEpisodeId("https://www.dr.dk/drtv/episode/episode_67890"),
    "67890",
  );
});

test("extractEpisodeId rejects live, external, and malformed URLs", () => {
  assert.equal(
    extractEpisodeId("https://www.dr.dk/drtv/kanal/dr1"),
    null,
  );
  assert.equal(
    extractEpisodeId("https://example.com/drtv/episode/123"),
    null,
  );
  assert.equal(extractEpisodeId("not a url"), null);
});

test("isCurrentEpisodeUrl rejects stale episode URLs", () => {
  assert.equal(
    isCurrentEpisodeUrl(
      "https://www.dr.dk/drtv/se/en-saga-i-flest-slag_12345",
      "12345",
    ),
    true,
  );
  assert.equal(
    isCurrentEpisodeUrl(
      "https://www.dr.dk/drtv/se/en-saga-i-flest-slag_12345",
      "67890",
    ),
    false,
  );
});

test("isVttUrlMessage validates page-world message shape", () => {
  assert.equal(
    isVttUrlMessage({
      source: "drtv-en",
      type: "vtt-url",
      url: "https://cdn.dr.dk/subtitle.vtt",
    }),
    true,
  );
  assert.equal(
    isVttUrlMessage({
      source: "drtv-en",
      type: "vtt-url",
      url: 123,
    }),
    false,
  );
  assert.equal(isVttUrlMessage(null), false);
});

test("isFetchUrlMessage validates subtitle fetch requests", () => {
  assert.equal(isFetchUrlMessage({ type: "fetch-url", url: "https://dr.dk/a.vtt" }), true);
  assert.equal(isFetchUrlMessage({ type: "fetch-url", url: 12 }), false);
  assert.equal(isFetchUrlMessage([]), false);
});

test("isPortMessage validates discriminated port message payloads", () => {
  assert.equal(
    isPortMessage({
      type: "request-translate",
      episodeId: "123",
      playhead: 3.5,
    }),
    true,
  );
  assert.equal(isPortMessage({ type: "seek", time: Number.NaN }), false);
  assert.equal(isPortMessage({ type: "episode-active", episodeId: 2, url: "" }), false);
  assert.equal(isPortMessage({ type: "other" }), false);
});
