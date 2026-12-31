import assert from "node:assert/strict";
import test from "node:test";

import { encodeVttText, restoreVttText } from "../src/background/vtt-text.ts";

test("WebVTT markup and line breaks survive translation placeholders", () => {
  const source = "<v Esme><i>Hello</i>\nWorld</v>";
  const encoded = encodeVttText(source, 7);

  assert.notEqual(encoded.text, source);
  assert.equal(restoreVttText(encoded.text, encoded), source);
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
