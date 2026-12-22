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

export async function pageFetch(
  tabId: number,
  url: string,
  signal?: AbortSignal,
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
      if (response && typeof response === "object" && "error" in response) {
        reject(new Error(response.error as string));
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

export async function fetchCuesFromPlaylist(
  tabId: number,
  playlistUrl: string,
  signal: AbortSignal,
): Promise<Cue[]> {
  console.log("[drtv-en/bg] fetching playlist", playlistUrl);
  const text = await pageFetch(tabId, playlistUrl, signal);
  const segmentUris = parseM3u8Segments(text);
  console.log("[drtv-en/bg] playlist segment count", { playlistUrl, count: segmentUris.length });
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
        results[index] = await pageFetch(
          tabId,
          segmentUrls[index]!,
          signal,
        );
      }
    },
  );
  await Promise.all(workers);

  const merged: Cue[] = [];
  const seen = new Set<string>();
  for (const body of results) {
    for (const cue of parseVtt(body)) {
      const key = `${cue.start.toFixed(3)}|${cue.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(cue);
    }
  }
  merged.sort((a, b) => a.start - b.start);
  return merged;
}

export async function fetchCuesFromSingleVtt(
  tabId: number,
  url: string,
  signal: AbortSignal,
): Promise<Cue[]> {
  const text = await pageFetch(tabId, url, signal);
  return parseVtt(text);
}

function parseM3u8Segments(body: string): string[] {
  return body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}
