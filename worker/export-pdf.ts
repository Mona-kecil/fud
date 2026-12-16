import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { pdfView, periodName, type PeriodReport } from "../domain/export";
import { formatCurrency, formatDateRange, formatDay } from "../domain/reportText";
import interBold from "./fonts/inter-bold";
import interRegular from "./fonts/inter-regular";
import jakartaBold from "./fonts/plus-jakarta-sans-bold";
import jakartaRegular from "./fonts/plus-jakarta-sans-regular";
import { fontRuns, truncateMiddle } from "./pdf-text";

const decode = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = 40;
const RIGHT = PAGE.width - MARGIN;
const ROW = 18;
// Drawing costs about 3 ms a row. A year of rows (about 6,000) would near the Worker's 30 s CPU limit.
const PDF_ROW_LIMIT = 1000;
const INK = rgb(0.122, 0.114, 0.102);
const MUTED = rgb(0.435, 0.416, 0.38);
const RULE = rgb(0.894, 0.867, 0.824);
const STRIPE = rgb(0.969, 0.957, 0.933);

type Weight = "regular" | "bold";
type Column = { title: string; x: number; width: number; align?: "right" };
const transactionColumns: Column[] = [
  { title: "Tanggal", x: MARGIN, width: 62 },
  { title: "Penerima", x: MARGIN + 72, width: 225 },
  { title: "Kategori", x: RIGHT - 210, width: 112 },
  { title: "Jumlah", x: RIGHT - 90, width: 90, align: "right" },
];
const categoryColumns: Column[] = [
  { title: "Kategori", x: MARGIN, width: 300 },
  { title: "Frekuensi", x: RIGHT - 190, width: 80, align: "right" },
  { title: "Jumlah", x: RIGHT - 100, width: 100, align: "right" },
];

