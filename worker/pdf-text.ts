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

const DOTS = "...";

/**
 * Keep both ends of text that does not fit: `0x123456789abcdef6789` becomes `0x123...6789`.
 * The ends of a bank string or an address carry the meaning. Works in code points, so an emoji never splits.
 * Returns the dots alone when nothing more fits.
 */
export function truncateMiddle(text: string, fits: (candidate: string) => boolean): string {
  if (fits(text)) return text;
  const chars = [...text];
  const cut = (kept: number) =>
    chars.slice(0, Math.ceil(kept / 2)).join("") +
    DOTS +
    chars.slice(chars.length - Math.floor(kept / 2)).join("");
  // Each extra kept character widens the candidate, so a binary search finds the most that fit.
  let low = 0;
  let high = chars.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(cut(mid))) low = mid;
    else high = mid - 1;
  }
  return cut(low);
}
