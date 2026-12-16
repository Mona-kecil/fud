import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { periodName, rowStatus, type PeriodReport } from "../domain/export";
import { formatCurrency, formatDay } from "../domain/reportText";
import boldBase64 from "./fonts/inter-bold";
import regularBase64 from "./fonts/inter-regular";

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
  const [regular, bold] = await Promise.all([
    doc.embedFont(decode(regularBase64), { subset: true }),
    doc.embedFont(decode(boldBase64), { subset: true }),
  ]);
  const supported = new Map([
    [regular, new Set(regular.getCharacterSet())],
    [bold, new Set(bold.getCharacterSet())],
  ]);

  // Merchant names are any Unicode. The subset font lacks CJK, so those glyphs print as "?".
  function clean(text: string, font: PDFFont): string {
    const known = supported.get(font);
    let out = "";
    for (const char of text.replace(/\s+/g, " ")) {
      out += known?.has(char.codePointAt(0) ?? 0) ? char : "?";
    }
    return out;
  }

  function fit(text: string, font: PDFFont, size: number, width: number): string {
    let value = clean(text, font);
    if (font.widthOfTextAtSize(value, size) <= width) return value;
    while (value.length > 1 && font.widthOfTextAtSize(`${value}…`, size) > width)
      value = value.slice(0, -1);
    return `${value.trimEnd()}…`;
  }

  let page: PDFPage = doc.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - MARGIN;

  function text(
    value: string,
    x: number,
    baseline: number,
    size: number,
    options: {
      font?: PDFFont;
      color?: ReturnType<typeof rgb>;
      right?: boolean;
      width?: number;
    } = {},
  ) {
    const font = options.font ?? regular;
    const shown = options.width ? fit(value, font, size, options.width) : clean(value, font);
    const left = options.right ? x - font.widthOfTextAtSize(shown, size) : x;
    page.drawText(shown, { x: left, y: baseline, size, font, color: options.color ?? INK });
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
        font: bold,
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
    font: bold,
    color: MUTED,
  });
  y -= 22;
  text(report.label, MARGIN, y, 13, { font: bold, width: RIGHT - MARGIN });
  y -= 40;
  text(formatCurrency(idr.spentMinor, "IDR"), MARGIN, y, 30, { font: bold });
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
    text(value ?? "", x + 8, top - 18, 10.5, { font: bold, width: statWidth - 24 });
  });
  y -= Math.ceil(stats.length / 4) * 36 + 14;

  if (report.groups.length > 0) {
    room(ROW * 3);
    text("Grup", MARGIN, y, 12, { font: bold });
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
  text(`Daftar transaksi (${transactions.length})`, MARGIN, y, 12, { font: bold });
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
