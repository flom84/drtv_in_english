export interface Cue {
  start: number;
  end: number;
  text: string;
  id?: string;
  settings?: CueSettings;
  vttText?: string;
}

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

export type SubMode = "off" | "dansk" | "english";

export type PortMessage =
  | { type: "episode-active"; episodeId: string; url: string }
  | { type: "request-translate"; episodeId: string; playhead?: number }
  | { type: "seek"; time: number }
  | { type: "cancel" };

export type PortEvent =
  | { type: "status"; state: TranslationState; detail?: string }
  | { type: "schedule"; starts: number[] }
  | { type: "cues"; cues: Cue[] }
  | { type: "done"; total: number }
  | { type: "error"; message: string }
  | { type: "heartbeat" };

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

export type TranslationState =
  "idle" | "waiting-for-vtt" | "fetching-vtt" | "parsing" | "translating";

export const PORT_NAME = "drtv-en";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
