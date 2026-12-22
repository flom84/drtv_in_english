import assert from "node:assert/strict";
import test from "node:test";

import {
  parseSubtitleTracks,
  pickDanishTrack,
} from "../src/background/master-manifest.ts";

test("parseSubtitleTracks parses Danish and foreign tracks", () => {
  const tracks = parseSubtitleTracks(
    [
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Danish"',
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="text",NAME="Dansk",DEFAULT=NO,AUTOSELECT=YES,FORCED=NO,LANGUAGE="da",URI="danish.m3u8"',
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="text",NAME="Fremmedsprogstekster",DEFAULT=YES,LANGUAGE="da",URI="foreign.m3u8"',
    ].join("\n"),
  );

  assert.equal(tracks.length, 2);
  assert.equal(tracks[0]?.name, "Dansk");
  assert.equal(tracks[0]?.isDefault, false);
  assert.equal(tracks[1]?.uri, "foreign.m3u8");
});

test("pickDanishTrack prefers named Danish dialogue", () => {
  const tracks = [
    {
      uri: "foreign.m3u8",
      name: "Fremmedsprogstekster",
      language: "da",
      isDefault: true,
    },
    {
      uri: "danish.m3u8",
      name: "Dansk",
      language: "da",
      isDefault: false,
    },
  ];
  assert.equal(pickDanishTrack(tracks)?.uri, "danish.m3u8");
});

test("pickDanishTrack falls back to non-default and handles no Danish", () => {
  assert.equal(
    pickDanishTrack([
      { uri: "one.m3u8", name: "One", language: "en", isDefault: true },
    ]),
    undefined,
  );
  assert.equal(
    pickDanishTrack([
      { uri: "foreign.m3u8", name: "Foreign", language: "da", isDefault: true },
      { uri: "fallback.m3u8", name: "Fallback", language: "da", isDefault: false },
    ])?.uri,
    "fallback.m3u8",
  );
});
