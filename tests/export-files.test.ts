// @vitest-environment node
import { unzipSync, strFromU8 } from "fflate";
import { PDFDocument, PDFPage } from "pdf-lib";
import { expect, test, vi } from "vitest";
import {
  formatCsvReport,
  formatWhatsAppReport,
  pdfView,
  periodWindow,
  rangeWindow,
  type PeriodReport,
} from "../domain/export";
import { formatRupiah } from "../domain/reportText";
import { formatXlsxReport } from "../domain/export-xlsx";
import { formatPdfReport } from "../worker/export-pdf";
import { fixtureReport } from "./fixtures/report";

test("xlsx holds Ringkasan, Grup and Transaksi with numeric amounts", () => {
  const report = fixtureReport(12);
  const files = unzipSync(formatXlsxReport(report));
  const workbook = strFromU8(files["xl/workbook.xml"]);
  expect([...workbook.matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1])).toEqual([
    "Ringkasan",
    "Grup",
    "Transaksi",
  ]);
  const summary = strFromU8(files["xl/worksheets/sheet1.xml"]);
  expect(summary).toContain(report.label);
  expect(summary).toContain(`<v>${report.idr.spentMinor / 100}</v>`);
  expect(summary).toContain("USD");
  const groups = strFromU8(files["xl/worksheets/sheet2.xml"]);
  expect(groups).toContain('<t xml:space="preserve">Makan &amp; minum</t>');
  expect(groups).toContain(`<c r="B2" s="2"><v>${report.groups[0].amountMinor / 100}</v></c>`);
  const transactions = strFromU8(files["xl/worksheets/sheet3.xml"]);
  expect(transactions).toContain("Tanggal (WIB)");
  expect(transactions).toContain("Kopi Kenangan");
  expect(transactions).toContain("東京ラーメン");
  expect(transactions).toMatch(/<c r="E2" s="2"><v>\d+(\.\d+)?<\/v><\/c>/);
  expect(transactions.match(/<row /g)).toHaveLength(report.transactions.length + 1);
});

test("xlsx keeps formulas as text and survives control characters", () => {
  const report = fixtureReport(1);
  report.transactions[0].counterparty = '=HYPERLINK("x")\u0000 <b>&';
  const sheet = strFromU8(unzipSync(formatXlsxReport(report))["xl/worksheets/sheet3.xml"]);
  expect(sheet).toContain('=HYPERLINK("x") &lt;b&gt;&amp;');
  expect(sheet).toContain('t="inlineStr"');
  expect(sheet).not.toContain("\u0000");
});

test("csv lists every transaction under Indonesian headers", () => {
  const report = fixtureReport(12);
  const lines = formatCsvReport(report).trim().split("\r\n");
  expect(lines).toHaveLength(report.transactions.length + 1);
  expect(lines[0]).toContain("Penerima");
  expect(lines.join("\n")).toContain("東京ラーメン");
});

// pdf-lib compresses page content, so read what the renderer draws instead.
async function drawnText(report: PeriodReport): Promise<string> {
  const draw = vi.spyOn(PDFPage.prototype, "drawText");
  try {
    await formatPdfReport(report);
    return draw.mock.calls.map(([text]) => text).join("\n");
  } finally {
    draw.mockRestore();
  }
}

test("pdf opens with the period and range, then the payments total", async () => {
  const report = fixtureReport(12);
  const text = await drawnText(report);
  expect(text).toContain("Laporan Pengeluaran Bulanan");
  expect(text).toContain(", 1–30 September 2026");
  expect(text).toContain("Total:");
  expect(text).toContain(formatRupiah(report.idr.paymentsMinor));
  expect(text).not.toContain(formatRupiah(report.idr.spentMinor));
  expect(text).toContain("Halaman 1 dari 1");
});

test("pdf drops refunds, other currencies, stat cards, status and the disclaimer", async () => {
  const report = fixtureReport(12);
  const sources = report.transactions.map((row) => row.counterparty);
  expect(sources).toContain("Café Ñ");
  expect(sources).toContain("Apple");
  expect(report.transactions.find((row) => row.counterparty === "Café Ñ")?.direction).toBe(
    "credit",
  );
  const text = await drawnText(report);
  expect(text).toContain("Kopi Kenangan");
  expect(text).not.toContain("Café Ñ");
  expect(text).not.toContain("Apple");
  expect(text).not.toContain("USD");
  for (const gone of ["Refund", "Pembayaran", "Biasanya", "STATUS", "Dihitung", "GRUP", "Rekening"])
    expect(text).not.toContain(gone);
  expect(text).not.toContain("Tidak termasuk");
});

