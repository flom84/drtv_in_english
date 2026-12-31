export interface EncodedVttText {
  text: string;
  replacements: Array<{ marker: string; placeholder: string; source: string }>;
}

export function encodeVttText(
  text: string,
  cueIndex: number,
  format: "text" | "html" = "text"
): EncodedVttText {
  let prefix = `__DRTV_VTT_${cueIndex}`;
  while (text.includes(prefix)) prefix += "_";

  const replacements: EncodedVttText["replacements"] = [];
  const encoded = text.replace(/<[^>\n]+>|\n/g, (source) => {
    const marker = `${prefix}_${replacements.length}__`;
    const placeholder = format === "html" ? `<span class="${marker}"></span>` : marker;
    replacements.push({ marker, placeholder, source });
    return placeholder;
  });
  return { text: encoded, replacements };
}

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
  return restored;
}
