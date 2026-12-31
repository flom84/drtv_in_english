import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

test("early bridge forwards messages and stops on synchronous runtime errors", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const previousWindow = globalThis.window;
  const globals = globalThis as unknown as Record<string, unknown>;
  const previousChrome = globals.chrome;
  const messages: unknown[] = [];
  const uncaughtErrors: string[] = [];
  let sendCalls = 0;
  let shouldThrow = false;

  Object.assign(globalThis, {
    window: dom.window,
    chrome: {
      runtime: {
        sendMessage: (message: unknown) => {
          sendCalls++;
          if (shouldThrow) {
            throw new Error("Extension context invalidated");
          }
          messages.push(message);
          return Promise.resolve();
        },
      },
    },
  });

  try {
    await import("../src/content/early.ts");
    const dispatchVttMessage = () =>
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
    dom.window.addEventListener("error", (event) => {
      uncaughtErrors.push(event.message);
      event.preventDefault();
    });

    dispatchVttMessage();
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(messages, [
      {
        source: "drtv-en",
        type: "vtt-url",
        url: "https://cdn.dr.dk/subtitle.vtt",
      },
    ]);

    shouldThrow = true;
    dispatchVttMessage();
    dispatchVttMessage();

    assert.deepEqual(uncaughtErrors, []);
    assert.equal(sendCalls, 2);
  } finally {
    Object.assign(globalThis, {
      window: previousWindow,
      chrome: previousChrome,
    });
    dom.window.close();
  }
});
