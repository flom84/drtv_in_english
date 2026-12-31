import type { Cue, CueSettings } from "../shared/types.js";

const TIMING_LINE = /^(\S+)[\t ]+-->[\t ]+(\S+)(?:[\t ]+(.*))?$/;
const TAG = /<[^>]+>/g;

/** Parsed VTT timing line before cue settings are evaluated. */
interface ParsedTiming {
  start: number;
  end: number;
  settings: CueSettings | undefined;
}

/**
 * Parse a WebVTT document into normalized subtitle cues.
 *
 * @param raw - Raw WebVTT text.
 * @returns Parsed cues in document order.
 */
export function parseVtt(raw: string): Cue[] {
  const text = raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const out: Cue[] = [];

  for (const block of text.split(/\n[ \t]*\n+/)) {
    const lines = block.split("\n");
    while (lines.at(-1) === "") lines.pop();
    const firstLine = lines[0] ?? "";
    if (
      !firstLine ||
      /^WEBVTT(?:[ \t]|$)/.test(firstLine) ||
      /^(?:NOTE|STYLE|REGION)(?:[ \t]|$)/.test(firstLine)
    ) {
      continue;
    }

    let timingIndex = 0;
    let id: string | undefined;
    let timing = parseTimingLine(lines[timingIndex] ?? "");
    if (!timing && lines.length > 1) {
      id = firstLine;
      timingIndex = 1;
      timing = parseTimingLine(lines[timingIndex] ?? "");
    }
    if (!timing) continue;

    const vttText = lines.slice(timingIndex + 1).join("\n");
    const cleaned = vttText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join(" ")
      .replace(TAG, "")
      .trim();
    if (!cleaned) continue;

    const cue: Cue = {
      start: timing.start,
      end: timing.end,
      text: cleaned,
      vttText,
    };
    if (id !== undefined) cue.id = id;
    if (timing.settings) cue.settings = timing.settings;
    out.push(cue);
  }
  return out;
}

/**
 * Parse a VTT timing and optional settings line.
 *
 * @param line - Potential cue timing line.
 * @returns Timing data, or null when the line is not a timing line.
 */
function parseTimingLine(line: string): ParsedTiming | null {
  const match = TIMING_LINE.exec(line);
  if (!match) return null;

  const start = parseTimestamp(match[1]!);
  const end = parseTimestamp(match[2]!);
  if (start === null || end === null || end <= start) return null;

  return {
    start,
    end,
    settings: parseCueSettings(match[3] ?? ""),
  };
}

/**
 * Parse a WebVTT timestamp into seconds.
 *
 * @param value - Timestamp such as 00:01:02.345 or 01:02.345.
 * @returns Timestamp in seconds, or null for invalid input.
 */
function parseTimestamp(value: string): number | null {
  const short = /^(\d{2}):(\d{2})\.(\d{3})$/.exec(value);
  if (short) {
    const minutes = Number(short[1]);
    const seconds = Number(short[2]);
    if (minutes > 59 || seconds > 59) return null;
    return minutes * 60 + seconds + Number(short[3]) / 1000;
  }

  const full = /^(\d{2,}):(\d{2}):(\d{2})\.(\d{3})$/.exec(value);
  if (!full) return null;
  const hours = Number(full[1]);
  const minutes = Number(full[2]);
  const seconds = Number(full[3]);
  if (!Number.isSafeInteger(hours) || minutes > 59 || seconds > 59) return null;
  return hours * 3600 + minutes * 60 + seconds + Number(full[4]) / 1000;
}

/**
 * Parse WebVTT cue settings into a normalized settings object.
 *
 * @param value - Whitespace-separated settings text.
 * @returns Parsed settings, or undefined when no settings are present.
 */
function parseCueSettings(value: string): CueSettings | undefined {
  const settings: CueSettings = {};
  const seen = new Set<string>();

  for (const token of value.trim().split(/[ \t]+/)) {
    if (!token) continue;
    const colon = token.indexOf(":");
    if (colon < 1) continue;
    const name = token.slice(0, colon);
    if (seen.has(name)) continue;
    const setting = token.slice(colon + 1);
    let valid = false;

    switch (name) {
      case "vertical":
        if (setting === "rl" || setting === "lr") {
          settings.vertical = setting;
          valid = true;
        }
        break;
      case "line": {
        const [position, alignment, ...extra] = setting.split(",");
        if (extra.length > 0) break;
        const parsedLine = parseLinePosition(position ?? "");
        const parsedAlignment = parseLineAlignment(alignment);
        if (parsedLine && (!alignment || parsedAlignment)) {
          settings.line = {
            ...parsedLine,
            ...(parsedAlignment ? { align: parsedAlignment } : {}),
          };
          valid = true;
        }
        break;
      }
      case "position": {
        const [percentage, alignment, ...extra] = setting.split(",");
        if (extra.length > 0) break;
        const position = parsePercentage(percentage ?? "");
        const positionAlignment = parsePositionAlignment(alignment);
        if (position !== null && (!alignment || positionAlignment)) {
          settings.position = {
            value: position,
            ...(positionAlignment ? { align: positionAlignment } : {}),
          };
          valid = true;
        }
        break;
      }
      case "size": {
        const size = parsePercentage(setting);
        if (size !== null) {
          settings.size = size;
          valid = true;
        }
        break;
      }
      case "align":
        if (isCueAlignment(setting)) {
          settings.align = setting;
          valid = true;
        }
        break;
      case "region":
        if (setting) {
          settings.region = setting;
          valid = true;
        }
        break;
    }

    if (valid) seen.add(name);
  }

  return Object.keys(settings).length > 0 ? settings : undefined;
}

/**
 * Parse a VTT line position setting.
 *
 * @param value - Raw line setting.
 * @returns A normalized line object, or undefined.
 */
function parseLinePosition(
  value: string
): { value: number; snapToLines: boolean } | null {
  const percentage = parsePercentage(value);
  if (percentage !== null) return { value: percentage, snapToLines: false };
  if (!/^-?\d+$/.test(value)) return null;
  const line = Number(value);
  return Number.isSafeInteger(line) ? { value: line, snapToLines: true } : null;
}

/**
 * Parse a percentage setting constrained to zero through 100.
 *
 * @param value - Raw percentage string.
 * @returns Parsed percentage, or null.
 */
function parsePercentage(value: string): number | null {
  const match = /^(?:\d+(?:\.\d+)?|\.\d+)%$/.exec(value);
  if (!match) return null;
  const percentage = Number(value.slice(0, -1));
  return percentage >= 0 && percentage <= 100 ? percentage : null;
}

/**
 * Parse a WebVTT line alignment token.
 *
 * @param value - Raw alignment token.
 * @returns Supported alignment or undefined.
 */
function parseLineAlignment(
  value: string | undefined
): "start" | "center" | "end" | undefined {
  if (value === "start" || value === "center" || value === "end") {
    return value;
  }
  return undefined;
}

/**
 * Parse a WebVTT position alignment token.
 *
 * @param value - Raw alignment token.
 * @returns Supported alignment or undefined.
 */
function parsePositionAlignment(
  value: string | undefined
): "line-left" | "center" | "line-right" | undefined {
  if (value === "line-left" || value === "center" || value === "line-right") {
    return value;
  }
  return undefined;
}

/**
 * Test whether a value is a supported cue alignment.
 *
 * @param value - Candidate alignment.
 * @returns True for a supported cue alignment.
 */
function isCueAlignment(
  value: string
): value is "start" | "center" | "end" | "left" | "right" {
  return (
    value === "start" ||
    value === "center" ||
    value === "end" ||
    value === "left" ||
    value === "right"
  );
}
