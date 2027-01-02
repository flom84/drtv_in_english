import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  buildLibreTranslateBatches,
  buildBatches,
  parseTranslations,
  translateWithLLM,
  withTimeout,
} from "../src/background/translate-llm.ts";
import { isCueArray } from "../src/background/cache.ts";
import type { Cue } from "../src/shared/types.ts";
import { encodeVttText } from "../src/background/vtt-text.ts";

const globals = globalThis as unknown as Record<string, unknown>;
const originalChrome = globals.chrome;
const originalFetch = globalThis.fetch;

afterEach(() => {
  if (originalChrome === undefined) {
    delete globals.chrome;
  } else {
    globals.chrome = originalChrome;
  }
  globalThis.fetch = originalFetch;
});

test("LibreTranslate batches respect cue-count and byte limits", () => {
  const cues: Cue[] = [
    { start: 0, end: 1, text: "æ".repeat(30_000) },
    { start: 1, end: 2, text: "x".repeat(30_000) },
  ];

  const batches = buildLibreTranslateBatches(cues, 25, 48_000);
  assert.equal(batches.length, 2);
  assert.deepEqual(batches[0]?.targetIndices, [0]);
  assert.deepEqual(batches[1]?.targetIndices, [1]);
});

test("parseTranslations accepts only requested integer cue ids", () => {
  const parsed = parseTranslations(
    'prefix {"translations":{"2":"Two","99":"Ignored","bad":"Ignored"}} suffix',
    [2, 3]
  );

  assert.equal(parsed.get(2), "Two");
  assert.equal(parsed.has(3), false);
  assert.equal(parsed.has(99), false);
});

test("isCueArray rejects malformed cache entries", () => {
  assert.equal(isCueArray([{ start: 0, end: 1.2, text: "Hello" }]), true);
  assert.equal(
    isCueArray([
      {
        start: 0,
        end: 1.2,
        text: "Hello",
        id: "cue-1",
        settings: { position: { value: 40, align: "center" } },
        vttText: "<i>Hello</i>",
      },
    ]),
    true
  );
  assert.equal(
    isCueArray([
      {
        start: 0,
        end: 1.2,
        text: "Hello",
        settings: { align: "middle" },
      },
    ]),
    false
  );
  assert.equal(isCueArray([{ start: 1, end: 0.5, text: "Bad timings" }]), false);
  assert.equal(isCueArray([{ start: 0, end: 1, text: 42 }]), false);
});

test("parseTranslations rejects malformed JSON and empty values", () => {
  assert.equal(parseTranslations("not json", [0]).size, 0);
  assert.equal(
    parseTranslations('{"translations":{"0":"  ","1":"Hello","2":123}}', [0, 1, 2]).get(
      1
    ),
    "Hello"
  );
});

test("parseTranslations extracts JSON from surrounding model prose", () => {
  const parsed = parseTranslations(
    'Here is the result:\n{"translations":{"4":"Hej","5":"Farvel"}}\nThanks',
    [4, 5]
  );
  assert.equal(parsed.get(4), "Hej");
  assert.equal(parsed.get(5), "Farvel");
});

test("LibreTranslate batches keep a single oversized cue intact", () => {
  const cues: Cue[] = [{ start: 0, end: 1, text: "x".repeat(60_000) }];
  const batches = buildLibreTranslateBatches(cues, 25, 48_000);
  assert.deepEqual(
    batches.map((batch) => batch.targetIndices),
    [[0]]
  );
});

test("buildBatches limits targets and includes context window", () => {
  const cues: Cue[] = [
    { start: 0, end: 1, text: "One" },
    { start: 1, end: 2, text: "Two" },
    { start: 2, end: 3, text: "Three" },
  ];

  const batches = buildBatches(cues, 2, 1);
  assert.deepEqual(batches[0]?.targetIndices, [0, 1]);
  assert.match(batches[0]?.userPrompt ?? "", /ids 0, 1/);
  assert.match(batches[0]?.userPrompt ?? "", /1: \[1\.000 -> 2\.000\] Two/);
  assert.deepEqual(batches[1]?.targetIndices, [2]);
  assert.match(batches[1]?.userPrompt ?? "", /ids 2/);
});

