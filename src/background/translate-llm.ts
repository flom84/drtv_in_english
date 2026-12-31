// LLM subtitle translator with provider-specific API adapters:
//
//   - Anthropic       → POST /v1/messages
//   - OpenAI          → POST /v1/responses
//   - Gemini + compat → POST /v1/chat/completions
//
// Each batch translates `batchSize` cues with `contextWindow` cues of
// surround for ASR/idiom context. A pool of up to `maxParallel`
// batches run concurrently; each is yielded back through `onBatch` in
// completion order so the content script can stream cues. A failed
// batch falls back to original text (same as the Python backend),
// so one bad batch never kills the whole run.

import type { Cue } from "../shared/types.js";
import type { ProviderConfig } from "../shared/storage.js";
import { loadMaxParallel, saveMaxParallel } from "../shared/storage.js";
import { encodeVttText, restoreVttText } from "./vtt-text.js";

export interface TranslateLLMOptions {
  onBatch: (cues: Cue[]) => void;
  signal?: AbortSignal;
  // Returns the user's current playback position so we can translate
  // the cues they're about to hit first. Called fresh for each batch
  // pick, so a seek immediately reorders the queue.
  getPlayhead?: () => number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SYSTEM_PROMPT =
  "You are an expert translator and editor of Danish TV subtitles. " +
  "Your task is to: " +
  "1) Translate the corrected text into the requested target language. " +
  "2) Preserve the original meaning, speaker intent, and subtitle length. " +
  "3) Do not translate proper nouns (keep them as-is). " +
  "4) Preserve each __DRTV_VTT_...__ marker exactly once and in place. " +
  "5) Return ONLY the requested JSON object, with no extra prose.";

// Upper bound on a single provider call. Without this a silent
// connection death leaves the user staring at the buffering overlay
// for many minutes — the fetch never settles. 90s comfortably covers
// slow legitimate responses; anything longer is almost certainly hung.
const PROVIDER_TIMEOUT_MS = 90_000;
const LIBRE_TRANSLATE_MAX_REQUEST_BYTES = 48_000;

export function withTimeout(
  signal: AbortSignal | undefined,
  ms: number
): { signal: AbortSignal; cancel: () => void } {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(
    () => ctrl.abort(new Error(`provider request timed out after ${ms}ms`)),
    ms
  );
  return {
    signal: ctrl.signal,
    cancel: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

export async function translateWithLLM(
  cues: Cue[],
  cfg: ProviderConfig,
  opts: TranslateLLMOptions
): Promise<{ total: number; complete: boolean }> {
  if (cues.length === 0) return { total: 0, complete: true };

  const batchSize =
    cfg.provider === "libretranslate" ? Math.max(cfg.batchSize, 25) : cfg.batchSize;
  const batches =
    cfg.provider === "libretranslate"
      ? buildLibreTranslateBatches(cues, batchSize, LIBRE_TRANSLATE_MAX_REQUEST_BYTES)
      : buildBatches(cues, batchSize, cfg.contextWindow);
  console.log("[drtv-en/bg] translation plan", {
    provider: cfg.provider,
    cueCount: cues.length,
    batchSize,
    contextWindow: cfg.contextWindow,
    batchCount: batches.length,
  });

  // Load persisted maxParallel for this provider+model, or use configured value
  const persistedMaxParallel = await loadMaxParallel(
    cfg.provider,
    cfg.model,
    cfg.endpoint
  );
  // A local LibreTranslate instance is commonly single-worker; concurrent
  // requests can queue behind one another and make playback appear stuck.
  const currentConcurrency =
    cfg.provider === "libretranslate" ? 1 : (persistedMaxParallel ?? cfg.maxParallel);

  return runBatchPlan({
    cues,
    cfg,
    opts,
    batches,
    persistedMaxParallel,
    currentConcurrency,
  });
}

interface TranslationContext {
  cues: Cue[];
  cfg: ProviderConfig;
  opts: TranslateLLMOptions;
  batches: Batch[];
  persistedMaxParallel: number | null;
}

interface BatchAttempt {
  failedBatchIndices: number[];
  emitted: number;
}

async function runBatchPlan(
  context: TranslationContext & { currentConcurrency: number }
): Promise<{ total: number; complete: boolean }> {
  let emitted = 0;
  let pendingBatchIndices = context.batches.map((_, index) => index);
  while (context.currentConcurrency >= 1) {
    if (context.opts.signal?.aborted) break;
    const result = await attemptBatches(
      context,
      context.currentConcurrency,
      pendingBatchIndices
    );
    emitted += result.emitted;
    if (result.failedBatchIndices.length === 0) {
      return { total: emitted, complete: !context.opts.signal?.aborted };
    }
    if (context.currentConcurrency === 1) {
      const retry = await attemptBatches(context, 1, result.failedBatchIndices);
      emitted += retry.emitted;
      for (const batchIndex of retry.failedBatchIndices) {
        const fallbackCues = context.batches[batchIndex]!.targetIndices.map((index) => {
          const cue = context.cues[index]!;
          return { ...cue, text: cue.vttText ?? cue.text };
        });
        emitted += fallbackCues.length;
        context.opts.onBatch(fallbackCues);
      }
      return {
        total: emitted,
        complete:
          retry.failedBatchIndices.length === 0 && !context.opts.signal?.aborted,
      };
    }
    pendingBatchIndices = result.failedBatchIndices;
    context.currentConcurrency = Math.max(
      1,
      Math.floor(context.currentConcurrency / 2)
    );
    console.log(
      "[drtv-en/bg] reducing concurrency to",
      context.currentConcurrency,
      "due to failures"
    );
  }
  return { total: emitted, complete: false };
}

async function attemptBatches(
  context: TranslationContext,
  concurrency: number,
  batchIndices: number[]
): Promise<BatchAttempt> {
  const remaining = new Set(batchIndices);
  const failedBatchIndices = new Set<number>();
  let roundFailures = 0;
  let roundTotal = 0;
  let emitted = 0;

  const pickNext = (): number | undefined => {
    if (remaining.size === 0) return undefined;
    const playhead = context.opts.getPlayhead?.() ?? 0;
    let bestIndex: number | undefined;
    let bestDistance = Infinity;
    for (const batchIndex of remaining) {
      const indices = context.batches[batchIndex]!.targetIndices;
      const firstCue = context.cues[indices[0]!]!;
      const lastCue = context.cues[indices[indices.length - 1]!]!;
      const distance =
        firstCue.start <= playhead && playhead <= lastCue.end
          ? 0
          : firstCue.start >= playhead
            ? firstCue.start - playhead
            : (playhead - firstCue.start) * 10 + 1000;
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = batchIndex;
      }
    }
    if (bestIndex !== undefined) remaining.delete(bestIndex);
    return bestIndex;
  };

  console.log(
    "[drtv-en/bg] attempt concurrency",
    concurrency,
    "remaining batches",
    remaining.size
  );
  const workers = Array.from(
    { length: Math.min(concurrency, remaining.size) },
    async () => {
      while (remaining.size > 0) {
        if (context.opts.signal?.aborted) return;
        const batchIndex = pickNext();
        if (batchIndex === undefined) return;
        const { targetIndices, userPrompt } = context.batches[batchIndex]!;
        roundTotal++;
        let translations: Map<number, string> | null;
        try {
          translations = await runBatch(
            context.cfg,
            userPrompt,
            targetIndices,
            context.cues,
            context.opts.signal
          );
        } catch (error) {
          console.warn("[drtv-en/bg] batch failed", targetIndices, error);
          roundFailures++;
          failedBatchIndices.add(batchIndex);
          translations = null;
        }
        if (context.opts.signal?.aborted || translations === null) continue;
        const translatedCues = targetIndices.map((index) => {
          const cue = context.cues[index]!;
          const sourceText = cue.vttText ?? cue.text;
          const translatedText = translations.get(index)?.trim();
          if (!translatedText) return { ...cue, text: sourceText };
          const encodedText = encodeVttText(sourceText, index);
          const text = restoreVttText(translatedText, encodedText);
          if (text === null) {
            console.warn(
              "[drtv-en/bg] translation changed WebVTT markers; using original cue",
              index
            );
          }
          return {
            ...cue,
            text: text ?? sourceText,
          };
        });
        emitted += translatedCues.length;
        context.opts.onBatch(translatedCues);
      }
    }
  );
  await Promise.all(workers);

  const failureRate = roundTotal > 0 ? roundFailures / roundTotal : 0;
  const success = failureRate <= 0.5;
  console.log("[drtv-en/bg] concurrency round summary", {
    concurrency,
    roundTotal,
    roundFailures,
    failureRate,
    success,
  });
  if (success && context.persistedMaxParallel === null) {
    await saveMaxParallel(
      context.cfg.provider,
      context.cfg.model,
      context.cfg.endpoint,
      concurrency
    );
  }
  return { failedBatchIndices: [...failedBatchIndices], emitted };
}

interface Batch {
  targetIndices: number[];
  userPrompt: string;
}

export function buildLibreTranslateBatches(
  cues: Cue[],
  maxCueCount: number,
  maxRequestBytes: number
): Batch[] {
  const out: Batch[] = [];
  let targetIndices: number[] = [];
  let requestBytes = 0;
  const encoder = new TextEncoder();

  for (let i = 0; i < cues.length; i++) {
    const cueText = encodeVttText(cues[i]!.vttText ?? cues[i]!.text, i).text;
    const cueBytes = encoder.encode(cueText).length;
    if (
      targetIndices.length > 0 &&
      (targetIndices.length >= maxCueCount || requestBytes + cueBytes > maxRequestBytes)
    ) {
      out.push({ targetIndices, userPrompt: "" });
      targetIndices = [];
      requestBytes = 0;
    }

    targetIndices.push(i);
    requestBytes += cueBytes;
  }

  if (targetIndices.length > 0) {
    out.push({ targetIndices, userPrompt: "" });
  }
  return out;
}

export function buildBatches(
  cues: Cue[],
  batchSize: number,
  contextWindow: number
): Batch[] {
  const n = cues.length;
  const out: Batch[] = [];
  for (let start = 0; start < n; start += batchSize) {
    const end = Math.min(n, start + batchSize);
    const windowStart = Math.max(0, start - contextWindow);
    const windowEnd = Math.min(n, end + contextWindow);

    let numbered = "";
    for (let j = windowStart; j < windowEnd; j++) {
      const c = cues[j]!;
      const text = encodeVttText(c.vttText ?? c.text, j).text || "[no text]";
      numbered += `${j}: [${c.start.toFixed(3)} -> ${c.end.toFixed(3)}] ${text}\n`;
    }

    const targetIndices: number[] = [];
    for (let i = start; i < end; i++) targetIndices.push(i);
    const targetIds = targetIndices.join(", ");

    const userPrompt =
      `Translate the Danish subtitles to English. Output ONLY English text. ` +
      `Keep every __DRTV_VTT_...__ marker exactly as written.\n\n` +
      `Chunks (translate ONLY the chunks with ids ${targetIds}):\n\n` +
      `${numbered}` +
      `---\n` +
      `Return a JSON object of the form ` +
      `{"translations": {"<id>": "<corrected and translated text>", ...}} ` +
      `covering exactly the requested ids (${targetIds}).`;

    out.push({ targetIndices, userPrompt });
  }
  return out;
}

async function runBatch(
  cfg: ProviderConfig,
  userPrompt: string,
  targetIndices: number[],
  cues: Cue[],
  signal: AbortSignal | undefined
): Promise<Map<number, string>> {
  let translations: Map<number, string>;
  if (cfg.provider === "libretranslate") {
    translations = await callLibreTranslate(cfg, targetIndices, cues, signal);
  } else {
    const raw = await callProvider(cfg, userPrompt, signal);
    console.log("[drtv-en/bg] llm raw response (truncated):", raw?.slice(0, 500));
    translations = parseTranslations(raw, targetIndices);
    console.log(
      "[drtv-en/bg] llm parsed:",
      translations.size,
      "cues for target indices",
      targetIndices.join(", ")
    );
  }
  const missing = targetIndices.filter((idx) => !translations.get(idx)?.trim());
  if (missing.length > 0) {
    throw new Error(`translation response missing cue ids: ${missing.join(", ")}`);
  }
  return translations;
}

async function callProvider(
  cfg: ProviderConfig,
  userPrompt: string,
  signal: AbortSignal | undefined
): Promise<string> {
  const { signal: boundedSignal, cancel } = withTimeout(signal, PROVIDER_TIMEOUT_MS);
  try {
    switch (cfg.provider) {
      case "anthropic":
        return await callAnthropic(cfg, userPrompt, boundedSignal);
      case "openai":
        return await callOpenAIResponses(cfg, userPrompt, boundedSignal);
      case "gemini":
      case "alx":
      case "openai-compatible":
        return await callChatCompletions(cfg, userPrompt, boundedSignal);
      case "libretranslate":
        throw new Error("LibreTranslate must use its dedicated translation path");
      default:
        throw new Error(`unsupported provider: ${cfg.provider}`);
    }
  } finally {
    cancel();
  }
}

export async function callLibreTranslate(
  cfg: ProviderConfig,
  targetIndices: number[],
  cues: Cue[],
  signal: AbortSignal | undefined
): Promise<Map<number, string>> {
  const { signal: boundedSignal, cancel } = withTimeout(signal, PROVIDER_TIMEOUT_MS);

  try {
    const texts = targetIndices.map((idx) => {
      const cue = cues[idx]!;
      return encodeVttText(cue.vttText ?? cue.text, idx).text;
    });
    const response = await fetch(cfg.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: boundedSignal,
      body: JSON.stringify({
        q: texts.length === 1 ? texts[0]! : texts,
        source: "da",
        target: "en",
        format: "text",
        ...(cfg.apiKey ? { api_key: cfg.apiKey } : {}),
      }),
    });
    if (!response.ok) {
      const responseText = await response.text();
      if (
        targetIndices.length > 1 &&
        (response.status === 400 || response.status === 404 || response.status === 422)
      ) {
        const translated = new Map<number, string>();
        for (const index of targetIndices) {
          const single = await callLibreTranslate(cfg, [index], cues, signal);
          for (const [cueIndex, text] of single) {
            translated.set(cueIndex, text);
          }
        }
        return translated;
      }
      throw new Error(`libretranslate ${response.status}: ${responseText}`);
    }

    const data: unknown = await response.json();
    if (!isRecord(data)) {
      throw new Error("libretranslate response was not a JSON object");
    }
    if (
      typeof data.translatedText !== "string" &&
      !Array.isArray(data.translatedText)
    ) {
      throw new Error("libretranslate response did not contain translatedText");
    }

    const translatedTexts = Array.isArray(data.translatedText)
      ? data.translatedText
      : [data.translatedText];
    if (!translatedTexts.every((text) => typeof text === "string")) {
      throw new Error(
        "libretranslate returned invalid translatedText; every cue must be a string"
      );
    }
    if (translatedTexts.length !== targetIndices.length) {
      throw new Error(
        `libretranslate returned ${translatedTexts.length} cues for ${targetIndices.length}`
      );
    }

    const translated = new Map<number, string>();
    for (let i = 0; i < targetIndices.length; i++) {
      const text = translatedTexts[i]!.trim();
      if (text) translated.set(targetIndices[i]!, text);
    }
    return translated;
  } finally {
    cancel();
  }
}

export async function callAnthropic(
  cfg: ProviderConfig,
  userPrompt: string,
  signal: AbortSignal | undefined
): Promise<string> {
  const body = {
    model: cfg.model,
    max_tokens: 4096,
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: userPrompt }],
  };
  const res = await fetch(cfg.endpoint, {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      "x-api-key": cfg.apiKey,
      "anthropic-version": "2023-06-01",
      // Required when calling Anthropic from a browser-origin context.
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`anthropic ${res.status}: ${await res.text()}`);
  const data: unknown = await res.json();
  if (!isRecord(data) || !Array.isArray(data.content)) return "";
  const textBlock = data.content.find(
    (block) => isRecord(block) && block.type === "text"
  );
  const text =
    isRecord(textBlock) && typeof textBlock.text === "string" ? textBlock.text : "";
  return text;
}