export async function formatPdfReport(report: PeriodReport): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const heading = `Laporan Pengeluaran ${periodName(report)}`;
  const range = formatDateRange(report.from, report.through);
  doc.setTitle(`${heading}, ${range}`);
  doc.setProducer("Fud");
  doc.setCreator("Fud");
  const embed = (base64: string) => doc.embedFont(decode(base64), { subset: true });
  const [mainRegular, mainBold, fallbackRegular, fallbackBold] = await Promise.all([
    embed(jakartaRegular),
    embed(jakartaBold),
    embed(interRegular),
    embed(interBold),
  ]);
  const charset = (font: PDFFont) => {
    const known = new Set(font.getCharacterSet());
    return (codePoint: number) => known.has(codePoint);
  };
  const face = (main: PDFFont, fallback: PDFFont) => ({
    main,
    fallback,
    hasMain: charset(main),
    hasFallback: charset(fallback),
  });
  const faces: Record<Weight, ReturnType<typeof face>> = {
    regular: face(mainRegular, fallbackRegular),
    bold: face(mainBold, fallbackBold),
  };

  function runs(value: string, weight: Weight) {
    const { main, fallback, hasMain, hasFallback } = faces[weight];
    return fontRuns(value.replace(/\s+/g, " "), hasMain, hasFallback).map((run) => ({
      text: run.text,
      font: run.face === "main" ? main : fallback,
    }));
  }

  function measure(value: string, size: number, weight: Weight): number {
    return runs(value, weight).reduce(
      (sum, run) => sum + run.font.widthOfTextAtSize(run.text, size),
      0,
    );
  }

  function fit(value: string, size: number, width: number, weight: Weight): string {
    return truncateMiddle(value, (candidate) => measure(candidate, size, weight) <= width);
  }

  let page: PDFPage = doc.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - MARGIN;

  function text(
    value: string,
    x: number,
    baseline: number,
    size: number,
    options: {
      weight?: Weight;
      color?: ReturnType<typeof rgb>;
      right?: boolean;
      width?: number;
    } = {},
  ) {
    const weight = options.weight ?? "regular";
    const shown = options.width ? fit(value, size, options.width, weight) : value;
    let left = options.right ? x - measure(shown, size, weight) : x;
    for (const run of runs(shown, weight)) {
      page.drawText(run.text, {
        x: left,
        y: baseline,
        size,
        font: run.font,
        color: options.color ?? INK,
      });
      left += run.font.widthOfTextAtSize(run.text, size);
    }
  }

  function room(height: number, onBreak?: () => void) {
    if (y - height >= MARGIN + 18) return;
    page = doc.addPage([PAGE.width, PAGE.height]);
    y = PAGE.height - MARGIN;
    onBreak?.();
  }

  // The title mixes two weights and wraps at spaces. A word may hold both, as in "Mingguan,".
  function title(pieces: { text: string; weight: Weight }[], size: number, width: number) {
    const words: (typeof pieces)[] = [[]];
    for (const piece of pieces) {
      piece.text.split(" ").forEach((part, i) => {
        if (i > 0) words.push([]);
        if (part) words.at(-1)?.push({ ...piece, text: part });
      });
    }
    const lines: (typeof pieces)[] = [[]];
    const append = (line: typeof pieces, text: string, weight: Weight) => {
      const last = line.at(-1);
      if (last?.weight === weight) last.text += text;
      else line.push({ text, weight });
    };
    const lineWidth = (line: typeof pieces) =>
      line.reduce((sum, piece) => sum + measure(piece.text, size, piece.weight), 0);
    for (const word of words.filter((w) => w.length > 0)) {
      const line = lines.at(-1) ?? [];
      const trial = structuredClone(line);
      if (trial.length > 0) append(trial, " ", trial.at(-1)?.weight ?? "regular");
      word.forEach((piece) => append(trial, piece.text, piece.weight));
      if (line.length > 0 && lineWidth(trial) > width) {
        lines.push(word);
      } else {
        lines[lines.length - 1] = trial;
      }
    }
    lines.forEach((line, i) => {
      if (i > 0) y -= size * 1.5;
      let x = MARGIN;
      for (const piece of line) {
        text(piece.text, x, y, size, { weight: piece.weight });
        x += measure(piece.text, size, piece.weight);
      }
    });
  }

  function tableHeader(columns: Column[]) {
    for (const column of columns) {
      const edge = column.align === "right" ? column.x + column.width : column.x;
      text(column.title.toUpperCase(), edge, y, 7.5, {
        weight: "bold",
        color: MUTED,
        right: column.align === "right",
      });
    }
    page.drawLine({
      start: { x: MARGIN, y: y - 7 },
      end: { x: RIGHT, y: y - 7 },
      thickness: 0.75,
      color: RULE,
    });
    y -= ROW + 4;
  }

  function tableRow(columns: Column[], cells: string[], index: number) {
    if (index % 2 === 1)
      page.drawRectangle({
        x: MARGIN - 4,
        y: y - 6,
        width: RIGHT - MARGIN + 8,
        height: ROW,
        color: STRIPE,
      });
    columns.forEach((column, i) => {
      const edge = column.align === "right" ? column.x + column.width : column.x;
      text(cells[i] ?? "", edge, y, 9, {
        right: column.align === "right",
        width: column.width,
      });
    });
    y -= ROW;
  }

  function table(columns: Column[], rows: string[][]) {
    room(ROW * 3);
    tableHeader(columns);
    rows.forEach((cells, index) => {
      room(ROW, () => tableHeader(columns));
      tableRow(columns, cells, index);
    });
  }

  const view = pdfView(report);

  y -= 4;
  title(
    [
      { text: heading, weight: "bold" },
      { text: `, ${range}`, weight: "regular" },
    ],
    13,
    RIGHT - MARGIN,
  );
  y -= 46;
  text("Total:", MARGIN, y, 11, { color: MUTED });
  text(
    formatCurrency(view.totalMinor, "IDR"),
    MARGIN + measure("Total:", 11, "regular") + 10,
    y,
    30,
    {
      weight: "bold",
    },
  );
  y -= 38;

  if (view.groups.length > 0) {
    table(
      categoryColumns,
      view.groups.map((group) => [
        group.label,
        String(group.count),
        formatCurrency(group.amountMinor, "IDR"),
      ]),
    );
    y -= 14;
  }

  room(ROW * 5);
  text("Daftar transaksi", MARGIN, y, 11, { weight: "bold" });
  y -= 22;
  if (view.rows.length === 0) {
    text("Tidak ada transaksi.", MARGIN, y, 9.5, { color: MUTED });
  } else {
    table(
      transactionColumns,
      view.rows
        .slice(0, PDF_ROW_LIMIT)
        .map((row) => [
          formatDay(row.localDate),
          row.counterparty,
          row.groupLabel,
          formatCurrency(row.amountMinor, row.currency),
        ]),
    );
    if (view.rows.length > PDF_ROW_LIMIT) {
      y -= 6;
      room(ROW);
      text(
        `Menampilkan ${PDF_ROW_LIMIT.toLocaleString("id-ID")} transaksi terbaru dari ${view.rows.length.toLocaleString("id-ID")}. Daftar lengkap ada di file Excel atau CSV.`,
        MARGIN,
        y,
        9.5,
        { color: MUTED },
      );
    }
  }

  const pages = doc.getPages();
  pages.forEach((target, i) => {
    page = target;
    text(`Halaman ${i + 1} dari ${pages.length}`, RIGHT, MARGIN - 8, 7.5, {
      color: MUTED,
      right: true,
    });
  });

  return doc.save();
}
