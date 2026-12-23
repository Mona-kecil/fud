import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect } from "vitest";
import { minor, row } from "./fixtures.ts";
import { match, type Candidate, type Sighting } from "./match.ts";
import type { LocalDate } from "./model.ts";

const hour = 3_600_000;

// Few values each, so two sides often share a reference, a word, money and a time.
const side = gen.record({
  sender: gen.constantFrom("bank.test", "merchant.test", "other.test", null),
  reference: gen.constantFrom(null, "INV-000001", "INV-000002", "77"),
  copy: gen.constantFrom("a", "b", "c"),
  fee: gen.constantFrom(null, null, minor(100)),
  direction: gen.constantFrom("out", "out", "in"),
  money: gen.constantFrom(
    { amount: minor(100), currency: "IDR" },
    { amount: minor(200), currency: "IDR" },
    { amount: minor(5), currency: "USD" },
    { amount: minor(6), currency: "USD" },
  ),
  stated: gen.constantFrom(null, null, minor(100)),
  occurredAt: gen.constantFrom(0, hour, hour + 1, 72 * hour, 72 * hour + 1),
  counterparty: gen.constantFrom(
    "Rekaan",
    "REKAAN JAKARTA",
    "Khayalan",
    "Toko",
    "GOJ* INV-000001",
  ),
});

type Side = Parameters<Parameters<typeof side.map>[0]>[0];

// A copy is of one mail, so two sides that copy alike write their time alike.
const sighting = ({ stated, fee, copy, ...rest }: Side): Sighting => {
  const statedIdr = rest.money.currency === "IDR" ? null : stated;
  return {
    ...rest,
    copy,
    wording: copy,
    toTheSecond: copy === "a",
    dayOnly: copy === "c",
    statedIdr,
    figures: [
      rest.money,
      ...(fee === null ? [] : [{ amount: fee, currency: rest.money.currency }]),
      ...(statedIdr === null ? [] : [{ amount: statedIdr, currency: "IDR" }]),
    ],
  };
};

const candidate = (spec: Side): Candidate => {
  const sight = sighting(spec);
  const { sender, reference, copy, figures, statedIdr, occurredAt, counterparty } = sight;
  return {
    dayOnly: sight.dayOnly,
    onlyItem: true,
    row: row({
      direction: sight.direction,
      money: sight.money,
      occurredAt,
      counterparty,
      reference,
      idr:
        statedIdr === null
          ? null
          : {
              amount: statedIdr,
              rate: "20",
              rateDate: "2026-06-10" as LocalDate,
              rateSource: "statement",
            },
    }),
    reports: [{ sender, reference, copy, wording: sight.wording, figures, statedIdr }],
  };
};

propTest(
  "match: which side arrived first does not change what the table says of the pair",
  property(side, side, (a, b, cx) => {
    const forward = match(sighting(a), [candidate(b)], { ownerNames: [], zone: "WIB" }).kind;
    cx.collect(forward);
    expect(match(sighting(b), [candidate(a)], { ownerNames: [], zone: "WIB" }).kind).toBe(forward);
  })
    .cover("link", 3)
    .cover("duplicate", 5)
    .cover("new", 30),
);
