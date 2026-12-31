// Provider configuration persisted in chrome.storage.local. Each
// preset binds an API shape (/messages, /responses, /chat/completions, or
// /translate) to a default endpoint and model; both are user-editable.

/** Translation providers supported by the extension. */
export type Provider =
  "anthropic" | "openai" | "gemini" | "alx" | "libretranslate" | "openai-compatible";

/** Persisted translation provider configuration. */
export interface ProviderConfig {
  provider: Provider;
  endpoint: string;
  apiKey: string;
  model: string;
  batchSize: number;
  contextWindow: number;
  maxParallel: number;
}

/** Default endpoint and model values for a provider. */
export interface ProviderPreset {
  label: string;
  endpoint: string;
  model: string;
}

/**
 * Validate an unknown value as a configured provider identifier.
 *
 * @param value - Untrusted stored provider value.
 * @returns True when value is a known provider.
 */
export function isProvider(value: unknown): value is Provider {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(PROVIDER_PRESETS, value)
  );
}

export const PROVIDER_PRESETS: Record<Provider, ProviderPreset> = {
  anthropic: {
    label: "Anthropic",
    endpoint: "https://api.anthropic.com/v1/messages",
    model: "claude-haiku-4-5",
  },
  openai: {
    label: "OpenAI",
    endpoint: "https://api.openai.com/v1/responses",
    model: "gpt-5-mini",
  },
  gemini: {
    label: "Gemini",
    endpoint:
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    model: "gemini-3.5-flash",
  },
  alx: {
    label: "ALX",
    endpoint: "https://inference.alexandra.dk/v1/chat/completions",
    model: "qwen3.5-397b",
  },
  libretranslate: {
    label: "LibreTranslate",
    endpoint: "http://127.0.0.1:5000/translate",
    model: "libretranslate",
  },
  "openai-compatible": {
    label: "OpenAI-compatible",
    endpoint: "",
    model: "",
  },
};

const DEFAULTS: ProviderConfig = {
  provider: "alx",
  endpoint: PROVIDER_PRESETS.alx.endpoint,
  apiKey: "",
  model: PROVIDER_PRESETS.alx.model,
  batchSize: 5,
  contextWindow: 6,
  maxParallel: 20,
};

const KEY = "providerConfig";

/**
 * Load provider settings and merge missing values with defaults.
 *
 * @returns A complete, clamped provider configuration.
 */
export async function loadProviderConfig(): Promise<ProviderConfig> {
  const got = await chrome.storage.local.get(KEY);
  const stored = isRecord(got[KEY]) ? got[KEY] : {};
  return {
    provider: isProvider(stored.provider) ? stored.provider : DEFAULTS.provider,
    endpoint: typeof stored.endpoint === "string" ? stored.endpoint : DEFAULTS.endpoint,
    apiKey: typeof stored.apiKey === "string" ? stored.apiKey : DEFAULTS.apiKey,
    model: typeof stored.model === "string" ? stored.model : DEFAULTS.model,
    batchSize: clampInteger(stored.batchSize, 1, 100, DEFAULTS.batchSize),
    contextWindow: clampInteger(stored.contextWindow, 0, 100, DEFAULTS.contextWindow),
    maxParallel: clampInteger(stored.maxParallel, 1, 50, DEFAULTS.maxParallel),
  };
}

/**
 * Narrow an unknown value to a non-array object.
 *
 * @param value - Value to inspect.
 * @returns True when value is a record object.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Clamp an unknown numeric value to an integer range.
 *
 * @param value - Candidate value.
 * @param minimum - Inclusive lower bound.
 * @param maximum - Inclusive upper bound.
 * @param fallback - Value used for invalid input.
 * @returns A finite integer within the requested range.
 */
function clampInteger(
  value: unknown,
  minimum: number,
  maximum: number,
  fallback: number
): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(maximum, Math.max(minimum, Math.trunc(value)))
    : fallback;
}

/**
 * Persist provider settings in local extension storage.
 *
 * @param cfg - Provider configuration to store.
 */
export async function saveProviderConfig(cfg: ProviderConfig): Promise<void> {
  await chrome.storage.local.set({ [KEY]: cfg });
}

// Per provider+model maxParallel cache — stores the last known working
// value to avoid re-probing on every session.
/**
 * Load the last successful parallelism setting for a provider setup.
 *
 * @param provider - Provider identifier.
 * @param model - Provider model.
 * @param endpoint - Provider endpoint.
 * @returns Persisted parallelism, or null when none is valid.
 */
export async function loadMaxParallel(
  provider: string,
  model: string,
  endpoint: string
): Promise<number | null> {
  const key = `maxParallel:${provider}:${model}:${endpoint}`;
  const got = await chrome.storage.local.get(key);
  const value = got[key];
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 1 &&
    value <= 50
    ? Math.trunc(value)
    : null;
}

/**
 * Persist a successful parallelism setting for a provider setup.
 *
 * @param provider - Provider identifier.
 * @param model - Provider model.
 * @param endpoint - Provider endpoint.
 * @param value - Parallel batch limit.
 */
export async function saveMaxParallel(
  provider: string,
  model: string,
  endpoint: string,
  value: number
): Promise<void> {
  const key = `maxParallel:${provider}:${model}:${endpoint}`;
  await chrome.storage.local.set({ [key]: value });
}
