import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

test("early bridge preserves the VTT message source for the background", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const previousWindow = globalThis.window;
  const globals = globalThis as unknown as Record<string, unknown>;
  const previousChrome = globals.chrome;
  const messages: unknown[] = [];

  Object.assign(globalThis, {
    window: dom.window,
    chrome: {
      runtime: {
        sendMessage: (message: unknown) => {
          messages.push(message);
          return Promise.resolve();
        },
      },
    },
  });

  try {
    await import("../src/content/early.ts");
    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        source: window,
        data: {
          source: "drtv-en",
          type: "vtt-url",
          url: "https://cdn.dr.dk/subtitle.vtt",
        },
      })
    );
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(messages, [
      {
        source: "drtv-en",
        type: "vtt-url",
        url: "https://cdn.dr.dk/subtitle.vtt",
      },
    ]);
  } finally {
    Object.assign(globalThis, {
      window: previousWindow,
      chrome: previousChrome,
    });
    dom.window.close();
  }
});
