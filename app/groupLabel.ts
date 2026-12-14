import type { GroupId } from "../domain/groups";
const groupLabels: Record<GroupId, string> = {
  food: "Makan & minum",
  groceries: "Belanja dapur",
  transport: "Transportasi",
  shopping: "Belanja",
  personal: "Perawatan diri",
  entertainment: "Hiburan",
  subscriptions: "Langganan",
  bills: "Tagihan",
  rent: "Tempat tinggal",
  insurance: "Asuransi",
  health: "Kesehatan",
  travel: "Perjalanan",
  education: "Pendidikan",
  gifts: "Hadiah & donasi",
  fees: "Biaya & pajak",
  wallets: "Tunai & dompet digital",
  people: "Orang lain",
  own: "Rekening sendiri",
  other: "Lainnya",
};
export const groupLabel = (group: GroupId | null) =>
  group === null ? "Lainnya" : groupLabels[group];

export const categoryLabel = (group: GroupId | null) =>
  group === null ? "Belum dikategorikan" : groupLabels[group];
