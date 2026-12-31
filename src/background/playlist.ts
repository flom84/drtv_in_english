// Resolve DR's subtitle HLS playlist into a merged cue list.
//
// Each segment is its own WebVTT document with overlapping cues at
// the boundaries; we dedupe by (start, text). Segments are fetched in
// parallel — they're tiny, and DR's CDN is fast.
//
// Fetch is done via the content script (not directly) to avoid CORS
// issues in Firefox MV3 service workers.

import { parseVtt } from "./vtt-parser.js";
import type { Cue } from "../shared/types.js";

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
  const results: string[] = new Array(segmentUrls.length);
  let nextSegment = 0;
  const workers = Array.from(
    { length: Math.min(MAX_SEGMENT_FETCHES, segmentUrls.length) },
    async () => {
      while (nextSegment < segmentUrls.length) {
        const index = nextSegment++;
        results[index] = await pageFetch(tabId, segmentUrls[index]!, signal);
      }
    }
  );
  await Promise.all(workers);

  const merged: Cue[] = [];
  const seen = new Set<string>();
  for (const body of results) {
    for (const cue of parseVtt(body)) {
      const key = JSON.stringify([
        cue.start,
        cue.end,
        cue.id ?? null,
        cue.settings ?? null,
        cue.vttText ?? cue.text,
      ]);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(cue);
    }
  }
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
