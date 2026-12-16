export type FontFace = "main" | "fallback";
export type FontRun = { face: FontFace; text: string };
type Has = (codePoint: number) => boolean;

/**
 * Split text into runs of one font. Each character takes the main font when it has the glyph,
 * else the fallback, else "?". Merchant names are any Unicode, and neither font covers CJK or emoji.
 */
export function fontRuns(text: string, hasMain: Has, hasFallback: Has): FontRun[] {
  const runs: FontRun[] = [];
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    let face: FontFace = "main";
    let shown = char;
    if (!hasMain(code)) {
      if (hasFallback(code)) face = "fallback";
      else shown = "?";
    }
    const last = runs.at(-1);
    if (last?.face === face) last.text += shown;
    else runs.push({ face, text: shown });
  }
  return runs;
}
