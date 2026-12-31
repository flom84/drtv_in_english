import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

test("options page surfaces save and cache-clear failures", async () => {
  const dom = new JSDOM(`<!doctype html>
    <html><body>
      <label for="apiKey"></label>
      <select id="provider"></select>
      <input id="endpoint">
      <input id="model">
      <input id="apiKey">
      <div id="status"></div>
      <div id="cacheStats"></div>
      <button id="save"></button>
      <button id="clearCache"></button>
    </body></html>`);
  const globals = globalThis as unknown as Record<string, unknown>;
  const previousGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLInputElement: globalThis.HTMLInputElement,
    HTMLSelectElement: globalThis.HTMLSelectElement,
    HTMLButtonElement: globalThis.HTMLButtonElement,
    HTMLDivElement: globalThis.HTMLDivElement,
    chrome: globals.chrome,
  };
  const config = {
    provider: "openai",
    endpoint: "https://api.example.test/v1",
    apiKey: "test-key",
    model: "test-model",
    batchSize: 5,
    contextWindow: 6,
    maxParallel: 20,
  };

  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLSelectElement: dom.window.HTMLSelectElement,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    HTMLDivElement: dom.window.HTMLDivElement,
    chrome: {
      storage: {
        local: {
          get: async () => ({ providerConfig: config }),
          set: async () => {
            throw new Error("storage write denied");
          },
        },
      },
      permissions: {
        request: async () => true,
      },
    },
  });

  try {
    await import("../src/options/options.ts");
    await new Promise((resolve) => setImmediate(resolve));

    dom.window.document.querySelector<HTMLButtonElement>("#save")!.click();
    await new Promise((resolve) => setImmediate(resolve));
    const status = dom.window.document.querySelector("#status");
    assert.match(status?.textContent ?? "", /Unable to save settings/);
    assert.match(status?.textContent ?? "", /storage write denied/);

    dom.window.document.querySelector<HTMLButtonElement>("#clearCache")!.click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(status?.textContent ?? "", /Unable to clear cache/);
  } finally {
    Object.assign(globalThis, previousGlobals);
    dom.window.close();
  }
});
