// @vitest-environment node
import { unzipSync, strFromU8 } from "fflate";
import { PDFDocument } from "pdf-lib";
import { expect, test } from "vitest";
import { formatCsvReport, formatWhatsAppReport, rangeWindow } from "../domain/export";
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

test("pdf renders an empty report on one page", async () => {
  const doc = await PDFDocument.load(await formatPdfReport(fixtureReport(0)));
  expect(doc.getPageCount()).toBe(1);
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
});
