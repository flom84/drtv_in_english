import assert from "node:assert/strict";
import test from "node:test";

import {
  fetchCuesFromPlaylist,
  parseM3u8Segments,
} from "../src/background/playlist.ts";

test("parseM3u8Segments extracts URI lines and ignores directives", () => {
  const body = [
    "#EXTM3U",
    "#EXT-X-TARGETDURATION:6",
    "",
    "segment_0.vtt",
    "#EXT-X-KEY:METHOD=AES-128",
    "../segment_1.vtt",
  ].join("\n");

  assert.deepEqual(parseM3u8Segments(body), ["segment_0.vtt", "../segment_1.vtt"]);
});

test("fetchCuesFromPlaylist parses segments as they arrive and deduplicates cues", async () => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const originalChrome = globals.chrome;
  const resources: Record<string, string> = {
    "https://cdn.example/episode/playlist.m3u8":
      "#EXTM3U\nsegment_0.vtt\nsegment_1.vtt",
    "https://cdn.example/episode/segment_0.vtt":
      "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nFirst\n",
    "https://cdn.example/episode/segment_1.vtt":
      "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nFirst\n\n00:00:03.000 --> 00:00:04.000\nSecond\n",
  };
  globals.chrome = {
    runtime: { lastError: null },
    tabs: {
      sendMessage(
        _tabId: number,
        message: { url: string },
        callback: (response: string) => void
      ) {
        callback(resources[message.url] ?? "");
      },
    },
  };

  try {
    const cues = await fetchCuesFromPlaylist(
      1,
      "https://cdn.example/episode/playlist.m3u8",
      new AbortController().signal
    );
    assert.deepEqual(
      cues.map((cue) => [cue.start, cue.text]),
      [
        [1, "First"],
        [3, "Second"],
      ]
    );
  } finally {
    if (originalChrome === undefined) delete globals.chrome;
    else globals.chrome = originalChrome;
  }
});
