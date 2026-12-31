import assert from "node:assert/strict";
import test from "node:test";

import { parseVtt } from "../src/background/vtt-parser.ts";

test("parseVtt handles CRLF, timestamps, tags, and cue spacing", () => {
  const vtt =
    "WEBVTT\r\n\r\n" +
    "00:00:01.250 --> 00:00:04.500 align:start\r\n" +
    "Hej <b>verden</b>\r\n" +
    "Fortæl mig.\r\n\r\n" +
    "00:01:02.000 --> 00:01:04.250\r\n" +
    "Tak.\r\n";

  assert.deepEqual(parseVtt(vtt), [
    {
      start: 1.25,
      end: 4.5,
      text: "Hej verden Fortæl mig.",
      vttText: "Hej <b>verden</b>\nFortæl mig.",
      settings: { align: "start" },
    },
    {
      start: 62,
      end: 64.25,
      text: "Tak.",
      vttText: "Tak.",
    },
  ]);
});

test("parseVtt skips empty cues and handles bare CR line endings", () => {
  const vtt =
    "00:00:00.000 --> 00:00:01.000\r\n" +
    "   \r\n\r\n" +
    "00:00:02.000 --> 00:00:03.000\r" +
    "Hej";

  assert.deepEqual(parseVtt(vtt), [{ start: 2, end: 3, text: "Hej", vttText: "Hej" }]);
});

test("parseVtt supports short timestamps, cue ids, and cue settings", () => {
  const vtt =
    "WEBVTT\n\n" +
    "NOTE generated subtitle segment\nignored content\n\n" +
    "cue-1\n" +
    "00:11.000 --> 00:13.500 vertical:rl line:10%,start position:40%,center size:60% align:end region:bottom\n" +
    "<v Esme>Hello\n<b>world</b></v>\n";

  assert.deepEqual(parseVtt(vtt), [
    {
      start: 11,
      end: 13.5,
      text: "Hello world",
      id: "cue-1",
      settings: {
        vertical: "rl",
        line: { value: 10, snapToLines: false, align: "start" },
        position: { value: 40, align: "center" },
        size: 60,
        align: "end",
        region: "bottom",
      },
      vttText: "<v Esme>Hello\n<b>world</b></v>",
    },
  ]);
});

test("parseVtt ignores invalid cue timing and setting values", () => {
  const vtt =
    "WEBVTT\n\n" +
    "00:60.000 --> 00:61.000\nInvalid seconds\n\n" +
    "00:02.000 --> 00:01.000\nReversed timing\n\n" +
    "00:00:02.000 --> 00:00:03.000 line:101% position:-1% size:101% align:middle\nValid cue\n";

  assert.deepEqual(parseVtt(vtt), [
    {
      start: 2,
      end: 3,
      text: "Valid cue",
      vttText: "Valid cue",
    },
  ]);
});
