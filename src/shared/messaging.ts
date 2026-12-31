// Episode id extraction shared by content + background.
//
// Supported episode URLs on DRTV are only the actual on-demand episode pages:
//   /drtv/se/<slug>_<id>
//   /drtv/episode/<id>
// /drtv/kanal/... is a live channel page, not an episode, and must be ignored.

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

export function isCurrentEpisodeUrl(url: string, episodeId: string): boolean {
  return extractEpisodeId(url) === episodeId;
}

export function isVttUrlMessage(
  value: unknown,
): value is { source: "drtv-en"; type: "vtt-url"; url: string } {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Record<string, unknown>;
  return (
    message.source === "drtv-en" &&
    message.type === "vtt-url" &&
    typeof message.url === "string"
  );
}

export function isFetchUrlMessage(
  value: unknown,
): value is { type: "fetch-url"; url: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const message = value as Record<string, unknown>;
  return message.type === "fetch-url" && typeof message.url === "string";
}
