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

/** Another figure, often the leading groups or digits of the one the email prints. */
const otherFigure = gen.oneOf(
  rupiah.map((value) => () => value),
  gen
    .constantFrom(10, 100, 1000, 1_000_000)
    .map((cut) => (whole: number) => Math.max(1, Math.floor(whole / cut))),
);

propTest(
  "ground: an amount the email does not print fails, even as a piece of one it prints",
  property(email, otherFigure, (spec, pick, cx) => {
    const { text, item } = render(spec);
    const absent = renderAmount(spec.amountStyle, pick(spec.whole));
    cx.assume(absent !== item.amountText && absent !== item.feeText);
    cx.collect(text.includes(absent) ? "a piece of a number" : "nowhere");
    const result = ground({ ...item, amountText: absent }, null, { text });
    expect(result.failed, absent).toEqual(["amountText"]);
  }).cover("a piece of a number", 10),
);

propTest(
  "ground: a number cut from either end of an amount fails",
  property(email, gen.int({ min: 1, max: 12 }), gen.bool(), (spec, cut, fromStart, cx) => {
    const { text, item } = render({ ...spec, fee: null });
    const figure = item.amountText.replace(/^\D+/, "");
    cx.assume(cut < figure.length);
    const piece = fromStart ? figure.slice(cut) : figure.slice(0, -cut);
    cx.assume(/^\d.*\d$|^\d$/.test(piece));
    // A date or a time may hold the same digits as a number of its own.
    cx.assume(!text.replace(item.amountText, "").match(new RegExp(`(?<![\\d.,:-])${piece.replace(/\./g, "\\.")}(?![\\d.,:-])`)));
    cx.collect(fromStart ? "tail" : "head");
    expect(ground({ ...item, amountText: piece }, null, { text }).failed, piece).toEqual([
      "amountText",
    ]);
  })
    .cover("tail", 10)
    .cover("head", 10),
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

propTest(
  "resolve: a total with no marker counts only when it is the amount or the amount plus the fee",
  property(rupiah, gen.option(gen.int({ min: 1, max: 99_999 })), otherFigure, gen.bool(), (whole, fee, pick, sum, cx) => {
    const total = sum ? whole + (fee ?? 0) : pick(whole);
    const agrees = total === whole || total === whole + (fee ?? 0);
    cx.collect(agrees ? "agrees" : "differs");
    const item: ExtractedItem = {
      ...blank,
      amountText: `Rp ${grouped(whole, ".")}`,
      feeText: fee === null ? null : `Rp ${grouped(fee, ".")}`,
      totalText: grouped(total, "."),
      parties: [{ text: "Shop", role: "merchant" }],
    };
    const resolved = resolveItem(item, { ownerNames: [], receivedAt, zone: "WIB" });
    if (!agrees) {
      expect(resolved, item.totalText!).toMatchObject({ reason: "total" });
      return;
    }
    expect(resolved, item.totalText!).toMatchObject({ money: { amount: total * 100 } });
  })
    .cover("agrees", 20)
    .cover("differs", 20),
);
