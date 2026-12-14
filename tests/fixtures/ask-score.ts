// Automatic scoring: does the Indonesian answer contain the expected figures (within tolerance) and names?
import type { Q } from "./ask-expected";

const MULT: Record<string, number> = {
  juta: 1e6,
  jt: 1e6,
  ribu: 1e3,
  rb: 1e3,
  k: 1e3,
  miliar: 1e9,
};

/** Every number a reader could take from the text, in rupiah or plain units. Ambiguous "1.234" yields both readings. */
function numbers(text: string): number[] {
  const t = text.replace(/\d{4}-\d{2}-\d{2}/g, " ").replace(/\d{1,2}:\d{2}/g, " ");
  const out: number[] = [];
  const re =
    /(\d{1,3}(?:[.,]\d{3})+(?![\d])|\d+(?:[.,]\d+)?)(?:\s*(juta|jt|ribu|rb|k|miliar)\b)?/gi;
  for (const m of t.matchAll(re)) {
    const mult = m[2] ? MULT[m[2].toLowerCase()] : 1;
    const raw = m[1];
    const grouped = /^\d{1,3}([.,]\d{3})+$/.test(raw);
    if (grouped) {
      out.push((Number(raw.replace(/[.,]/g, "")) * (m[2] ? mult / 1 : 1)) / (m[2] ? 1000 : 1)); // "1.234 juta" read as 1.234 juta below
      if (m[2]) out.push(Number(raw.replace(/[.,]/g, "")) * mult);
      if (/^\d{1,3}[.,]\d{3}$/.test(raw)) out.push(Number(raw.replace(",", ".")) * mult);
    } else out.push(Number(raw.replace(",", ".")) * mult);
  }
  return out.filter((n) => Number.isFinite(n));
}

export type Score = {
  pass: boolean;
  alt: string | null;
  missing: string[];
  forbidden: string[];
  signOk: boolean | null;
};

export function scoreAnswer(q: Q, answer: string): Score {
  const nums = numbers(answer);
  const low = answer.toLowerCase();
  const forbidden = [
    ...(q.forbid ?? []).filter((f) => low.includes(f.toLowerCase())),
    ...(answer.match(/\bb\d{5}\b/g) ?? []),
  ];
  let signOk: boolean | null = null;
  if (q.sign) {
    const up =
      /(lebih boros|lebih tinggi|lebih besar|naik|meningkat|lebih banyak|lebih mahal)/.test(low);
    const down =
      /(lebih hemat|lebih rendah|lebih kecil|turun|menurun|lebih sedikit|berkurang)/.test(low);
    signOk = q.sign === "up" ? up && !down : down && !up;
    if (q.sign === "up" && up) signOk = true; // both words can appear when describing the comparison; manual review settles the rest
  }
  let best: { label: string; missing: string[] } | null = null;
  for (const alt of q.alts) {
    const missing: string[] = [];
    for (const f of alt.figures ?? []) {
      const tol = Math.max(f.abs ?? 0, (f.rel ?? 0.01) * Math.abs(f.v));
      if (!nums.some((n) => Math.abs(n - f.v) <= tol)) missing.push(`angka ${Math.round(f.v)}`);
    }
    for (const n of alt.names ?? []) if (!low.includes(n.toLowerCase())) missing.push(`nama ${n}`);
    if (!best || missing.length < best.missing.length) best = { label: alt.label, missing };
    if (missing.length === 0) {
      const pass = forbidden.length === 0 && signOk !== false;
      return { pass, alt: alt.label, missing: [], forbidden, signOk };
    }
  }
  return { pass: false, alt: null, missing: best?.missing ?? [], forbidden, signOk };
}
