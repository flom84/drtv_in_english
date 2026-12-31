import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  callAnthropic,
  callChatCompletions,
  callLibreTranslate,
  callOpenAIResponses,
} from "../src/background/translate-llm.ts";
import type { ProviderConfig } from "../src/shared/storage.ts";
import type { Cue } from "../src/shared/types.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const base: ProviderConfig = {
  provider: "anthropic",
  endpoint: "https://example.test/translate",
  apiKey: "secret",
  model: "test-model",
  batchSize: 5,
  contextWindow: 6,
  maxParallel: 20,
};

test("Anthropic adapter sends its expected headers and extracts text", async () => {
  let request: RequestInit | undefined;
  globalThis.fetch = (async (_url, init) => {
    request = init;
    return new Response(
      JSON.stringify({ content: [{ type: "text", text: "Hej" }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  const text = await callAnthropic(base, "Translate", new AbortController().signal);
  assert.equal(text, "Hej");
  assert.equal(
    (request?.headers as Record<string, string>)["x-api-key"],
    "secret",
  );
});

test("OpenAI adapter supports output_text and output arrays", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ output_text: "Hello" }), {
      status: 200,
    })) as typeof fetch;
  assert.equal(
    await callOpenAIResponses(
      { ...base, provider: "openai" },
      "Translate",
      new AbortController().signal,
    ),
    "Hello",
  );

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        output: [{ content: [{ type: "output_text", text: "Array result" }] }],
      }),
      { status: 200 },
    )) as typeof fetch;
  assert.equal(
    await callOpenAIResponses(
      { ...base, provider: "openai" },
      "Translate",
      new AbortController().signal,
    ),
    "Array result",
  );
});

test("chat completions adapter extracts the first choice", async () => {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ choices: [{ message: { content: '{"translations":{}}' } }] }),
      { status: 200 },
    )) as typeof fetch;

  assert.equal(
    await callChatCompletions(
      { ...base, provider: "openai-compatible" },
      "Translate",
      new AbortController().signal,
    ),
    '{"translations":{}}',
  );
});

test("provider adapters reject malformed JSON response shapes", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ content: "not-an-array" }), {
      status: 200,
    })) as typeof fetch;
  assert.equal(
    await callAnthropic(base, "Translate", new AbortController().signal),
    "",
  );

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ output: "not-an-array" }), {
      status: 200,
    })) as typeof fetch;
  assert.equal(
    await callOpenAIResponses(
      { ...base, provider: "openai" },
      "Translate",
      new AbortController().signal,
    ),
    "",
  );

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: 42 } }] }), {
      status: 200,
    })) as typeof fetch;
  assert.equal(
    await callChatCompletions(
      { ...base, provider: "openai-compatible" },
      "Translate",
      new AbortController().signal,
    ),
    "",
  );

  globalThis.fetch = (async () =>
    new Response(JSON.stringify(["invalid", "shape"]), {
      status: 200,
    })) as typeof fetch;
  await assert.rejects(
    callLibreTranslate(
      { ...base, provider: "libretranslate" },
      [0],
      [{ start: 0, end: 1, text: "Hello" }],
      new AbortController().signal,
    ),
    /response was not a JSON object/,
  );
});

test("LibreTranslate adapter validates array responses", async () => {
  const cues: Cue[] = [
    { start: 0, end: 1, text: "Hello" },
    { start: 1, end: 2, text: "World" },
  ];
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ translatedText: ["Hej", "Verden"] }),
      { status: 200 },
    )) as typeof fetch;

  const translations = await callLibreTranslate(
    { ...base, provider: "libretranslate" },
    [0, 1],
    cues,
    new AbortController().signal,
  );
  assert.equal(translations.get(0), "Hej");
  assert.equal(translations.get(1), "Verden");

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ translatedText: ["Only one"] }), {
      status: 200,
    })) as typeof fetch;
  await assert.rejects(
    callLibreTranslate(
      { ...base, provider: "libretranslate" },
      [0, 1],
      cues,
      new AbortController().signal,
    ),
    /returned 1 cues for 2/,
  );
});

test("LibreTranslate falls back to scalar requests for incompatible arrays", async () => {
  const cues: Cue[] = [
    { start: 0, end: 1, text: "Hello" },
    { start: 1, end: 2, text: "World" },
  ];
  const bodies: unknown[] = [];
  let requestCount = 0;
  globalThis.fetch = (async (_url, init) => {
    requestCount++;
    bodies.push(JSON.parse(String(init?.body)));
    if (requestCount === 1) {
      return new Response("Array input unsupported", { status: 400 });
    }
    const body = JSON.parse(String(init?.body)) as { q: string };
    return new Response(
      JSON.stringify({ translatedText: body.q === "Hello" ? "Hej" : "Verden" }),
      { status: 200 },
    );
  }) as typeof fetch;

  const translations = await callLibreTranslate(
    { ...base, provider: "libretranslate" },
    [0, 1],
    cues,
    new AbortController().signal,
  );

  assert.equal(requestCount, 3);
  assert.equal(translations.get(0), "Hej");
  assert.equal(translations.get(1), "Verden");
  assert.equal(Array.isArray((bodies[1] as { q: unknown }).q), false);
});

test("provider adapters expose HTTP status and response body on failures", async () => {
  globalThis.fetch = (async () =>
    new Response("provider unavailable", { status: 503 })) as typeof fetch;

  await assert.rejects(
    callAnthropic(base, "Translate", new AbortController().signal),
    /anthropic 503: provider unavailable/,
  );
  await assert.rejects(
    callOpenAIResponses(
      { ...base, provider: "openai" },
      "Translate",
      new AbortController().signal,
    ),
    /openai 503: provider unavailable/,
  );
  await assert.rejects(
    callChatCompletions(
      { ...base, provider: "openai-compatible" },
      "Translate",
      new AbortController().signal,
    ),
    /chat-completions 503: provider unavailable/,
  );
  await assert.rejects(
    callLibreTranslate(
      { ...base, provider: "libretranslate" },
      [0],
      [{ start: 0, end: 1, text: "Hello" }],
      new AbortController().signal,
    ),
    /libretranslate 503: provider unavailable/,
  );
});
