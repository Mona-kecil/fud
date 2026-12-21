import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect } from "vitest";
import { addDays } from "./calendar.ts";
import { blank } from "./fixtures.ts";
import { ground } from "./ground.ts";
import type { ExtractedItem, LocalDate, TimeZone } from "./model.ts";
import { isUnresolvable, resolveItem } from "./resolve.ts";

const grouped = (value: number, mark: string) =>
  String(value).replace(/\B(?=(\d{3})+(?!\d))/g, mark);
const pad = (value: number) => String(value).padStart(2, "0");

const monthNames = {
  idShort: ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"],
  idLong: [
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
  ],
  enShort: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  enLong: [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ],
};

const offsets: Record<TimeZone, string> = { WIB: "+07:00", WITA: "+08:00", WIT: "+09:00" };
const receivedAt = Date.parse("2026-12-21T09:00:00+07:00");

const rupiah = gen.oneOf(
  gen.int({ min: 1, max: 12 }),
  gen.int({ min: 995, max: 1005 }),
  gen.int({ min: 1, max: 5_000_000_000 }),
);

const email = gen.record({
  whole: rupiah,
  fee: gen.option(gen.int({ min: 1, max: 99_999 })),
  amountStyle: gen.constantFrom("id", "idDecimal", "en", "enDecimal", "rpPlain"),
  day: gen.int({ min: 0, max: 800 }),
  dateStyle: gen.constantFrom("idShort", "idLong", "enShort", "enLong", "iso", "dmy"),
  hour: gen.int({ min: 0, max: 23 }),
  minute: gen.int({ min: 0, max: 59 }),
  second: gen.int({ min: 0, max: 59 }),
  direction: gen.constantFrom("out", "in"),
  zone: gen.constantFrom("WIB", "WITA", "WIT"),
});

function renderAmount(style: string, value: number) {
  switch (style) {
    case "id":
      return `Rp ${grouped(value, ".")}`;
    case "idDecimal":
      return `Rp ${grouped(value, ".")},00`;
    case "en":
      return `IDR ${grouped(value, ",")}`;
    case "enDecimal":
      return `IDR ${grouped(value, ",")}.00`;
    default:
      return `Rp${value}`;
  }
}

function render(spec: {
  whole: number;
  fee: number | null;
  amountStyle: string;
  day: number;
  dateStyle: string;
  hour: number;
  minute: number;
  second: number;
  direction: "out" | "in";
  zone: TimeZone;
}) {
  const date = addDays("2025-01-01" as LocalDate, spec.day);
  const [year, month, day] = [date.slice(0, 4), Number(date.slice(5, 7)), date.slice(8)];
  const names = monthNames[spec.dateStyle as keyof typeof monthNames];
  const dateText =
    spec.dateStyle === "iso"
      ? date
      : spec.dateStyle === "dmy"
        ? `${day}-${pad(month)}-${year}`
        : `${day} ${names![month - 1]} ${year}`;
  const timeText = `${pad(spec.hour)}:${pad(spec.minute)}:${pad(spec.second)}`;
  const amountText = renderAmount(spec.amountStyle, spec.whole);
  const feeText = spec.fee === null ? null : renderAmount(spec.amountStyle, spec.fee);
  const party = "Fable & Fern Cafe";
  const text = [
    "Transaksi berhasil",
    `Jumlah | : | ${amountText}`,
    feeText === null ? "" : `Biaya | : | ${feeText}`,
    `Tanggal | ${dateText}`,
    `Waktu | ${timeText}`,
    `Penerima | ${party}`,
  ].join("\n");
  const item: ExtractedItem = {
    ...blank,
    amountText,
    feeText,
    dateText,
    timeText,
    direction: spec.direction,
    parties: [{ text: party, role: spec.direction === "out" ? "payee" : "payer" }],
  };
  const expectedAt = Date.parse(`${date}T${timeText}${offsets[spec.zone]}`);
  return { text, item, party, expectedAt };
}

propTest(
  "resolve: amount and date rendered into an email come back from resolveItem, and ground passes",
  property(email, (spec, cx) => {
    const { text, item, party, expectedAt } = render(spec);
    cx.collect(spec.fee === null ? "no fee" : "fee");
    const resolved = resolveItem(item, { ownerNames: [], receivedAt, zone: spec.zone });
    expect(isUnresolvable(resolved), text).toBe(false);
    if (isUnresolvable(resolved)) return;
    expect(resolved.money, text).toEqual({
      amount: (spec.whole + (spec.fee ?? 0)) * 100,
      currency: "IDR",
    });
    expect(resolved.occurredAt, text).toBe(expectedAt);
    expect(resolved.dateFromReceipt).toBe(false);
    expect(resolved.counterparty).toBe(party);
    expect(ground(item, resolved.counterparty, { text })).toEqual({ failed: [], passed: true });
  }).cover("fee", 20),
);

propTest(
  "ground: an amount text that is not in the email fails",
  property(email, rupiah, (spec, other, cx) => {
    const { text, item } = render(spec);
    const absent = renderAmount(spec.amountStyle, other);
    cx.assume(!text.includes(absent));
    cx.collect(other === spec.whole ? "same amount" : "other amount");
    const result = ground({ ...item, amountText: absent }, null, { text });
    expect(result.passed, absent).toBe(false);
    expect(result.failed).toEqual(["amountText"]);
  }),
);

propTest(
  "ground: an amount with its grouping marks stripped fails",
  property(email, (spec, cx) => {
    cx.assume(spec.whole >= 1000);
    cx.assume(spec.amountStyle !== "rpPlain");
    const { text, item } = render(spec);
    const stripped = item.amountText.replace(/[.,](?=\d{3}\b)/g, "");
    cx.assume(!text.includes(stripped));
    expect(ground({ ...item, amountText: stripped }, null, { text }).failed).toEqual([
      "amountText",
    ]);
  }),
);
