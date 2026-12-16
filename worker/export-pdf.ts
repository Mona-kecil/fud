import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { periodName, rowStatus, type PeriodReport } from "../domain/export";
import { formatCurrency, formatDay } from "../domain/reportText";
import interBold from "./fonts/inter-bold";
import interRegular from "./fonts/inter-regular";
import jakartaBold from "./fonts/plus-jakarta-sans-bold";
import jakartaRegular from "./fonts/plus-jakarta-sans-regular";
import { fontRuns } from "./pdf-text";

const decode = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = 40;
const RIGHT = PAGE.width - MARGIN;
const ROW = 17;
// Drawing costs about 3 ms a row. A year of rows (about 6,000) would near the Worker's 30 s CPU limit.
const PDF_ROW_LIMIT = 1000;
const INK = rgb(0.122, 0.114, 0.102);
const MUTED = rgb(0.435, 0.416, 0.38);
const RULE = rgb(0.894, 0.867, 0.824);
const STRIPE = rgb(0.969, 0.957, 0.933);

type Weight = "regular" | "bold";
type Column = { title: string; x: number; width: number; align?: "right" };
const transactionColumns: Column[] = [
  { title: "Tanggal", x: MARGIN, width: 58 },
  { title: "Penerima", x: MARGIN + 64, width: 170 },
  { title: "Grup", x: MARGIN + 240, width: 100 },
  { title: "Status", x: MARGIN + 346, width: 66 },
  { title: "Jumlah", x: RIGHT - 100, width: 100, align: "right" },
];
const groupColumns: Column[] = [
  { title: "Grup", x: MARGIN, width: 260 },
  { title: "Transaksi", x: MARGIN + 270, width: 90, align: "right" },
  { title: "Jumlah", x: RIGHT - 120, width: 120, align: "right" },
];

export async function formatPdfReport(report: PeriodReport): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(`Laporan Fud, ${report.label}`);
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
    return fontRuns(value.replace(/\s+/g, " ").trim(), hasMain, hasFallback).map((run) => ({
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
    if (measure(value, size, weight) <= width) return value;
    let cut = value;
    while (cut.length > 1 && measure(`${cut}…`, size, weight) > width) cut = cut.slice(0, -1);
    return `${cut.trimEnd()}…`;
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
      start: { x: MARGIN, y: y - 5 },
      end: { x: RIGHT, y: y - 5 },
      thickness: 0.75,
      color: RULE,
    });
    y -= ROW;
  }

  function tableRow(columns: Column[], cells: string[], index: number) {
    if (index % 2 === 1)
      page.drawRectangle({
        x: MARGIN - 4,
        y: y - 5,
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
    room(ROW * 2);
    tableHeader(columns);
    rows.forEach((cells, index) => {
      room(ROW, () => tableHeader(columns));
      tableRow(columns, cells, index);
    });
  }

  const { idr } = report;
  text(`LAPORAN ${periodName(report).toUpperCase()} · FUD`, MARGIN, y, 9, {
    weight: "bold",
    color: MUTED,
  });
  y -= 22;
  text(report.label, MARGIN, y, 13, { weight: "bold", width: RIGHT - MARGIN });
  y -= 40;
  text(formatCurrency(idr.spentMinor, "IDR"), MARGIN, y, 30, { weight: "bold" });
  y -= 18;
  text(`Pengeluaran · ${idr.count} transaksi Rupiah · ${report.timeZone}`, MARGIN, y, 9.5, {
    color: MUTED,
  });
  y -= 24;

  const stats = [
    ["Pembayaran", formatCurrency(idr.paymentsMinor, "IDR")],
    ["Refund", formatCurrency(idr.refundsMinor, "IDR")],
    ...(idr.usualSpentMinor !== null
      ? [["Biasanya sampai tanggal ini", formatCurrency(idr.usualSpentMinor, "IDR")]]
      : []),
    ...report.otherCurrencies.map((entry) => [
      `${entry.currency} (di luar total)`,
      formatCurrency(entry.netMinor, entry.currency),
    ]),
  ];
  const statWidth = (RIGHT - MARGIN) / Math.min(stats.length, 4);
  stats.forEach(([label, value], i) => {
    const row = Math.floor(i / 4);
    const x = MARGIN + (i % 4) * statWidth;
    const top = y - row * 36;
    page.drawRectangle({
      x: x,
      y: top - 22,
      width: statWidth - 8,
      height: 32,
      color: STRIPE,
    });
    text(label ?? "", x + 8, top - 4, 7.5, { color: MUTED, width: statWidth - 24 });
    text(value ?? "", x + 8, top - 18, 10.5, { weight: "bold", width: statWidth - 24 });
  });
  y -= Math.ceil(stats.length / 4) * 36 + 14;

  if (report.groups.length > 0) {
    room(ROW * 3);
    text("Grup", MARGIN, y, 12, { weight: "bold" });
    y -= 20;
    table(
      groupColumns,
      report.groups.map((group) => [
        group.label,
        String(group.count),
        formatCurrency(group.amountMinor, "IDR"),
      ]),
    );
    y -= 14;
  }

  room(ROW * 4);
  const { transactions } = report;
  text(`Daftar transaksi (${transactions.length})`, MARGIN, y, 12, { weight: "bold" });
  y -= 20;
  if (transactions.length === 0) {
    text("Tidak ada transaksi.", MARGIN, y, 9.5, { color: MUTED });
  } else {
    table(
      transactionColumns,
      transactions
        .slice(0, PDF_ROW_LIMIT)
        .map((row) => [
          formatDay(row.localDate),
          row.counterparty,
          row.groupLabel,
          rowStatus(row),
          `${row.direction === "credit" ? "+" : ""}${formatCurrency(row.amountMinor, row.currency)}`,
        ]),
    );
    if (transactions.length > PDF_ROW_LIMIT) {
      y -= 6;
      room(ROW);
      text(
        `Menampilkan ${PDF_ROW_LIMIT} transaksi terbaru dari ${transactions.length}. Daftar lengkap ada di file Excel atau CSV.`,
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
    const base = MARGIN - 8;
    text(
      "Fud · Tidak termasuk rekening sendiri, uang masuk, dan mata uang lain",
      MARGIN,
      base,
      7.5,
      {
        color: MUTED,
      },
    );
    text(`Halaman ${i + 1} dari ${pages.length}`, RIGHT, base, 7.5, { color: MUTED, right: true });
  });

  return doc.save();
}
