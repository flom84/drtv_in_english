import assert from "node:assert/strict";
import test from "node:test";

import { parseM3u8Segments } from "../src/background/playlist.ts";

test("parseM3u8Segments extracts URI lines and ignores directives", () => {
  const body = [
    "#EXTM3U",
    "#EXT-X-TARGETDURATION:6",
    "",
    "segment_0.vtt",
    "#EXT-X-KEY:METHOD=AES-128",
    "../segment_1.vtt",
  ].join("\n");

  assert.deepEqual(parseM3u8Segments(body), [
    "segment_0.vtt",
    "../segment_1.vtt",
  ]);
});
