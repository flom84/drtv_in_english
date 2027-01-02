// LLM subtitle translator with provider-specific API adapters:
//
//   - Anthropic       → POST /v1/messages
//   - OpenAI          → POST /v1/responses
//   - Gemini + compat → POST /v1/chat/completions
//
// Each batch translates `batchSize` cues with `contextWindow` cues of
// surround for ASR/idiom context. A pool of up to `maxParallel`
// batches run concurrently; each is yielded back through `onBatch` in
// completion order so the content script can stream cues. Failed
// batches are retried and reported incomplete; source text is never
// emitted as though it had been translated.

import type { Cue } from "../shared/types.js";
import type { ProviderConfig } from "../shared/storage.js";
import { loadMaxParallel, saveMaxParallel } from "../shared/storage.js";
import { encodeVttText, restoreVttText } from "./vtt-text.js";

/** Options controlling translation streaming and cancellation. */
export interface TranslateLLMOptions {
  onBatch: (cues: Cue[]) => void;
  signal?: AbortSignal;
  // Returns the user's current playback position so we can translate
  // the cues they're about to hit first. Called fresh for each batch
  // pick, so a seek immediately reorders the queue.
  getPlayhead?: () => number;
}

/**
 * Narrow an unknown value to a non-array record.
 *
 * @param value - Value to inspect.
 * @returns True when value is a record object.
 */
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
  "5) Use periods, commas, and semicolons only as standalone punctuation. " +
  "Do not create combinations of them; use ... only for ellipsis. " +
  "6) Return ONLY the requested JSON object, with no extra prose.";

// Upper bound on a single provider call. Without this a silent
// connection death leaves the user staring at the buffering overlay
// for many minutes — the fetch never settles. 90s comfortably covers
// slow legitimate responses; anything longer is almost certainly hung.
const PROVIDER_TIMEOUT_MS = 90_000;
const LIBRE_TRANSLATE_MAX_REQUEST_BYTES = 48_000;

/**
 * Combine an external abort signal with a provider timeout.
 *
 * @param signal - Optional caller cancellation signal.
 * @param ms - Timeout duration in milliseconds.
 * @returns Combined abort signal and cleanup callback.
 */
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

/**
 * Translate cue batches through the configured provider.
 *
 * @param cues - Source cues to translate.
 * @param cfg - Provider configuration.
 * @param opts - Streaming and cancellation options.
 * @returns Emitted cue count and overall completion status.
 */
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

/** Shared state for a batch translation plan. */
interface TranslationContext {
  cues: Cue[];
  cfg: ProviderConfig;
  opts: TranslateLLMOptions;
  batches: Batch[];
  persistedMaxParallel: number | null;
}

/** Result of one batch execution attempt. */
interface BatchAttempt {
  failedBatchIndices: number[];
  emitted: number;
}

/** Active batches ordered by source cue start time. */
class BatchQueue {
  private ranges: Array<{ batchIndex: number; start: number; end: number }>;
  private capacity = 1;
  private counts: Int32Array;
  private maxEnds: Float64Array;

  constructor(context: TranslationContext, batchIndices: number[]) {
    this.ranges = batchIndices
      .map((batchIndex) => {
        const indices = context.batches[batchIndex]!.targetIndices;
        return {
          batchIndex,
          start: context.cues[indices[0]!]!.start,
          end: context.cues[indices[indices.length - 1]!]!.end,
        };
      })
      .sort((a, b) => a.start - b.start || a.batchIndex - b.batchIndex);
    while (this.capacity < this.ranges.length) this.capacity *= 2;
    this.counts = new Int32Array(this.capacity * 2);
    this.maxEnds = new Float64Array(this.capacity * 2).fill(-Infinity);

    for (let i = 0; i < this.ranges.length; i++) {
      this.counts[this.capacity + i] = 1;
      this.maxEnds[this.capacity + i] = this.ranges[i]!.end;
    }
    for (let i = this.capacity - 1; i > 0; i--) this.update(i);
  }

  get remainingCount(): number {
    return this.counts[1] ?? 0;
  }