test("buildBatches sends markup placeholders instead of raw cue tags", () => {
  const source = "<i>Hello</i>\nWorld";
  const encoded = encodeVttText(source, 0);
  const batch = buildBatches(
    [{ start: 0, end: 1, text: "Hello World", vttText: source }],
    1,
    0
  )[0]!;

  assert.ok(batch.userPrompt.includes(encoded.text));
  assert.ok(!batch.userPrompt.includes("<i>"));
});

test("translateWithLLM prioritizes containing, future, then past batches", async () => {
  globals.chrome = {
    storage: {
      local: {
        get: async () => ({}),
        set: async () => {},
      },
    },
  };
  globalThis.fetch = (async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      messages?: Array<{ content?: string }>;
    };
    const prompt = body.messages?.[1]?.content ?? "";
    const match = /ids (\d+)/.exec(prompt);
    assert.ok(match);
    const id = Number(match[1]);
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: { content: JSON.stringify({ translations: { [id]: `EN${id}` } }) },
          },
        ],
      }),
      { status: 200 }
    );
  }) as typeof fetch;

  const emitted: Cue[][] = [];
  const result = await translateWithLLM(
    Array.from({ length: 10 }, (_, index) => ({
      start: index * 10,
      end: index * 10 + 1,
      text: `Cue ${index}`,
    })),
    {
      provider: "openai-compatible",
      endpoint: "https://example.test/chat",
      apiKey: "key",
      model: "test-model",
      batchSize: 1,
      contextWindow: 0,
      maxParallel: 1,
    },
    {
      getPlayhead: () => 40.5,
      onBatch: (batch) => emitted.push(batch),
    }
  );

  assert.equal(result.complete, true);
  assert.deepEqual(
    emitted.flat().map((cue) => cue.text),
    ["EN4", "EN5", "EN6", "EN7", "EN8", "EN9", "EN3", "EN2", "EN1", "EN0"]
  );
});

test("translateWithLLM streams successful LibreTranslate cues", async () => {
  const values = new Map<string, unknown>();
  const encodedCue = encodeVttText("<i>One</i>\nTwo", 0, "html");
  globals.chrome = {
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
  globalThis.fetch = (async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      q: unknown;
      format: string;
    };
    assert.deepEqual(body.q, [encodedCue.text, "Two"]);
    assert.equal(body.format, "html");
    return new Response(
      JSON.stringify({
        translatedText: [
          encodedCue.text.replace("One", "One EN").replace("Two", "Two EN"),
          "Two EN",
        ],
      }),
      { status: 200 }
    );
  }) as typeof fetch;

  const emitted: Cue[][] = [];
  const result = await translateWithLLM(
    [
      {
        start: 0,
        end: 1,
        text: "One",
        id: "cue-1",
        settings: { position: { value: 35, align: "center" } },
        vttText: "<i>One</i>\nTwo",
      },
      { start: 1, end: 2, text: "Two" },
    ],
    {
      provider: "libretranslate",
      endpoint: "http://127.0.0.1:5000/translate",
      apiKey: "",
      model: "libretranslate",
      batchSize: 25,
      contextWindow: 0,
      maxParallel: 1,
    },
    { onBatch: (batch) => emitted.push(batch) }
  );

  assert.deepEqual(result, { total: 2, complete: true });
  assert.deepEqual(emitted.flat(), [
    {
      start: 0,
      end: 1,
      text: "<i>One EN</i>\nTwo EN",
      id: "cue-1",
      settings: { position: { value: 35, align: "center" } },
      vttText: "<i>One</i>\nTwo",
    },
    { start: 1, end: 2, text: "Two EN" },
  ]);
});

