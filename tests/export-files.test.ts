// @vitest-environment node
import { unzipSync, strFromU8 } from "fflate";
import { PDFDocument } from "pdf-lib";
import { expect, test } from "vitest";
import { formatXlsxReport } from "../domain/export-xlsx";
import { exportFormats } from "../worker/export-formats";
import { formatPdfReport } from "../worker/export-pdf";
import { formatPngCard } from "../worker/export-png";
import { fixtureReport } from "./fixtures/report";

test("every export format declares a content type and file extension", () => {
  expect(Object.keys(exportFormats).sort()).toEqual(
    ["csv", "json", "pdf", "png", "svg", "whatsapp", "xlsx"].sort(),
  );
  expect(
    Object.entries(exportFormats)
      .filter(([, format]) => format.binary)
      .map(([name]) => name)
      .sort(),
  ).toEqual(["pdf", "png", "xlsx"]);
});

test("xlsx holds Summary, Groups and Transactions with numeric amounts", () => {
  const report = fixtureReport(12);
  const files = unzipSync(formatXlsxReport(report));
  const workbook = strFromU8(files["xl/workbook.xml"]);
  expect([...workbook.matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1])).toEqual([
    "Summary",
    "Groups",
    "Transactions",
  ]);
  const summary = strFromU8(files["xl/worksheets/sheet1.xml"]);
  expect(summary).toContain(report.label);
  expect(summary).toContain(`<v>${report.idr.spentMinor / 100}</v>`);
  expect(summary).toContain("USD");
  const groups = strFromU8(files["xl/worksheets/sheet2.xml"]);
  expect(groups).toContain('<t xml:space="preserve">Food &amp; drink</t>');
  expect(groups).toContain(`<c r="B2" s="2"><v>${report.groups[0].amountMinor / 100}</v></c>`);
  const transactions = strFromU8(files["xl/worksheets/sheet3.xml"]);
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

test("pdf paginates a long report and prints non-Latin merchants without throwing", async () => {
  const report = fixtureReport(120);
  expect(report.transactions.some((row) => row.counterparty === "東京ラーメン")).toBe(true);
  const bytes = await formatPdfReport(report);
  expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("%PDF");
  const doc = await PDFDocument.load(bytes);
  expect(doc.getPageCount()).toBeGreaterThan(2);
});

test("pdf renders an empty report on one page", async () => {
  const doc = await PDFDocument.load(await formatPdfReport(fixtureReport(0)));
  expect(doc.getPageCount()).toBe(1);
});

test("png is a 1080 by 1350 image and renders repeatedly in one isolate", async () => {
  for (const rows of [30, 0]) {
    const png = await formatPngCard(fixtureReport(rows, "weekly"));
    expect([...png.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(png.buffer, png.byteOffset);
    expect(view.getUint32(16)).toBe(1080);
    expect(view.getUint32(20)).toBe(1350);
  }
});