  /** Select and remove the remaining batch closest to the playhead. */
  take(playhead: number): number | undefined {
    const firstFuture = this.lowerBound(playhead);
    const firstAfterPlayhead = this.upperBound(playhead);
    let position = this.findContaining(
      1,
      0,
      this.capacity,
      firstAfterPlayhead,
      playhead
    );

    if (position < 0) {
      const future = this.findFirst(1, 0, this.capacity, firstFuture);
      const past = this.findLast(1, 0, this.capacity, firstFuture);
      position = this.nearer(playhead, past, future);
    }
    if (position < 0) return undefined;

    const batchIndex = this.ranges[position]!.batchIndex;
    this.remove(position);
    return batchIndex;
  }

  private lowerBound(time: number): number {
    let low = 0;
    let high = this.ranges.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.ranges[middle]!.start < time) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  private upperBound(time: number): number {
    let low = 0;
    let high = this.ranges.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.ranges[middle]!.start <= time) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  private findContaining(
    node: number,
    left: number,
    right: number,
    limit: number,
    time: number
  ): number {
    if (left >= limit || this.counts[node] === 0 || this.maxEnds[node]! < time) {
      return -1;
    }
    if (right - left === 1) return left;
    const middle = (left + right) >>> 1;
    const first = this.findContaining(node * 2, left, middle, limit, time);
    return first >= 0
      ? first
      : this.findContaining(node * 2 + 1, middle, right, limit, time);
  }

  private findFirst(node: number, left: number, right: number, from: number): number {
    if (left >= this.ranges.length || right <= from || this.counts[node] === 0) {
      return -1;
    }
    if (right - left === 1) return left;
    const middle = (left + right) >>> 1;
    const first = this.findFirst(node * 2, left, middle, from);
    return first >= 0 ? first : this.findFirst(node * 2 + 1, middle, right, from);
  }

  private findLast(node: number, left: number, right: number, before: number): number {
    if (left >= before || left >= this.ranges.length || this.counts[node] === 0) {
      return -1;
    }
    if (right - left === 1) return left;
    const middle = (left + right) >>> 1;
    const last = this.findLast(node * 2 + 1, middle, right, before);
    return last >= 0 ? last : this.findLast(node * 2, left, middle, before);
  }

  private nearer(playhead: number, past: number, future: number): number {
    if (past < 0) return future;
    if (future < 0) return past;
    const pastRange = this.ranges[past]!;
    const futureRange = this.ranges[future]!;
    const pastDistance = (playhead - pastRange.start) * 10 + 1000;
    const futureDistance = futureRange.start - playhead;
    if (pastDistance !== futureDistance) {
      return pastDistance < futureDistance ? past : future;
    }
    return pastRange.batchIndex < futureRange.batchIndex ? past : future;
  }

  private remove(position: number): void {
    let node = this.capacity + position;
    this.counts[node] = 0;
    this.maxEnds[node] = -Infinity;
    while ((node >>= 1) > 0) this.update(node);
  }

  private update(node: number): void {
    const left = node * 2;
    const right = left + 1;
    this.counts[node] = this.counts[left]! + this.counts[right]!;
    this.maxEnds[node] = Math.max(this.maxEnds[left]!, this.maxEnds[right]!);
  }
}

/**
 * Execute a batch plan with adaptive concurrency.
 *
 * @param context - Batch plan and provider state.
 * @returns Emitted cue count and completion status.
 */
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

/**
 * Run selected batches concurrently and collect failures.
 *
 * @param context - Translation context.
 * @param concurrency - Maximum parallel workers.
 * @param batchIndices - Batch indices to execute.
 * @returns Emitted count and failed batch indices.
 */
