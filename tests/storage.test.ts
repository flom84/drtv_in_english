import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  loadMaxParallel,
  loadProviderConfig,
  saveMaxParallel,
  saveProviderConfig,
  type ProviderConfig,
} from "../src/shared/storage.ts";

const originalChrome = (globalThis as any).chrome;

afterEach(() => {
  if (originalChrome === undefined) {
    delete (globalThis as any).chrome;
  } else {
    (globalThis as any).chrome = originalChrome;
  }
});

function installStorageMock(initial: Record<string, unknown> = {}) {
  const values = new Map(Object.entries(initial));
  (globalThis as any).chrome = {
    storage: {
      local: {
        get: async (key: string) => {
          const value = values.get(key);
          return value === undefined ? {} : { [key]: value };
        },
        set: async (entries: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(entries)) {
            values.set(key, value);
          }
        },
      },
    },
  };
  return values;
}

test("loadProviderConfig merges defaults and normalizes numeric values", async () => {
  installStorageMock({
    providerConfig: {
      provider: "openai",
      endpoint: "https://example.com/v1/responses",
      apiKey: "key",
      model: "test-model",
      batchSize: -4,
      contextWindow: 999,
      maxParallel: Number.NaN,
    },
  });

  const cfg = await loadProviderConfig();
  assert.equal(cfg.batchSize, 1);
  assert.equal(cfg.contextWindow, 100);
  assert.equal(cfg.maxParallel, 20);
});

test("loadProviderConfig rejects malformed stored fields", async () => {
  installStorageMock({
    providerConfig: {
      provider: "unknown-provider",
      endpoint: 42,
      apiKey: false,
      model: { name: "wrong-type" },
      batchSize: "many",
      contextWindow: null,
      maxParallel: Infinity,
    },
  });

  const cfg = await loadProviderConfig();
  assert.equal(cfg.provider, "alx");
  assert.equal(cfg.endpoint, "https://inference.alexandra.dk/v1/chat/completions");
  assert.equal(cfg.apiKey, "");
  assert.equal(cfg.model, "qwen3.5-397b");
  assert.equal(cfg.batchSize, 5);
  assert.equal(cfg.contextWindow, 6);
  assert.equal(cfg.maxParallel, 20);
});

test("provider config and endpoint-specific concurrency persist", async () => {
  const values = installStorageMock();
  const cfg: ProviderConfig = {
    provider: "openai",
    endpoint: "https://example.com/v1/responses",
    apiKey: "key",
    model: "test-model",
    batchSize: 5,
    contextWindow: 6,
    maxParallel: 20,
  };

  await saveProviderConfig(cfg);
  assert.deepEqual(await loadProviderConfig(), cfg);

  await saveMaxParallel("openai", "test-model", "https://example.com", 7);
  assert.equal(
    await loadMaxParallel(
      "openai",
      "test-model",
      "https://example.com",
    ),
    7,
  );
  assert.equal(values.size, 2);
});
