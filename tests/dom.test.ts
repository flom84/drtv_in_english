import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

test("getRequiredElement returns only the expected DOM element type", async () => {
  const dom = new JSDOM(
    "<!doctype html><input id='key'><button id='save'></button>",
  );
  const previousDocument = globalThis.document;
  const previousInput = globalThis.HTMLInputElement;

  Object.assign(globalThis, {
    document: dom.window.document,
    HTMLInputElement: dom.window.HTMLInputElement,
  });
  try {
    const { getRequiredElement } = await import("../src/shared/dom.ts");
    const input = getRequiredElement(
      "key",
      (element): element is HTMLInputElement =>
        element instanceof HTMLInputElement,
    );
    assert.equal(input.id, "key");
    assert.throws(
      () =>
        getRequiredElement(
          "save",
          (element): element is HTMLInputElement =>
            element instanceof HTMLInputElement,
        ),
      /missing or invalid #save/,
    );
    assert.throws(
      () =>
        getRequiredElement(
          "missing",
          (element): element is HTMLElement => Boolean(element),
        ),
      /missing or invalid #missing/,
    );
  } finally {
    Object.assign(globalThis, {
      document: previousDocument,
      HTMLInputElement: previousInput,
    });
  }
});
