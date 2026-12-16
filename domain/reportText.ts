import type { GroupId } from "./groups";

// Report wording only. The web app keeps its own Group labels in groups.ts.
export const groupLabels: Record<GroupId, string> = {
  food: "Makan & minum",
  groceries: "Belanja dapur",
  transport: "Transportasi",
  shopping: "Belanja",
  personal: "Perawatan diri",
  entertainment: "Hiburan",
  subscriptions: "Langganan",
  bills: "Tagihan",
  rent: "Sewa",
  insurance: "Asuransi",
  health: "Kesehatan",
  travel: "Perjalanan",
  education: "Pendidikan",
  gifts: "Hadiah & donasi",
  fees: "Biaya & pajak",
  wallets: "Tunai & e-wallet",
  people: "Orang",
  own: "Rekening sendiri",
  other: "Lainnya",
};

export const ungroupedLabel = "Belum dikelompokkan";

const months = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];
const shortMonths = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "Mei",
  "Jun",
  "Jul",
  "Agu",
  "Sep",
  "Okt",
  "Nov",
  "Des",
];

const parts = (isoDate: string) => ({
  year: isoDate.slice(0, 4),
  month: Number(isoDate.slice(5, 7)) - 1,
  day: Number(isoDate.slice(8, 10)),
});

/** "10 Des" when `withYear` is false, otherwise "10 Des 2026". */
export function formatDay(isoDate: string, withYear = true): string {
  const { year, month, day } = parts(isoDate);
  return `${day} ${shortMonths[month]}${withYear ? ` ${year}` : ""}`;
}

/** "7–13 Desember 2026", "30 November – 6 Desember 2026" or "14 Desember 2026". */
export function formatDateRange(from: string, through: string): string {
  const start = parts(from);
  const end = parts(through);
  const endText = `${end.day} ${months[end.month]} ${end.year}`;
  if (from === through) return endText;
  if (start.year === end.year && start.month === end.month) return `${start.day}–${endText}`;
  if (start.year === end.year) return `${start.day} ${months[start.month]} – ${endText}`;
  return `${start.day} ${months[start.month]} ${start.year} – ${endText}`;
}

export function formatRupiah(minor: number): string {
  const rupiah = Math.round(Math.abs(minor) / 100).toLocaleString("id-ID");
  return `${minor < 0 ? "-" : ""}Rp ${rupiah}`;
}

export function formatCurrency(minor: number, currency: string): string {
  if (currency === "IDR") return formatRupiah(minor);
  const value = (Math.abs(minor) / 100).toLocaleString("id-ID", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${minor < 0 ? "-" : ""}${currency} ${value}`;
}
