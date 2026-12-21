export type Mask = { kind: "email" | "nik" | "phone" | "card" | "account"; original: string };
export type Redaction = { text: string; masks: Mask[] };

const notAmount = String.raw`(?<!(?:Rp\.?|IDR|USD|SGD|MYR|EUR|AUD|JPY|GBP|CNY|HKD|THB|SAR)\s{0,3})`;
const notInsideNumber = String.raw`(?<![\d.,\w])`;
const notNumberTail = String.raw`(?!\d|[.,]\d)`;

const rules: { kind: Mask["kind"]; pattern: RegExp; mask: (match: RegExpExecArray) => string }[] = [
  {
    kind: "email",
    pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g,
    mask: () => "[email]",
  },
  {
    kind: "nik",
    pattern: /\b((?:NIK|KTP)\b[^0-9\n]{0,15})\d{16}(?!\d)/gi,
    mask: (m) => `${m[1]}[nik]`,
  },
  {
    kind: "phone",
    pattern: new RegExp(
      `${notAmount}${notInsideNumber}(?:\\+62|62|0)[ -]?8\\d{1,2}[ -]?\\d{3,4}[ -]?\\d{2,5}${notNumberTail}`,
      "g",
    ),
    mask: () => "[phone]",
  },
  {
    kind: "phone",
    pattern: new RegExp(
      `${notInsideNumber}(?:\\+62[ -]?\\d{1,3}[ -]?\\d{3,4}[ -]?\\d{3,5}|\\(0\\d{1,3}\\)[ -]?\\d{5,8})${notNumberTail}`,
      "g",
    ),
    mask: () => "[phone]",
  },
  {
    kind: "card",
    pattern: new RegExp(`${notInsideNumber}\\d{4}[ -]\\d{4}[ -]\\d{4}[ -](\\d{4})(?!\\d)`, "g"),
    mask: (m) => `**** **** **** ${m[1]}`,
  },
  {
    kind: "account",
    pattern: new RegExp(`${notAmount}${notInsideNumber}(\\d{6,15})(\\d{4})${notNumberTail}`, "g"),
    mask: (m) => `${"*".repeat(m[1].length)}${m[2]}`,
  },
];

export function redact(text: string): Redaction {
  const masks: Mask[] = [];
  let out = text;
  for (const { kind, pattern, mask } of rules) {
    out = out.replace(pattern, (...args) => {
      const groups = args.slice(0, -2) as string[];
      const match = Object.assign(groups, { index: 0, input: out }) as unknown as RegExpExecArray;
      masks.push({ kind, original: groups[0] });
      return mask(match);
    });
  }
  return { text: out, masks };
}

export function redactSender(from: string): string {
  return from.replace(/[A-Za-z0-9._%+-]+@/g, "***@");
}
