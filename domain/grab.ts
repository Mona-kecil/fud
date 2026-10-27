import { slimHtml } from "./emailBody";
import type { EmailPayload } from "./emailPayload";
import type { ParsedGrabReceipt, Parser } from "./parsers";

export type GrabTrip = Pick<ParsedGrabReceipt, "kind" | "from" | "to">;

const entities: Record<string, string> = {
  amp: "&",
  apos: "'",
  quot: '"',
  lt: "<",
  gt: ">",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  ndash: "–",
  mdash: "—",
  rsquo: "’",
  lsquo: "‘",
};

function bodyLines(email: Readonly<EmailPayload>): string[] {
  const body =
    email.html === undefined
      ? (email.text ?? "")
      : slimHtml(email.html)
          .replace(/<\/?(?:p|div|br|td|tr|h[1-6]|table)\b[^>]*>/gi, "\n")
          .replace(/<[^>]*>/g, "")
          .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
            if (!name.startsWith("#")) return entities[name.toLowerCase()] ?? entity;
            const hex = name[1].toLowerCase() === "x";
            const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
            return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
              ? String.fromCodePoint(code)
              : entity;
          });
  return body
    .split(/[\n\t]/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function bookingCode(lines: string[]): string {
  const value = lines
    .find((line) => /^(?:Booking ID|Kode Booking):/i.test(line))
    ?.replace(/^[^:]+:\s*/, "");
  if (!value || !/^A-[A-Z0-9]+$/i.test(value)) {
    throw new Error("Missing or invalid Grab booking code");
  }
  return value.toUpperCase();
}

function amount(lines: string[]): number {
  const total = lines.findIndex((line) => line === "Total Paid" || line === "Total");
  if (total === -1 || !lines[total + 1]) throw new Error("Missing Grab total");
  const parts = /^RP\s*(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{2}))?$/i.exec(lines[total + 1]);
  if (!parts) throw new Error("Invalid Grab total");
  const amountMinor = Number(parts[1].replace(/\./g, "")) * 100 + Number(parts[2] ?? 0);
  if (!Number.isSafeInteger(amountMinor)) throw new Error("Invalid Grab total");
  return amountMinor;
}

function ridePlaces(lines: string[]): { from: string; to: string } {
  const start = lines.indexOf("Your Trip");
  const places = lines
    .slice(start === -1 ? lines.length : start + 1)
    .flatMap((line, index, trip) =>
      /^\d{1,2}:\d{2}\s*[AP]M$/i.test(line) && index > 0 ? [trip[index - 1]] : [],
    );
  if (
    places.length !== 2 ||
    places.some((place) => /^(?:⋮+|\d+(?:\.\d+)? km\b|\d{1,2}:\d{2}\s*[AP]M$)/i.test(place))
  ) {
    throw new Error("Missing or invalid Grab ride places");
  }
  return { from: places[0], to: places[1] };
}

function tipPlaces(lines: string[]): { from: string; to: string } {
  const from = lines
    .find((line) => /^(?:From|Lokasi Penjemputan):/.test(line))
    ?.replace(/^[^:]+:\s*/, "");
  const to = lines.find((line) => /^(?:To|Lokasi Tujuan):/.test(line))?.replace(/^[^:]+:\s*/, "");
  if (!from || !to) throw new Error("Missing Grab tip places");
  return { from, to };
}

export const grabSubject = "Your Grab E-Receipt";

export const grabParser: Parser = {
  id: "grab-receipt",
  matchesSender: (sender) =>
    /^(?:no-reply@grab\.com|[^<>]*<\s*no-reply@grab\.com\s*>)$/i.test(sender.trim()),
  parse: (email) => {
    if (email.subject !== grabSubject) return null;
    const lines = bodyLines(email);
    const tip = lines.some((line) =>
      /^(?:Thanks! Your tip goes a long way|Terima kasih! Tip darimu sudah disalurkan)/.test(line),
    );
    const ride = lines.includes("Your Trip") || lines.includes("Hope you enjoyed your ride!");
    if (!tip && !ride) return null;
    return {
      type: "grabReceipt",
      grabReceipt: {
        bookingCode: bookingCode(lines),
        kind: tip ? "tip" : "ride",
        amountMinor: amount(lines),
        currency: "IDR",
        ...(tip ? tipPlaces(lines) : ridePlaces(lines)),
      },
    };
  },
};

export function grabBookingCode(counterparty: string): string | undefined {
  return /^GRAB\*\s+(A-[A-Z0-9]+)$/i.exec(counterparty.trim())?.[1].toUpperCase();
}

export function grabTrip(
  charge: { counterparty: string; amountMinor: number; currency: string },
  receipts: readonly ParsedGrabReceipt[],
): GrabTrip | undefined {
  const code = grabBookingCode(charge.counterparty);
  if (!code) return undefined;
  const matching = receipts.filter((receipt) => receipt.bookingCode === code);
  const ride = matching.find((receipt) => receipt.kind === "ride");
  const tip = matching.find((receipt) => receipt.kind === "tip");
  const exact = matching.filter(
    (receipt) => receipt.amountMinor === charge.amountMinor && receipt.currency === charge.currency,
  );
  const kind = (exact.find((receipt) => receipt.kind === "ride") ?? exact[0] ?? ride ?? tip)?.kind;
  const places = ride ?? tip;
  if (!kind || !places) return undefined;
  return {
    kind,
    from: ride ? places.from : places.from.split(",", 1)[0].trim(),
    to: ride ? places.to : places.to.split(",", 1)[0].trim(),
  };
}
