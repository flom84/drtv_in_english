import assert from "node:assert/strict";
import test from "node:test";

import {
  chooseBestPlaylist,
  deriveMasterUrl,
  type TabSubs,
} from "../src/background/vtt-sniffer.ts";

test("chooseBestPlaylist prefers the HardOfHearing Danish track", () => {
  const subs: TabSubs = {
    masterUrl: undefined,
    playlists: new Set([
      "https://cdn.dr.dk/subtitles/Fremmed-sprog/playlist.m3u8",
      "https://cdn.dr.dk/subtitles/Foreign_HardOfHearing-da/playlist.m3u8",
    ]),
    segments: new Set(),
  };
  assert.equal(
    chooseBestPlaylist(subs),
    "https://cdn.dr.dk/subtitles/Foreign_HardOfHearing-da/playlist.m3u8",
  );
});

test("deriveMasterUrl derives the DR master manifest from a segment", () => {
  const subs: TabSubs = {
    masterUrl: undefined,
    playlists: new Set(),
    segments: new Set([
      "https://cdn.dr.dk/subtitles/show/episode/segment_0.vtt",
    ]),
  };
  assert.equal(
    deriveMasterUrl(subs),
    "https://cdn.dr.dk/subtitles/show/episode/stream_fmp4/master_manifest.m3u8",
  );
});
