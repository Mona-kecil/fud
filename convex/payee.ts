export function payeeKey(counterparty: string) {
  return counterparty.trim().replace(/\s+/g, " ").toUpperCase();
}
