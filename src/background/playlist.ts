// Resolve DR's subtitle HLS playlist into a merged cue list.
//
// Each segment is its own WebVTT document with overlapping cues at
// the boundaries; we deduplicate by timing, settings, and cue text.
// Segments are fetched in parallel — they're tiny, and DR's CDN is fast.
//
// Fetch is done via the content script (not directly) to avoid CORS
// issues in Firefox MV3 service workers.

import { parseVtt } from "./vtt-parser.js";
import type { Cue } from "../shared/types.js";

type CueKey = readonly (string | number | boolean | null)[];

function cueKey(cue: Cue): CueKey {
  const settings = cue.settings;
  return [
    cue.start,
    cue.end,
    cue.id ?? null,
    settings?.vertical ?? null,
    settings?.line?.value ?? null,
    settings?.line?.snapToLines ?? null,
    settings?.line?.align ?? null,
    settings?.position?.value ?? null,
    settings?.position?.align ?? null,
    settings?.size ?? null,
    settings?.align ?? null,
    settings?.region ?? null,
    cue.vttText ?? cue.text,
  ];
}

function hashCueKey(key: CueKey): number {
  let hash = 2166136261;
  for (const value of key) {
    const field = `${typeof value}:${value ?? ""}`;
    for (let i = 0; i < field.length; i++) {
      hash = Math.imul(hash ^ field.charCodeAt(i), 16777619);
    }
    hash = Math.imul(hash ^ 255, 16777619);
  }
  return hash >>> 0;
}

function sameCueKey(left: CueKey, right: CueKey): boolean {
  return left.length === right.length && left.every((value, i) => value === right[i]);
}

/**
 * Fetch a subtitle resource through the DR-page content script.
 *
 * @param tabId - Target browser tab.
 * @param url - Absolute resource URL.
 * @param signal - Optional cancellation signal.
 * @returns Response body text.
 */
export async function pageFetch(
  tabId: number,
  url: string,
  signal?: AbortSignal
): Promise<string> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException("Fetch aborted", "AbortError"));
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    chrome.tabs.sendMessage(tabId, { type: "fetch-url", url }, (response) => {
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) {
        abort();
        return;
      }
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (
        response &&
        typeof response === "object" &&
        "error" in response &&
        typeof response.error === "string"
      ) {
        reject(new Error(response.error));
        return;
      }
      if (typeof response === "string") {
        resolve(response);
      } else {
        reject(new Error("Invalid response from content script"));
      }
    });
  });
}

/**
 * Fetch and merge every segment described by an HLS subtitle playlist.
 *
 * @param tabId - Target browser tab.
 * @param playlistUrl - Absolute playlist URL.
 * @param signal - Cancellation signal.
 * @returns Deduplicated, start-time-sorted cues.
 */
export async function fetchCuesFromPlaylist(
  tabId: number,
  playlistUrl: string,
  signal: AbortSignal
): Promise<Cue[]> {
  console.log("[drtv-en/bg] fetching playlist", playlistUrl);
  const text = await pageFetch(tabId, playlistUrl, signal);
  const segmentUris = parseM3u8Segments(text);
  console.log("[drtv-en/bg] playlist segment count", {
    playlistUrl,
    count: segmentUris.length,
  });
  if (segmentUris.length === 0) throw new Error("playlist had no segments");

  const base = new URL(playlistUrl);
  const segmentUrls = segmentUris.map((u) => new URL(u, base).toString());

  const MAX_SEGMENT_FETCHES = 6;
  const merged: Cue[] = [];
  const seen = new Map<number, Cue[]>();
  const mergeSegment = (body: string) => {
    for (const cue of parseVtt(body)) {
      const key = cueKey(cue);
      const hash = hashCueKey(key);
      const bucket = seen.get(hash);
      if (bucket?.some((existing) => sameCueKey(cueKey(existing), key))) continue;
      if (bucket) bucket.push(cue);
      else seen.set(hash, [cue]);
      merged.push(cue);
    }
  };
  let nextSegment = 0;
  const workers = Array.from(
    { length: Math.min(MAX_SEGMENT_FETCHES, segmentUrls.length) },
    async () => {
      while (nextSegment < segmentUrls.length) {
        const index = nextSegment++;
        const body = await pageFetch(tabId, segmentUrls[index]!, signal);
        mergeSegment(body);
      }
    }
  );
  await Promise.all(workers);

  merged.sort((a, b) => a.start - b.start);
  return merged;
}

/**
 * Extract non-comment segment URIs from an HLS playlist.
 *
 * @param body - Raw HLS playlist text.
 * @returns Segment URI strings in playlist order.
 */
export function parseM3u8Segments(body: string): string[] {
  return body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}
