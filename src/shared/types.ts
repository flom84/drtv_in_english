/**
 * Translated or source subtitle cue consumed by the player and cache.
 */
export interface Cue {
  start: number;
  end: number;
  text: string;
  id?: string;
  settings?: CueSettings;
  vttText?: string;
}

/**
 * WebVTT positioning and alignment settings for a cue.
 */
export interface CueSettings {
  vertical?: "rl" | "lr";
  line?: {
    value: number;
    snapToLines: boolean;
    align?: "start" | "center" | "end";
  };
  position?: {
    value: number;
    align?: "line-left" | "center" | "line-right";
  };
  size?: number;
  align?: "start" | "center" | "end" | "left" | "right";
  region?: string;
}

/** Subtitle mode selected in the DR player menu. */
export type SubMode = "off" | "dansk" | "english";

/** Messages sent from the content script to the background port. */
export type PortMessage =
  | { type: "episode-active"; episodeId: string; url: string }
  | { type: "request-translate"; episodeId: string; playhead?: number }
  | { type: "seek"; time: number }
  | { type: "cancel" };

/** Events sent from the background port to the content script. */
export type PortEvent =
  | { type: "status"; state: TranslationState; detail?: string }
  | { type: "schedule"; starts: number[] }
  | { type: "cues"; cues: Cue[] }
  | { type: "done"; total: number }
  | { type: "error"; message: string }
  | { type: "heartbeat" };

/**
 * Validate an unknown runtime value as a content-to-background port message.
 *
 * @param value - Untrusted message received by the service worker.
 * @returns True when the value matches one of the supported message shapes.
 */
export function isPortMessage(value: unknown): value is PortMessage {
  if (!isRecord(value) || typeof value.type !== "string") return false;
  switch (value.type) {
    case "episode-active":
      return typeof value.episodeId === "string" && typeof value.url === "string";
    case "request-translate":
      return (
        typeof value.episodeId === "string" &&
        (value.playhead === undefined ||
          (typeof value.playhead === "number" && Number.isFinite(value.playhead)))
      );
    case "seek":
      return typeof value.time === "number" && Number.isFinite(value.time);
    case "cancel":
      return true;
    default:
      return false;
  }
}

/** High-level subtitle translation status reported to the content script. */
export type TranslationState =
  "idle" | "waiting-for-vtt" | "fetching-vtt" | "parsing" | "translating";

/** Chrome runtime port name shared by content and background scripts. */
export const PORT_NAME = "drtv-en";

/**
 * Narrow an unknown value to a non-array object.
 *
 * @param value - Value to inspect.
 * @returns True when value is a record object.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
