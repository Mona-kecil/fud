import { zipSync } from "fflate";
import { rowStatus, type PeriodReport } from "./export";

type Cell = string | number | null;
type Style = "header" | "amount" | undefined;
type Sheet = { name: string; widths: number[]; rows: { cells: Cell[]; styles?: Style[] }[] };

const encoder = new TextEncoder();
const HEADER = 1;
const AMOUNT = 2;

// XML 1.0 rejects most control characters and lone surrogates, and merchant names are arbitrary.
function xml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function column(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

function cellXml(value: Cell, style: Style, ref: string): string {
  const s = style === "header" ? ` s="${HEADER}"` : style === "amount" ? ` s="${AMOUNT}"` : "";
  if (value === null) return "";
  if (typeof value === "number")
    return Number.isFinite(value) ? `<c r="${ref}"${s}><v>${value}</v></c>` : "";
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
}

function sheetXml(sheet: Sheet): string {
  const cols = sheet.widths
    .map((width, i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`)
    .join("");
  const rows = sheet.rows
    .map(({ cells, styles = [] }, r) => {
      const body = cells.map((value, c) => cellXml(value, styles[c], `${column(c)}${r + 1}`));
      return `<row r="${r + 1}">${body.join("")}</row>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${cols}</cols><sheetData>${rows}</sheetData></worksheet>`;
}

const header = (cells: string[]): Sheet["rows"][number] => ({
  cells,
  styles: cells.map(() => "header"),
});

// Amounts are stored as whole currency units with two decimals, the same convention as the CSV.
const money = (minor: number) => minor / 100;

function summarySheet(report: PeriodReport): Sheet {
  const { idr } = report;
  const rows: Sheet["rows"] = [
    header(["Fud spending report", report.label]),
    { cells: ["Period", report.period] },
    { cells: ["From", report.from] },
    { cells: ["Through", report.through] },
    { cells: ["Time zone", report.timeZone] },
    { cells: ["IDR transactions", idr.count] },
    { cells: ["Spent (IDR)", money(idr.spentMinor)], styles: [undefined, "amount"] },
    { cells: ["Payments (IDR)", money(idr.paymentsMinor)], styles: [undefined, "amount"] },
    { cells: ["Refunds (IDR)", money(idr.refundsMinor)], styles: [undefined, "amount"] },
  ];
  if (idr.usualSpentMinor !== null)
    rows.push({
      cells: ["Usual by now (IDR)", money(idr.usualSpentMinor)],
      styles: [undefined, "amount"],
    });
  if (report.otherCurrencies.length > 0) {
    rows.push({ cells: [] }, header(["Other currencies (excluded from IDR)", "Net", "Count"]));
    for (const entry of report.otherCurrencies)
      rows.push({
        cells: [entry.currency, money(entry.netMinor), entry.count],
        styles: [undefined, "amount"],
      });
  }
  return { name: "Summary", widths: [36, 28, 10], rows };
}

function groupsSheet(report: PeriodReport): Sheet {
  return {
    name: "Groups",
    widths: [28, 18, 14],
    rows: [
      header(["Group", "Amount (IDR)", "Transactions"]),
      ...report.groups.map((group) => ({
        cells: [group.label, money(group.amountMinor), group.count],
        styles: [undefined, "amount"] as Style[],
      })),
    ],
  };
}

function transactionsSheet(report: PeriodReport): Sheet {
  return {
    name: "Transactions",
    widths: [13, 34, 22, 11, 16, 10, 15, 16],
    rows: [
      header([
        "Date (WIB)",
        "Payee",
        "Group",
        "Direction",
        "Amount",
        "Currency",
        "Status",
        "Source",
      ]),
      ...report.transactions.map((row) => ({
        cells: [
          row.localDate,
          row.counterparty,
          row.groupLabel,
          row.direction,
          money(row.amountMinor),
          row.currency,
          rowStatus(row),
          row.source,
        ],
        styles: [undefined, undefined, undefined, undefined, "amount"] as Style[],
      })),
    ],
  };
}

const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`;

export function formatXlsxReport(report: PeriodReport): Uint8Array {
  const sheets = [summarySheet(report), groupsSheet(report), transactionsSheet(report)];
  const files: Record<string, string> = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets
      .map(
        (_, i) =>
          `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
      )
      .join("")}</Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
      .map((sheet, i) => `<sheet name="${sheet.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
      )
      .join(
        "",
      )}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": styles,
  };
  sheets.forEach((sheet, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(sheet);
  });
  const entries = Object.fromEntries(
    Object.entries(files).map(([path, content]) => [path, encoder.encode(content)]),
  );
  return zipSync(entries, { level: 6, mtime: new Date("1980-01-01T00:00:00Z") });
}
