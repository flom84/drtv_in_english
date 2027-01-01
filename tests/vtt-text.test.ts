import assert from "node:assert/strict";
import test from "node:test";

import { encodeVttText, restoreVttText } from "../src/background/vtt-text.ts";

test("WebVTT markup and line breaks survive translation placeholders", () => {
  const source = "<v Esme><i>Hello</i>\nWorld</v>";
  const encoded = encodeVttText(source, 7);

  assert.notEqual(encoded.text, source);
  assert.equal(restoreVttText(encoded.text, encoded), source);
});

test("HTML-mode placeholders preserve WebVTT markup through HTML translation", () => {
  const source = "<i>Hello</i>\nWorld";
  const encoded = encodeVttText(source, 7, "html");
  const translated = encoded.text.replace("Hello", "Hej").replace("World", "Verden");

  assert.match(encoded.text, /<span class="__DRTV_VTT_7_/);
  assert.equal(restoreVttText(translated, encoded), "<i>Hej</i>\nVerden");
});

test("WebVTT restoration rejects missing, duplicated, or reordered placeholders", () => {
  const encoded = encodeVttText("<b>Hello</b>", 0);
  const [openingMarker, closingMarker] = encoded.replacements.map(
    ({ marker }) => marker
  );

  assert.equal(restoreVttText(encoded.text.replace(openingMarker!, ""), encoded), null);
  assert.equal(
    restoreVttText(
      encoded.text.replace(openingMarker!, `${openingMarker}${openingMarker}`),
      encoded
    ),
    null
  );
  const reordered = encoded.text
    .replace(openingMarker!, "__TEMP_MARKER__")
    .replace(closingMarker!, openingMarker!)
    .replace("__TEMP_MARKER__", closingMarker!);
  assert.equal(restoreVttText(reordered, encoded), null);
});

test("plain cue text does not require placeholder restoration", () => {
  const encoded = encodeVttText("Hello", 0);

  assert.equal(restoreVttText("Hej", encoded), "Hej");
});

test("punctuation is restored from the Danish cue", () => {
  const source = "Hello, world. Next.";
  const encoded = encodeVttText(source, 0);
  const translated = encoded.text
    .replace("Hello", "Hej")
    .replace("world", "verden")
    .replaceAll(",", ".")
    .replaceAll(".", ",");

  assert.equal(
    restoreVttText(translated, encoded),
    "Hej, verden. Next."
  );
});

test("semicolon stays before the following text", () => {
  const source = "First; second. End.";
  const encoded = encodeVttText(source, 0);
  const translated = encoded.text
    .replace("First", "Først")
    .replace("second", "andet")
    .replace("End", "Slut")
    .replaceAll(".", ";")
    .replaceAll(";", ".");

  assert.equal(
    restoreVttText(translated, encoded),
    "Først; andet. Slut."
  );
});

test("punctuation runs allow ellipsis but reject combinations", () => {
  assert.equal(
    restoreVttText("Wait,.; next", encodeVttText("Wait next", 0)),
    "Wait next"
  );
  const ellipsis = encodeVttText("Hold on...", 0);
  assert.equal(
    restoreVttText(ellipsis.text, ellipsis),
    "Hold on..."
  );
});