test("translateWithLLM does not emit source cues when translation batches fail", async () => {
  globals.chrome = {
    storage: {
      local: {
        get: async () => ({}),
        set: async () => {},
      },
    },
  };
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: '{"translations":{"0":"Translated"}}' } }],
      }),
      { status: 200 }
    )) as typeof fetch;

  const emitted: Cue[][] = [];
  const result = await translateWithLLM(
    [
      { start: 0, end: 1, text: "One", vttText: "<b>One</b>" },
      { start: 1, end: 2, text: "Two" },
    ],
    {
      provider: "openai-compatible",
      endpoint: "https://example.test/chat",
      apiKey: "key",
      model: "test-model",
      batchSize: 2,
      contextWindow: 0,
      maxParallel: 1,
    },
    { onBatch: (batch) => emitted.push(batch) }
  );

  assert.equal(result.complete, false);
  assert.equal(result.total, 0);
  assert.deepEqual(emitted, []);
});

test("translateWithLLM rejects translations that lose WebVTT markers", async () => {
  globals.chrome = {
    storage: {
      local: {
        get: async () => ({}),
        set: async () => {},
      },
    },
  };
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: '{"translations":{"0":"Translated"}}' } }],
      }),
      { status: 200 }
    )) as typeof fetch;

  const emitted: Cue[][] = [];
  const result = await translateWithLLM(
    [{ start: 0, end: 1, text: "One", vttText: "<b>One</b>" }],
    {
      provider: "openai-compatible",
      endpoint: "https://example.test/chat",
      apiKey: "key",
      model: "test-model",
      batchSize: 1,
      contextWindow: 0,
      maxParallel: 1,
    },
    { onBatch: (batch) => emitted.push(batch) }
  );

  assert.deepEqual(result, { total: 0, complete: false });
  assert.deepEqual(emitted, []);
});

test("translateWithLLM retries a failed batch at lower concurrency", async () => {
  globals.chrome = {
    storage: {
      local: {
        get: async () => ({}),
        set: async () => {},
      },
    },
  };
  let calls = 0;
  let retrySucceeded = false;
  globalThis.fetch = (async (_input, init) => {
    calls++;
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      messages?: Array<{ content?: string }>;
    };
    const prompt = body.messages?.[1]?.content ?? "";
    if (prompt.includes("Two") && !retrySucceeded) {
      retrySucceeded = true;
      return new Response("temporary failure", { status: 500 });
    }
    if (prompt.includes("One")) {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"translations":{"0":"One EN"}}' } }],
        }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: '{"translations":{"1":"Two EN"}}' } }],
      }),
      { status: 200 }
    );
  }) as typeof fetch;

  const emitted: Cue[][] = [];
  const result = await translateWithLLM(
    [
      { start: 0, end: 1, text: "One" },
      { start: 1, end: 2, text: "Two" },
    ],
    {
      provider: "openai-compatible",
      endpoint: "https://example.test/chat",
      apiKey: "key",
      model: "test-model",
      batchSize: 1,
      contextWindow: 0,
      maxParallel: 2,
    },
    { onBatch: (batch) => emitted.push(batch) }
  );

  assert.equal(result.complete, true);
  assert.ok(calls >= 3);
  assert.deepEqual(
    emitted.flat().map((cue) => cue.text),
    ["One EN", "Two EN"]
  );
});

test("translateWithLLM respects an already-aborted signal", async () => {
  globals.chrome = {
    storage: {
      local: {
        get: async () => ({}),
        set: async () => {},
      },
    },
  };
  const controller = new AbortController();
  controller.abort();
  let emitted = 0;
  const result = await translateWithLLM(
    [{ start: 0, end: 1, text: "Hello" }],
    {
      provider: "libretranslate",
      endpoint: "http://127.0.0.1:5000/translate",
      apiKey: "",
      model: "libretranslate",
      batchSize: 25,
      contextWindow: 0,
      maxParallel: 1,
    },
    {
      signal: controller.signal,
      onBatch: () => {
        emitted++;
      },
    }
  );

  assert.deepEqual(result, { total: 0, complete: false });
  assert.equal(emitted, 0);
});

test("withTimeout rejects after a short timeout and cleans up abort listeners", async () => {
  const controller = new AbortController();
  const timeout = withTimeout(controller.signal, 10);
  await assert.rejects(
    new Promise<void>((_resolve, reject) => {
      timeout.signal.addEventListener("abort", () => reject(timeout.signal.reason));
    }),
    /provider request timed out/
  );
  timeout.cancel();
});