async function attemptBatches(
  context: TranslationContext,
  concurrency: number,
  batchIndices: number[]
): Promise<BatchAttempt> {
  const remaining = new BatchQueue(context, batchIndices);
  const failedBatchIndices = new Set<number>();
  let roundFailures = 0;
  let roundTotal = 0;
  let emitted = 0;

  const pickNext = (): number | undefined => {
    return remaining.take(context.opts.getPlayhead?.() ?? 0);
  };

  console.log(
    "[drtv-en/bg] attempt concurrency",
    concurrency,
    "remaining batches",
    remaining.remainingCount
  );
  const workers = Array.from(
    { length: Math.min(concurrency, remaining.remainingCount) },
    async () => {
      while (remaining.remainingCount > 0) {
        if (context.opts.signal?.aborted) return;
        const batchIndex = pickNext();
        if (batchIndex === undefined) return;
        const { targetIndices, userPrompt } = context.batches[batchIndex]!;
        roundTotal++;
        try {
          const translations = await runBatch(
            context.cfg,
            userPrompt,
            targetIndices,
            context.cues,
            context.opts.signal
          );
          if (context.opts.signal?.aborted) continue;
          const translatedCues = targetIndices.map((index) => {
            const cue = context.cues[index]!;
            const text = translations.get(index);
            if (!text) {
              throw new Error(`translation response missing cue id: ${index}`);
            }
            return { ...cue, text };
          });
          emitted += translatedCues.length;
          context.opts.onBatch(translatedCues);
        } catch (error) {
          console.warn("[drtv-en/bg] batch failed", targetIndices, error);
          roundFailures++;
          failedBatchIndices.add(batchIndex);
        }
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

/** One cue batch and the prompt text sent to a provider. */
interface Batch {
  targetIndices: number[];
  userPrompt: string;
}

/**
 * Build size-bounded batches for LibreTranslate requests.
 *
 * @param cues - Source cues.
 * @param batchSize - Preferred cue count.
 * @param maxRequestBytes - Maximum encoded request size.
 * @returns Translation batches.
 */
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
    const cueText = encodeVttText(cues[i]!.vttText ?? cues[i]!.text, i, "html").text;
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

/**
 * Build numbered batches with surrounding cue context.
 *
 * @param cues - Source cues.
 * @param batchSize - Target cues per batch.
 * @param contextWindow - Adjacent cues included for context.
 * @returns Translation batches.
 */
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
      `Use periods, commas, and semicolons only as standalone punctuation. ` +
      `Do not create combinations of them; use ... only for ellipsis.\n\n` +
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

/**
 * Execute one translation batch and stream translated cues.
 *
 * @param cfg - Provider configuration.
 * @param userPrompt - Batch prompt.
 * @param targetIndices - Source cue indices in this batch.
 * @param cues - Complete source cue array.
 * @param onBatch - Successful batch callback.
 * @returns Translated cue count.
 */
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
  for (const index of targetIndices) {
    const encoded = encodeVttText(
      cues[index]!.vttText ?? cues[index]!.text,
      index,
      cfg.provider === "libretranslate" ? "html" : "text"
    );
    const translated = translations.get(index)!;
    const restored = restoreVttText(translated, encoded);
    if (restored === null) {
      throw new Error(`translation response changed WebVTT markers for cue ${index}`);
    }
    translations.set(index, restored);
  }
  return translations;
}

/**
 * Dispatch a prompt to the provider-specific API adapter.
 *
 * @param cfg - Provider configuration.
 * @param prompt - Complete provider prompt.
 * @param signal - Request cancellation signal.
 * @returns Provider response text.
 */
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

/**
 * Translate cue texts with a LibreTranslate endpoint.
 *
 * @param cfg - Provider configuration.
 * @param indices - Cue indices.
 * @param cues - Source cue array.
 * @param signal - Request cancellation signal.
 * @returns Translated text keyed by cue index.
 */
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
      return encodeVttText(cue.vttText ?? cue.text, idx, "html").text;
    });
    const response = await fetch(cfg.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: boundedSignal,
      body: JSON.stringify({
        q: texts.length === 1 ? texts[0]! : texts,
        source: "da",
        target: "en",
        format: "html",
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

/**
 * Call Anthropic's Messages API.
 *
 * @param cfg - Provider configuration.
 * @param prompt - User prompt.
 * @param signal - Request cancellation signal.
 * @returns Response text.
 */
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

/**
 * Call OpenAI's Responses API.
 *
 * @param cfg - Provider configuration.
 * @param prompt - User prompt.
 * @param signal - Request cancellation signal.
 * @returns Response text.
 */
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

/**
 * Call an OpenAI-compatible chat completions endpoint.
 *
 * @param cfg - Provider configuration.
 * @param prompt - User prompt.
 * @param signal - Request cancellation signal.
 * @returns Response text.
 */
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

/**
 * Parse and validate the provider JSON translation object.
 *
 * @param raw - Raw provider response.
 * @param targetIndices - Cue indices expected in the response.
 * @returns Translation text keyed by cue index.
 * @throws Error when JSON or required cue mappings are invalid.
 */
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

/**
 * Extract the JSON object from a provider response.
 *
 * @param raw - Raw response text.
 * @returns JSON object substring.
 */
function extractJson(raw: string): string {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) return raw;
  return raw.slice(start, end + 1);
}
