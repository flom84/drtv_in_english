// Episode id extraction shared by content + background.
//
// Supported episode URLs on DRTV are only the actual on-demand episode pages:
//   /drtv/se/<slug>_<id>
//   /drtv/episode/<id>
// /drtv/kanal/... is a live channel page, not an episode, and must be ignored.

/**
 * Extract an episode identifier from a supported DRTV page URL.
 *
 * @param url - Browser URL to inspect.
 * @returns Episode identifier, or null for unsupported or live pages.
 */
export function extractEpisodeId(url: string): string | null {
  try {
    const u = new URL(url);
    if (!u.hostname.endsWith("dr.dk")) return null;
    const m =
      u.pathname.match(/\/drtv\/se\/[^/]*_([^/?#]+)/) ??
      u.pathname.match(/\/drtv\/episode\/([^/?#]+)/);
    if (!m) return null;
    const id = m[1] ?? null;
    if (!id) return null;
    const underscore = id.lastIndexOf("_");
    return underscore >= 0 ? id.slice(underscore + 1) : id;
  } catch {
    return null;
  }
}

/**
 * Compare a browser URL with an already active episode.
 *
 * @param url - Browser URL to inspect.
 * @param episodeId - Active episode identifier.
 * @returns True when both refer to the same episode.
 */
export function isCurrentEpisodeUrl(url: string, episodeId: string): boolean {
  return extractEpisodeId(url) === episodeId;
}

/**
 * Validate a page-world WebVTT URL message.
 *
 * @param value - Untrusted runtime message.
 * @returns True for a valid VTT URL message.
 */
export function isVttUrlMessage(
  value: unknown
): value is { source: "drtv-en"; type: "vtt-url"; url: string } {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Record<string, unknown>;
  return (
    message.source === "drtv-en" &&
    message.type === "vtt-url" &&
    typeof message.url === "string"
  );
}

/**
 * Validate a content-script subtitle fetch request.
 *
 * @param value - Untrusted runtime message.
 * @returns True for a valid fetch-url request.
 */
export function isFetchUrlMessage(
  value: unknown
): value is { type: "fetch-url"; url: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const message = value as Record<string, unknown>;
  return message.type === "fetch-url" && typeof message.url === "string";
}
