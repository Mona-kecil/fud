export function merchantName(counterparty: string) {
  const name = counterparty.trim().replace(/\s+/g, " ");
  // Grab appends a booking code to each charge.
  return /^GRAB\*/i.test(name) ? "Grab" : name;
}

export function payeeKey(counterparty: string) {
  return merchantName(counterparty).toUpperCase();
}
