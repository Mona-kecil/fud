// Indonesians read juta and ribu at a glance; a small space has no room for nine digits.
export function compact(minor: number) {
  const sign = minor < 0 ? "−" : "";
  const rupiah = Math.abs(minor) / 100;
  if (rupiah >= 1_000_000) {
    const digits = rupiah >= 10_000_000 ? 1 : 2;
    return `${sign}Rp ${(rupiah / 1_000_000).toLocaleString("id-ID", { maximumFractionDigits: digits })} jt`;
  }
  if (rupiah >= 1_000) return `${sign}Rp ${Math.round(rupiah / 1_000)} rb`;
  return `${sign}Rp ${Math.round(rupiah)}`;
}