test("pdf headings and column titles follow the sketch", async () => {
  const text = await drawnText(fixtureReport(12));
  for (const title of ["KATEGORI", "FREKUENSI", "JUMLAH", "TANGGAL", "PENERIMA"])
    expect(text).toContain(title);
  expect(text).toContain("Daftar transaksi");
  expect(text).not.toMatch(/Daftar transaksi \(/);
});

test("pdf title leaves out the partial-period label", async () => {
  const report = fixtureReport(12, periodWindow("monthly", "2026-09-10", "2026-09-14"));
  expect(report.label).toContain("sampai hari ini");
  const text = await drawnText(report);
  expect(text).not.toContain("sampai hari ini");
  expect(text).toContain(", 1–14 September 2026");
});

test("pdf paginates a long report and prints non-Latin merchants without throwing", async () => {
  const report = fixtureReport(120);
  expect(report.transactions.some((row) => row.counterparty === "東京ラーメン")).toBe(true);
  expect(report.transactions.some((row) => row.counterparty === "Café Ñ")).toBe(true);
  const bytes = await formatPdfReport(report);
  expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("%PDF");
  const doc = await PDFDocument.load(bytes);
  expect(doc.getPageCount()).toBeGreaterThan(2);
});

test("pdf lists only the newest 1,000 rows and points to xlsx or csv for the rest", async () => {
  const pages = async (rows: number) =>
    (await PDFDocument.load(await formatPdfReport(fixtureReport(rows)))).getPageCount();
  const [capped, larger, small] = [await pages(1100), await pages(1500), await pages(100)];
  expect(larger).toBe(capped);
  expect(capped).toBeGreaterThan(small * 5);
}, 60_000);

test("pdf counts the cap on the payments it lists, not on every row", async () => {
  // 1,060 rows hold 63 refunds, so 998 payments: under the cap, no note.
  const under = fixtureReport(1060);
  expect(under.transactions.length).toBeGreaterThan(1000);
  expect(pdfView(under).rows.length).toBeLessThan(1000);
  expect(await drawnText(under)).not.toContain("Menampilkan");

  const over = fixtureReport(1100);
  const note = `Menampilkan 1.000 transaksi terbaru dari ${pdfView(over).rows.length.toLocaleString("id-ID")}.`;
  expect(await drawnText(over)).toContain(note);
}, 60_000);

test("pdf renders an empty report on one page with a zero total", async () => {
  const report = fixtureReport(0);
  expect((await PDFDocument.load(await formatPdfReport(report))).getPageCount()).toBe(1);
  const text = await drawnText(report);
  expect(text).toContain("Rp 0");
  expect(text).toContain("Tidak ada transaksi.");
  expect(text).not.toContain("KATEGORI");
});

test("the message caps the transaction list at 40 rows and points to the file", () => {
  const report = fixtureReport(52);
  const text = formatWhatsAppReport(report, { transactionRows: 40 });
  expect(text).toContain(`*Daftar transaksi (${report.transactions.length})*`);
  const rows = text.split("\n").filter((line) => / · .* · [+-]?(Rp|USD) /.test(line));
  expect(rows).toHaveLength(40);
  expect(text).toContain(`+${report.transactions.length - 40} transaksi lainnya di file`);
  expect(formatWhatsAppReport(fixtureReport(3), { transactionRows: 40 })).not.toContain("lainnya");
});

test("a custom range prints its day count in the xlsx and the pdf", async () => {
  const report = fixtureReport(40, rangeWindow("2026-09-01", "2026-09-14", "2026-10-01"));
  expect(report).toMatchObject({ period: "custom", label: "14 hari, 1–14 September 2026" });
  expect(report.transactions.length).toBeGreaterThan(0);

  const summary = strFromU8(unzipSync(formatXlsxReport(report))["xl/worksheets/sheet1.xml"]);
  expect(summary).toContain("14 hari, 1–14 September 2026");
  expect(summary).toContain('<t xml:space="preserve">14 hari</t>');
  expect(summary).not.toContain("Biasanya");

  const bytes = await formatPdfReport(report);
  expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("%PDF");
  expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(0);
  const text = await drawnText(report);
  expect(text).toContain("Laporan Pengeluaran 14 hari");
  expect(text).toContain(", 1–14 September 2026");
});
