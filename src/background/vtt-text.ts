/**
 * WebVTT text encoded with stable placeholders for markup and line breaks.
 *
 * Markers are used to validate translation output. Placeholders may differ
 * from markers when an HTML-safe representation is needed.
 */
export interface EncodedVttText {
  /** Text sent to the translation provider. */
  text: string;
  /** Original values replaced by provider-safe placeholders. */
  replacements: Array<{ marker: string; placeholder: string; source: string }>;
}

/**
 * Replace WebVTT tags and line breaks with unique placeholders.
 *
 * @param text - Raw cue text, including WebVTT markup.
 * @param cueIndex - Cue position used to namespace generated markers.
 * @param format - Plain marker text or an HTML-safe span placeholder.
 * @returns Encoded text and the replacements needed to restore it.
 */
export function encodeVttText(
  text: string,
  cueIndex: number,
  format: "text" | "html" = "text"
): EncodedVttText {
  let prefix = `__DRTV_VTT_${cueIndex}`;
  while (text.includes(prefix)) prefix += "_";

  const replacements: EncodedVttText["replacements"] = [];
  const encoded = text.replace(/\.\.\.|<[^>\n]+>|\n|[.,;]/g, (source) => {
    const marker = `${prefix}_${replacements.length}__`;
    const placeholder = format === "html" ? `<span class="${marker}"></span>` : marker;
    replacements.push({ marker, placeholder, source });
    return placeholder;
  });
  return { text: encoded, replacements };
}

/**
 * Restore WebVTT markup and line breaks after translation.
 *
 * @param translated - Text returned by the translation provider.
 * @param encoded - Encoding result produced for the same cue.
 * @returns Restored cue text, or null if placeholders are missing,
 * duplicated, or reordered.
 */
export function restoreVttText(
  translated: string,
  encoded: EncodedVttText
): string | null {
  let previousEnd = -1;
  for (const { marker } of encoded.replacements) {
    const position = translated.indexOf(marker);
    if (
      position < 0 ||
      position < previousEnd ||
      translated.indexOf(marker, position + marker.length) >= 0
    ) {
      return null;
    }
    previousEnd = position + marker.length;
  }

  let restored = translated;
  for (const { placeholder, source } of encoded.replacements) {
    const first = restored.indexOf(placeholder);
    if (first < 0) return null;
    restored =
      restored.slice(0, first) + source + restored.slice(first + placeholder.length);
  }
  return normalizePunctuation(restored);
}

/**
 * Remove malformed punctuation runs while preserving ellipsis.
 *
 * @param text - Restored cue text.
 * @returns Text containing standalone punctuation or ellipsis only.
 */
function normalizePunctuation(text: string): string {
  return text.replace(/[.,;]{2,}/g, (run) => (run === "..." ? "..." : ""));
}
