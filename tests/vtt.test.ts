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
    { start: 1.25, end: 4.5, text: "Hej verden Fortæl mig." },
    { start: 62, end: 64.25, text: "Tak." },
  ]);
});

test("parseVtt skips empty cues and handles bare CR line endings", () => {
  const vtt =
    "00:00:00.000 --> 00:00:01.000\r\n" +
    "   \r\n\r\n" +
    "00:00:02.000 --> 00:00:03.000\r" +
    "Hej";

  assert.deepEqual(parseVtt(vtt), [
    { start: 2, end: 3, text: "Hej" },
  ]);
});
