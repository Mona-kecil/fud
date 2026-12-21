const units: Record<string, number> = {
  nol: 0, kosong: 0, satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5, enam: 6, tujuh: 7, delapan: 8, sembilan: 9,
};
const scales: Record<string, number> = { ribu: 1e3, juta: 1e6, miliar: 1e9, milyar: 1e9, triliun: 1e12 };
const ignored = new Set(["rupiah", "rp", "sebesar", "senilai", "seharga", "dan"]);

function expandSePrefix(token: string): string {
  if (token === "sepuluh") return "satu puluh";
  if (token === "sebelas") return "satu belas";
  const scaled = /^se(ratus|ribu|juta|miliar|milyar|triliun)$/.exec(token);
  return scaled ? `satu ${scaled[1]}` : token;
}

export function parseSpokenNumber(text: string): number {
  const tokens = text.toLowerCase().replace(/[.,;:!?]+$/g, "").split(/\s+/).filter((t) => t && !ignored.has(t));
  if (!tokens.length) throw new Error(`No spoken number in: ${text}`);
  let finishedScaleGroups = 0;
  let belowThousand = 0;
  let pendingUnit = 0;
  for (const token of tokens) {
    if (/^\d+$/.test(token)) {
      pendingUnit = Number(token);
      continue;
    }
    for (const word of expandSePrefix(token).split(" ")) {
      if (word in units) pendingUnit = units[word];
      else if (word === "belas") {
        belowThousand += (pendingUnit || 1) + 10;
        pendingUnit = 0;
      } else if (word === "puluh") {
        belowThousand += (pendingUnit || 1) * 10;
        pendingUnit = 0;
      } else if (word === "ratus") {
        belowThousand += (pendingUnit || 1) * 100;
        pendingUnit = 0;
      } else if (word in scales) {
        const groupBeforeScale = belowThousand + pendingUnit || 1;
        finishedScaleGroups += groupBeforeScale * scales[word];
        belowThousand = 0;
        pendingUnit = 0;
      } else throw new Error(`Not a spoken number: ${word}`);
    }
  }
  return finishedScaleGroups + belowThousand + pendingUnit;
}