export async function callOpenAIResponses(
  cfg: ProviderConfig,
  userPrompt: string,
  signal: AbortSignal | undefined
): Promise<string> {
  const body = {
    model: cfg.model,
    input: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: userPrompt },
    ],
    text: { format: { type: "json_object" } },
  };
  const res = await fetch(cfg.endpoint, {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`openai ${res.status}: ${await res.text()}`);
  const data: unknown = await res.json();
  if (!isRecord(data)) return "";
  if (typeof data.output_text === "string" && data.output_text) {
    return data.output_text;
  }
  if (Array.isArray(data.output)) {
    for (const item of data.output) {
      if (!isRecord(item) || !Array.isArray(item.content)) continue;
      for (const content of item.content) {
        if (
          isRecord(content) &&
          content.type === "output_text" &&
          typeof content.text === "string"
        ) {
          return content.text;
        }
      }
    }
  }
  return "";
}

export async function callChatCompletions(
  cfg: ProviderConfig,
  userPrompt: string,
  signal: AbortSignal | undefined
): Promise<string> {
  const body: Record<string, unknown> = {
    model: cfg.model,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: userPrompt },
    ],
  };
  if (cfg.provider === "alx") {
    body.chat_template_kwargs = { enable_thinking: false };
  }
  const res = await fetch(cfg.endpoint, {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`chat-completions ${res.status}: ${await res.text()}`);
  }
  const data: unknown = await res.json();
  if (!isRecord(data) || !Array.isArray(data.choices)) return "";
  const firstChoice = data.choices[0];
  if (!isRecord(firstChoice) || !isRecord(firstChoice.message)) return "";
  return typeof firstChoice.message.content === "string"
    ? firstChoice.message.content
    : "";
}

export function parseTranslations(
  raw: string,
  targetIndices: number[]
): Map<number, string> {
  const out = new Map<number, string>();
  if (!raw) {
    console.log("[drtv-en/bg] parseTranslations: empty raw");
    return out;
  }
  const json = extractJson(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    console.log(
      "[drtv-en/bg] parseTranslations: JSON parse failed, json=",
      json.slice(0, 200)
    );
    return out;
  }
  if (!parsed || typeof parsed !== "object") return out;
  if (!isRecord(parsed)) return out;
  const obj = parsed;
  const translations = isRecord(obj.translations) ? obj.translations : obj;
  const allow = new Set(targetIndices);
  for (const [key, value] of Object.entries(translations)) {
    const idx = Number(key);
    if (!Number.isInteger(idx) || !allow.has(idx)) continue;
    if (typeof value !== "string" || !value.trim()) continue;
    out.set(idx, value);
  }
  return out;
}

function extractJson(raw: string): string {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) return raw;
  return raw.slice(start, end + 1);
}
