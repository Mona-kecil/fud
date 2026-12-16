import {
  formatCsvReport,
  formatSvgCard,
  formatWhatsAppReport,
  type ExportFormat,
  type ExportPeriod,
  type PeriodReport,
} from "../domain/export";
import { formatXlsxReport } from "../domain/export-xlsx";
import { formatPdfReport } from "./export-pdf";
import { formatPngCard } from "./export-png";

type Renderer =
  | { binary: false; render: (report: PeriodReport) => string }
  | { binary: true; render: (report: PeriodReport) => Promise<Uint8Array> | Uint8Array };

export const exportFormats: Record<
  ExportFormat,
  Renderer & { contentType: string; extension: string }
> = {
  whatsapp: {
    binary: false,
    contentType: "text/plain; charset=utf-8",
    extension: "txt",
    render: formatWhatsAppReport,
  },
  csv: {
    binary: false,
    contentType: "text/csv; charset=utf-8",
    extension: "csv",
    render: formatCsvReport,
  },
  json: {
    binary: false,
    contentType: "application/json",
    extension: "json",
    render: (report) => JSON.stringify(report, null, 2),
  },
  svg: {
    binary: false,
    contentType: "image/svg+xml",
    extension: "svg",
    render: formatSvgCard,
  },
  png: { binary: true, contentType: "image/png", extension: "png", render: formatPngCard },
  xlsx: {
    binary: true,
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    extension: "xlsx",
    render: formatXlsxReport,
  },
  pdf: { binary: true, contentType: "application/pdf", extension: "pdf", render: formatPdfReport },
};

export function exportFilename(period: ExportPeriod, through: string, format: ExportFormat) {
  return `fud-${period}-${through}.${exportFormats[format].extension}`;
}
