import { describe, expect, test } from "vitest";
import { minor, row } from "./fixtures.ts";
import {
  answerDuplicate,
  attach,
  candidateOf,
  distinctiveWords,
  match,
  senderOf,
  sightingOf,
  referenceOf,
  type Candidate,
  type Report,
  type Sighting,
} from "./match.ts";
import type { ExtractedItem, LocalDate, Source, SourceRecord, Transaction } from "./model.ts";
import { isUnresolvable, resolveItem } from "./resolve.ts";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const noon = Date.UTC(2026, 5, 10, 5);

const rupiah = (amount: number) => ({ amount: minor(amount), currency: "IDR" });

const sighting = (over: Partial<Sighting> = {}): Sighting => ({
  sender: "merchant.test",
  reference: null,
  copy: "item",
  wording: "",
  figures: [],
  toTheSecond: true,
  dayOnly: false,
  direction: "out",
  money: { amount: minor(100), currency: "IDR" },
  statedIdr: null,
  occurredAt: noon,
  counterparty: "Rekaan",
  ...over,
});

const candidate = (
  over: Partial<Transaction> = {},
  report: Partial<Report> = {},
): Candidate => ({
  row: row({ occurredAt: noon, counterparty: "REKAAN JAKARTA", ...over }),
  reports: [
    {
      sender: "bank.test",
      reference: null,
      copy: "row",
      wording: "",
      figures: [],
      statedIdr: null,
      ...report,
    },
  ],
  dayOnly: false,
  onlyItem: true,
});

const outcome = (item: Sighting, candidates: ReadonlyArray<Candidate>, ownerNames: string[] = []) => {
  const found = match(item, candidates, { ownerNames, zone: "WIB" });
  if (found.kind === "link") return `link ${found.row.id}`;
  if (found.kind === "duplicate") return `duplicate ${found.rows.map((r) => r.id).join()}`;
  return "new";
};

const usd = (amount: number) => ({ amount: minor(amount), currency: "USD" });
const statement = {
  amount: minor(100),
  rate: "1",
  rateDate: "2026-06-10" as LocalDate,
  rateSource: "statement" as const,
};

const ref = "INV-2026-77";

describe("proof links", () => {
  const sameBank = { sender: "bank.test", reference: ref };

  test("the same sender, every field the same, time to the second: sent twice", () => {
    const item = sighting({ ...sameBank, copy: "row" });
    expect(outcome(item, [candidate({}, { reference: ref })])).toBe("link t");
    const unreferenced = sighting({ sender: "bank.test", copy: "row" });
    expect(outcome(unreferenced, [candidate()])).toBe("link t");
  });

  test("the same fields under another name ask", () => {
    const item = sighting({ sender: "bank.test", copy: "row", wording: "tip" });
    expect(outcome(item, [candidate({ id: "ride" })])).toBe("duplicate ride");
  });

  test("a copy joins the row that holds it, not another its reference fits", () => {
    const item = sighting({ ...sameBank, copy: "row" });
    const rows = [
      candidate({ id: "receipt" }, { sender: "merchant.test", reference: ref, copy: "other" }),
      candidate({ id: "alert" }, { reference: ref }),
    ];
    expect(outcome(item, rows)).toBe("link alert");
  });

  test("another sender, equal money, a reference that fits, within 3 days", () => {
    const item = sighting({ reference: ref, counterparty: "Lain", occurredAt: noon + 3 * day });
    expect(outcome(item, [candidate({ reference: ref, counterparty: "Beda" })])).toBe("link t");
  });

  test("a code printed as a word in the other side's name fits", () => {
    const item = sighting({ reference: "A-7XY12345", counterparty: "Grab" });
    const rows = [candidate({ counterparty: "GOJ* A-7XY12345", occurredAt: noon - 2 * day })];
    expect(outcome(item, rows)).toBe("link t");
    const reverse = sighting({ counterparty: "GOJ* A-7XY12345" });
    expect(outcome(reverse, [candidate({ counterparty: "Lain", reference: "A-7XY12345" })])).toBe(
      "link t",
    );
  });

  test("a code must stand as a word, be long and hold a digit", () => {
    const rows = [candidate({ counterparty: "GOJ* XA-7XY12345Z 99999 ABCDEFGH" })];
    // Other money, so nothing but the code could make it ask.
    const item = sighting({ money: rupiah(9_000_000), occurredAt: noon + 2 * hour });
    for (const reference of ["A-7XY12345", "99999", "ABCDEFGH"])
      expect(outcome({ ...item, reference }, rows)).toBe("new");
  });

  test.each([
    ["pending on grounding", "grounding"],
    ["pending as a duplicate", "duplicate"],
    ["a draft", "draft"],
  ] as const)("a row %s takes no link", (_, pendingReason) => {
    const only = candidate({ status: "pending", pendingReason, reference: ref });
    expect(outcome(sighting({ reference: ref }), [only])).toBe("duplicate t");
  });

  test("a row waiting for its rate takes a link", () => {
    const only = candidate({ status: "pending", pendingReason: "fx", reference: ref });
    expect(outcome(sighting({ reference: ref }), [only])).toBe("link t");
  });
});

describe("anything less asks", () => {
  test.each([
    ["no seconds", { toTheSecond: false }],
    ["no seconds, days later", { toTheSecond: false, occurredAt: noon + 3 * day }],
  ])("the same sender and fields with %s", (_, over) => {
    const item = sighting({ sender: "bank.test", copy: "row", ...over });
    expect(outcome(item, [candidate()])).toBe("duplicate t");
  });

  test("the same sender, reference and money, something else differing", () => {
    const item = sighting({ sender: "bank.test", reference: ref });
    const rows = [candidate({ reference: ref }, { reference: ref })];
    expect(outcome(item, rows)).toBe("duplicate t");
    expect(outcome({ ...item, occurredAt: noon + 3 * day + 1 }, rows)).toBe("new");
    expect(outcome({ ...item, money: rupiah(101) }, rows)).toBe("new");
  });

  test("a reference that fits with other money: a tip, or a fee", () => {
    const item = sighting({ reference: ref, money: rupiah(101), occurredAt: noon + 3 * day });
    const rows = [candidate({ reference: ref })];
    expect(outcome(item, rows)).toBe("duplicate t");
    expect(outcome({ ...item, occurredAt: noon + 3 * day + 1 }, rows)).toBe("new");
  });

  test("a reference that fits two rows", () => {
    const rows = [candidate({ id: "a", reference: ref }), candidate({ id: "b" }, { reference: ref })];
    expect(outcome(sighting({ reference: ref }), rows)).toBe("duplicate a,b");
  });

  // Words no longer link: the names match and it still asks.
  test.each(["REKAAN JAKARTA", "Lain"])("equal money within a day, named %s", (counterparty) => {
    const rows = [candidate({ counterparty })];
    expect(outcome(sighting({ occurredAt: noon + day }), rows)).toBe("duplicate t");
    expect(outcome(sighting({ occurredAt: noon - day }), rows)).toBe("duplicate t");
    expect(outcome(sighting({ occurredAt: noon + day + 1 }), rows)).toBe("new");
    expect(outcome(sighting({ occurredAt: noon + day, sender: "bank.test" }), rows)).toBe("new");
  });

  // V1 holds 82 pairs of one sum within an hour and 360 within a day: most are two payments.
  describe("equal money hours apart", () => {
    const later = (over: Partial<Sighting> = {}) => sighting({ occurredAt: noon + 9 * hour, ...over });

    test.each([
      ["no codes", later(), candidate()],
      ["a code on one side", later({ reference: "A-22222222" }), candidate()],
      ["two references, but one name", later({ reference: "999988887777" }), candidate({ reference: "A-11111111" })],
    ])("%s asks", (_, item, row) => {
      expect(outcome(item, [row])).toBe("duplicate t");
    });

    // One payment each. The marks that differ are a bank's own number, a terminal, a date, a
    // card, a shop's name or an invoice, and none says which purchase it was.
    test.each([
      ["GRAB* A-7X00001", null, "GRAB* A-7X00001", null],
      ["7-ELEVEN", null, "7-ELEVEN JAKARTA", null],
      ["Microsoft Office365", null, "OFFICE365", null],
      ["Indomaret", "INV-2026-8899", "INDOMARET T4K892", "20260610120000123456"],
      ["PLN Pascabayar", "512345678901", "PLN 2026-06-10", null],
      ["Tokopedia", "INV-554433", "TOKOPEDIA 411111****1234", null],
      ["iCloud+ 500 GB", "FICT23A006", "APPLE.COM/BILL", "20260610120005123456"],
      ["Kopi Kenangan", "ORD-987654", "MIDTRANS", "20260610120005123456"],
      ["Warung", "12345", "MIDTRANS 12345", "BCA-999999"],
      ["Gojek", "GK-998877", "GOJEK A-7X00001", null],
    ])("%s (%s) asks about %s (%s)", (counterparty, reference, name, theirs) => {
      const row = candidate({ counterparty: name, reference: theirs });
      expect(outcome(later({ counterparty, reference }), [row])).toBe("duplicate t");
    });

    test.each([
      ["two references", later({ reference: "A-22222222", counterparty: "Lain" }), candidate({ reference: "A-11111111" })],
      ["a code in the name", later({ counterparty: "GRAB* A-22222222" }), candidate({ reference: "A-11111111" })],
      ["codes in both names", later({ counterparty: "GRAB* A-22222222" }), candidate({ counterparty: "GRAB* A-11111111" })],
    ])("%s of one series that differ are two payments", (_, item, row) => {
      expect(outcome(item, [row])).toBe("new");
      expect(outcome({ ...item, occurredAt: noon + hour }, [row])).toBe("duplicate t");
    });
  });

  describe("a side with no time, and a word shared", () => {
    const untimed = (over: Partial<Sighting>) =>
      sighting({ dayOnly: true, occurredAt: noon + 6 * hour, ...over });

    test.each([
      ["a foreign receipt", untimed({ money: usd(5) })],
      ["that receipt with California's date", untimed({ money: usd(5), occurredAt: noon - day })],
      ["a receipt without the folded fee", untimed({ money: rupiah(1_000_100) })],
    ])("%s asks about that day's charge", (_, item) => {
      expect(outcome(item, [candidate()])).toBe("duplicate t");
      expect(outcome({ ...item, counterparty: "Lain" }, [candidate()])).toBe("new");
    });
  });

  test("related money asks within an hour only", () => {
    const item = sighting({ money: rupiah(101), figures: [rupiah(100)], counterparty: "Lain" });
    expect(outcome({ ...item, occurredAt: noon + hour }, [candidate()])).toBe("duplicate t");
    expect(outcome({ ...item, occurredAt: noon + hour + 1 }, [candidate()])).toBe("new");
  });

  // Rp 10.000 is 1_000_000 sen.
  describe("a fee the bank folded in", () => {
    const rows = [candidate({ money: rupiah(2_500_000) })];
    const bank = sighting({ money: rupiah(3_500_000), occurredAt: noon + hour });

    test("at most Rp 10.000 apart, within an hour, a word shared: asks, from either side", () => {
      expect(outcome(bank, rows)).toBe("duplicate t");
      expect(outcome({ ...bank, money: rupiah(1_500_000) }, rows)).toBe("duplicate t");
    });

    test.each([
      ["more apart", sighting({ money: rupiah(3_500_001) })],
      ["no word shared", { ...bank, counterparty: "Lain" }],
      ["over an hour apart", { ...bank, occurredAt: noon + hour + 1 }],
      ["one sender", { ...bank, sender: "bank.test" }],
    ])("%s asks nothing", (_, item) => {
      expect(outcome(item, rows)).toBe("new");
    });

    test("is a rupiah fee: two foreign amounts that close are two payments", () => {
      const foreign = [candidate({ money: usd(500) })];
      expect(outcome(sighting({ money: usd(600) }), foreign)).toBe("new");
    });
  });

  test("two stated rupiah that differ are not equal money", () => {
    const item = sighting({ money: usd(1_000), statedIdr: minor(16_500_000), reference: ref });
    const stated = (amount: number) => ({ ...statement, amount: minor(amount) });
    const byRate = candidate({ money: usd(1_000), reference: ref, idr: stated(16_000_000) });
    expect(outcome(item, [byRate])).toBe("duplicate t");
    expect(outcome({ ...item, statedIdr: minor(16_000_000) }, [byRate])).toBe("link t");
    expect(outcome({ ...item, statedIdr: null }, [byRate])).toBe("link t");
    // A closed row keeps its market rate, and its sources still say what the bank took.
    const bySource = candidate(
      { money: usd(1_000), reference: ref },
      { statedIdr: minor(16_000_000) },
    );
    expect(outcome(item, [bySource])).toBe("duplicate t");
    expect(outcome({ ...item, statedIdr: minor(16_000_000) }, [bySource])).toBe("link t");
  });

  test("a printed figure meets a printed figure: the bank's price with its fee", () => {
    const bank = sighting({
      money: rupiah(1_025),
      figures: [rupiah(1_000), rupiah(25)],
      counterparty: "Lain",
    });
    expect(outcome(bank, [candidate({ money: rupiah(1_000) })])).toBe("duplicate t");
    const shop = sighting({ money: rupiah(1_000) });
    const rows = [candidate({ money: rupiah(1_025) }, { figures: [rupiah(1_000)] })];
    expect(outcome(shop, rows)).toBe("duplicate t");
    const unnamed = candidate({ money: rupiah(1_025), counterparty: "Lain" });
    expect(outcome(shop, [unnamed])).toBe("new");
  });

  test("two currencies with no figure in common ask when a word is shared", () => {
    const item = sighting({ money: usd(5) });
    expect(outcome(item, [candidate()])).toBe("duplicate t");
    expect(outcome(item, [candidate({ counterparty: "Lain" })])).toBe("new");
    expect(outcome({ ...item, occurredAt: noon + hour + 1 }, [candidate()])).toBe("new");
    // One currency and two amounts further apart than a fee are two payments.
    expect(outcome(sighting({ money: rupiah(1_000_101) }), [candidate()])).toBe("new");
  });
});

describe("who is a candidate", () => {
  test.each([
    ["the other direction", candidate({ direction: "in" })],
    ["a row that has a source from this sender", candidate({}, { sender: "merchant.test" })],
  ])("%s is none", (_, only) => {
    expect(outcome(sighting(), [only])).toBe("new");
  });

  test("a source with no sender never counts as the same sender", () => {
    expect(outcome(sighting({ sender: null }), [candidate({}, { sender: null })])).toBe(
      "duplicate t",
    );
  });
});

describe("a deleted row answers for its own mail", () => {
  const deleted = (over: Partial<Transaction> = {}, report: Partial<Report> = {}) =>
    candidate({ deletedAt: 1, ...over }, report);

  test.each([
    ["the same mail again", sighting({ sender: "bank.test", copy: "row" }), deleted()],
    ["a reference and equal money", sighting({ reference: ref }), deleted({ reference: ref })],
    ["a copy without seconds, hours on", sighting({ sender: "bank.test", copy: "row", toTheSecond: false, occurredAt: noon + 2 * hour }), deleted()],
    ["its sender's reference and sum, hours on", sighting({ sender: "bank.test", reference: ref, occurredAt: noon + 2 * hour }), deleted({ reference: ref })],
    ["equal money that day, with no time", sighting({ dayOnly: true, occurredAt: noon + 6 * hour }), deleted()],
  ])("%s asks", (_, item, only) => {
    expect(outcome(item, [only])).toBe("duplicate t");
  });

  test("equal money within an hour asks", () => {
    expect(outcome(sighting({ occurredAt: noon + hour }), [deleted()])).toBe("duplicate t");
    const reworded = sighting({ sender: "bank.test", copy: "row", wording: "other" });
    expect(outcome(reworded, [deleted()])).toBe("duplicate t");
  });

  test.each([
    ["equal money after an hour", sighting({ occurredAt: noon + hour + 1 }), deleted()],
    ["related money", sighting({ money: rupiah(101), figures: [rupiah(100)] }), deleted()],
    ["a reference with other money", sighting({ reference: ref, money: rupiah(101) }), deleted({ reference: ref })],
    ["another payment by the same sender", sighting({ sender: "bank.test" }), deleted()],
  ])("%s does nothing", (_, item, only) => {
    expect(outcome(item, [only])).toBe("new");
  });

  test("a second row that fits the reference leaves no proof, and both ask", () => {
    const rows = [
      deleted({ id: "a", reference: ref, occurredAt: noon - 2 * hour }),
      candidate({ id: "b", reference: ref }),
    ];
    expect(outcome(sighting({ reference: ref }), rows)).toBe("duplicate b,a");
  });

  test("a row merged into another counts for nothing", () => {
    const rows = [
      deleted({ id: "a", sourceId: "sa", reference: ref }),
      candidate({ id: "b", reference: ref, alsoSourceIds: ["sa"] }),
    ];
    expect(outcome(sighting({ reference: ref }), rows)).toBe("link b");
  });

  test("an item of a mail that holds more is not merged away with its sibling", () => {
    const rows = [
      { ...deleted({ id: "a", sourceId: "sa", reference: ref }), onlyItem: false },
      candidate({ id: "b", reference: "other", alsoSourceIds: ["sa"] }),
    ];
    expect(outcome(sighting({ reference: ref, money: rupiah(100) }), rows)).toBe("duplicate a,b");
  });
});

describe("a side that prints no time asks a day each way", () => {
  // Noon UTC+7 on the 10th. The row is timed, the item dated, unless a case says.
  const start = Date.UTC(2026, 5, 9, 17);
  const end = start + day - 1;
  const untimed = { ...candidate(), dayOnly: true };
  const near = [start - day, noon - day - hour, noon + day + hour, end + day];
  const far = [start - day - 1, end + day + 1];

  test.each(near)("the item has no time, and is at %i", (occurredAt) => {
    expect(outcome(sighting({ dayOnly: true, occurredAt }), [candidate()])).toBe("duplicate t");
  });

  test.each(near)("the row has no time, and the item is at %i", (occurredAt) => {
    expect(outcome(sighting({ occurredAt }), [untimed])).toBe("duplicate t");
  });

  test.each(far)("two local days away is another payment", (occurredAt) => {
    expect(outcome(sighting({ dayOnly: true, occurredAt }), [candidate()])).toBe("new");
  });

  test("a printed figure the two share is enough", () => {
    const item = sighting({
      dayOnly: true,
      occurredAt: end,
      money: rupiah(101),
      figures: [rupiah(100)],
    });
    expect(outcome(item, [candidate()])).toBe("duplicate t");
  });

  test.each([
    ["two printed times", sighting({ occurredAt: noon + day + hour })],
    ["money past a fee apart", sighting({ dayOnly: true, occurredAt: end, money: rupiah(1_000_101) })],
    ["the same sender", sighting({ dayOnly: true, occurredAt: end, sender: "bank.test" })],
  ])("%s ask nothing", (_, item) => {
    expect(outcome(item, [candidate()])).toBe("new");
  });
});

describe("equal money across currencies", () => {
  const charged = sighting({ money: usd(5), statedIdr: minor(100), reference: ref });
  const named = { reference: ref };

  test("a foreign item that states the rupiah equals the rupiah row", () => {
    expect(outcome(charged, [candidate(named)])).toBe("link t");
  });

  test("a rupiah item equals a foreign row whose source stated it", () => {
    const rows = [candidate({ ...named, money: usd(5), idr: statement })];
    expect(outcome(sighting({ reference: ref }), rows)).toBe("link t");
  });

  test.each(["frankfurter", "owner"] as const)("never against a rate by %s", (rateSource) => {
    const rows = [candidate({ ...named, money: usd(5), idr: { ...statement, rateSource } })];
    expect(outcome(sighting({ reference: ref }), rows)).toBe("duplicate t");
  });
});

describe("distinctive words", () => {
  test("drops legal forms, trades, cities, numbers, short words and the Owner's name", () => {
    expect([...distinctiveWords("PT Toko Nara Rekaan 24 Jaya Jakarta KM5 ab", ["Nara Contoh"])]).toEqual(
      ["rekaan"],
    );
  });

  test("a shared trade word is not a shared name", () => {
    const item = sighting({ counterparty: "Toko Rekaan", money: usd(5) });
    expect(outcome(item, [candidate({ counterparty: "Toko Khayalan" })])).toBe("new");
  });

  test("the Owner's name is not distinctive", () => {
    const item = sighting({ counterparty: "Nara Contoh", money: usd(5) });
    const rows = [candidate({ counterparty: "Nara Contoh" })];
    expect(outcome(item, rows)).toBe("duplicate t");
    expect(outcome(item, rows, ["Nara Contoh"])).toBe("new");
  });
});

describe("what a source says", () => {
  test.each([
    ["  INV-1  ", "INV-1"],
    ["530000000001", "530000000001"],
    ["", null],
    [null, null],
  ])("reference %j", (text, expected) => {
    expect(referenceOf(text)).toBe(expected);
  });

  const from = (address: string): Source => ({
    kind: "gmail",
    mailbox: "kotak@contoh.test",
    messageId: "m",
    from: address,
    subject: "s",
    receivedAt: 0,
  });

  test("a sender is the listed domain that covers the address, or a forwarded subject", () => {
    const senders = [
      { kind: "domain" as const, domain: "bank.contoh.test" },
      { kind: "forwarded" as const, subject: "s" },
    ];
    expect(senderOf(from("Bank <alerts@mail.bank.contoh.test>"), senders)).toBe("bank.contoh.test");
    expect(senderOf(from("x@evilbank.contoh.test"), [])).toBe("evilbank.contoh.test");
    expect(senderOf(from("Saya <Kotak@Contoh.test>"), senders)).toBe("forwarded:s");
    expect(senderOf(from("saya@lain.contoh.test"), senders)).toBe("forwarded:s");
    expect(senderOf({ kind: "csv", consentId: "c" }, senders)).toBeNull();
  });
});

describe("a mail's figures and copy", () => {
  const extracted = (over: Partial<ExtractedItem> = {}): ExtractedItem => ({
    amountText: "IDR 100,000.00",
    feeText: null,
    totalText: null,
    statedIdrText: null,
    dateText: "2026-06-10",
    timeText: "12:00:00",
    direction: "out",
    parties: [{ text: "Rekaan", role: "payee" }],
    accountText: null,
    referenceText: null,
    bankTransfer: false,
    suggestedCategoryId: null,
    categorySure: false,
    itemText: null,
    note: null,
    ...over,
  });
  const source = (id: string, address: string): SourceRecord["source"] => ({
    kind: "gmail",
    mailbox: "kotak@contoh.test",
    messageId: id,
    from: address,
    subject: "s",
    receivedAt: noon,
  });
  const sight = (item: ExtractedItem) => {
    const resolved = resolveItem(item, { ownerNames: [], receivedAt: noon, zone: "WIB" });
    if (isUnresolvable(resolved)) throw new Error("unresolvable");
    return sightingOf(source("new", "x@merchant.test"), item, resolved, []);
  };

  test("figures are the amount, the total, the amount with its fee and the stated rupiah", () => {
    const item = extracted({ amountText: "USD 10.00", feeText: "USD 1.00", statedIdrText: "Rp 9" });
    expect(sight(item).figures.map((f) => `${f.currency} ${f.amount}`)).toEqual([
      "USD 1000",
      "USD 1100",
      "IDR 900",
    ]);
  });

  test("seconds written beside the date count, and a dotted date is no time", () => {
    const written = (dateText: string, timeText: string | null) =>
      sight(extracted({ dateText, timeText })).toTheSecond;
    expect(written("10 Jun 2026 12:00:05", null)).toBe(true);
    expect(written("10.06.2026", "12:00")).toBe(false);
    expect(written("10.06.2026", null)).toBe(false);
  });

  test("an item's name and note are its wording, not its copy", () => {
    const plain = sight(extracted({}));
    const named = sight(extracted({ itemText: "Kopi", note: "Pagi" }));
    expect(named.copy).toBe(plain.copy);
    expect(named.wording).not.toBe(plain.wording);
  });

  test("wording is the same whatever its case and spacing", () => {
    const wording = (itemText: string | null, note: string | null = null) =>
      sight(extracted({ itemText, note })).wording;
    expect(wording(" Kopi   Susu ")).toBe(wording("kopi susu"));
    expect(wording("")).toBe(wording(null));
    expect(wording("Kopi")).not.toBe(wording(null, "Kopi"));
    expect(wording("Ride")).not.toBe(wording("Tip"));
  });

  test("seconds and a date make a time to the second", () => {
    expect(sight(extracted()).toTheSecond).toBe(true);
    expect(sight(extracted({ timeText: "12:00" })).toTheSecond).toBe(false);
    expect(sight(extracted({ dateText: null })).toTheSecond).toBe(false);
  });

  test("a copy differs with any copied field, and not with a label", () => {
    const first = sight(extracted()).copy;
    expect(sight(extracted({ bankTransfer: true, categorySure: true })).copy).toBe(first);
    for (const over of [{ referenceText: "x" }, { accountText: "x" }, { timeText: "12:00:01" }])
      expect(sight(extracted(over)).copy).not.toBe(first);
  });

  test("a later source answers with the items that meet the row's money", () => {
    const record = (id: string, items: ExtractedItem[]): [string, SourceRecord] => [
      id,
      {
        id,
        source: source(id, "x@shop.test"),
        extraction: { model: "gemini@x", promptVersion: "t", extractedAt: 1, items },
        createdAt: 0,
      },
    ];
    const sources = new Map([
      record("first", [extracted({ referenceText: "A" }), extracted({ referenceText: "B" })]),
      record("later", [
        extracted({ amountText: "IDR 5.00", referenceText: "C" }),
        extracted({ referenceText: "D" }),
      ]),
    ]);
    const held = row({
      money: rupiah(10_000_000),
      sourceId: "first",
      itemIndex: 1,
      alsoSourceIds: ["later"],
    });
    expect(candidateOf(held, sources, []).reports.map((report) => report.reference)).toEqual([
      "B",
      "D",
    ]);
    expect(candidateOf(held, sources, [])).toMatchObject({ dayOnly: false, onlyItem: false });
  });

  test("a row has no time when the mail that made it printed none", () => {
    const record = (id: string, over: Partial<ExtractedItem>): [string, SourceRecord] => [
      id,
      {
        id,
        source: source(id, "x@shop.test"),
        extraction: {
          model: "gemini@x",
          promptVersion: "t",
          extractedAt: 1,
          items: [extracted(over)],
        },
        createdAt: 0,
      },
    ];
    const sources = new Map([
      record("dated", { dateText: "10 Jun 2026", timeText: null }),
      record("timed", { dateText: "10 Jun 2026", timeText: "12:00" }),
    ]);
    const held = (first: string, later: string) =>
      candidateOf(row({ sourceId: first, alsoSourceIds: [later] }), sources, []);
    expect(held("dated", "timed")).toMatchObject({ dayOnly: true, onlyItem: true });
    // A later mail does not move the row's time.
    expect(held("timed", "dated").dayOnly).toBe(false);
  });
});

const context = { now: 9, zone: "WIB", lockedYears: [2025] } as const;
const pending = row({
  id: "p",
  sourceId: "sp",
  alsoSourceIds: ["sq"],
  status: "pending",
  pendingReason: "duplicate",
  occurredAt: noon,
  note: "from the receipt",
});
const onRecord = (over: Partial<Transaction> = {}) =>
  row({ id: "r", sourceId: "sr", alsoSourceIds: ["sx"], occurredAt: noon, ...over });
const gone = (id: string) => ({
  op: "set",
  entity: "transaction",
  id,
  set: { deletedAt: 9 },
});

describe("the Owner's answer", () => {
  test("the same payment keeps the row on record on a tie and moves every source", () => {
    const target = onRecord();
    expect(answerDuplicate(pending, { sameAs: target }, context)).toEqual([
      gone("p"),
      {
        op: "set",
        entity: "transaction",
        id: "r",
        set: { alsoSourceIds: ["sx", "sp", "sq"], note: "from the receipt" },
      },
    ]);
    expect(answerDuplicate(pending, { sameAs: pending }, context)).toEqual([]);
  });

  test("the same payment keeps the larger one, which has the fee, and posts it", () => {
    const target = onRecord({ money: rupiah(99), note: "kept", categoryOverrideId: "c" });
    expect(answerDuplicate(pending, { sameAs: target }, context)).toEqual([
      gone("r"),
      {
        op: "set",
        entity: "transaction",
        id: "p",
        set: {
          alsoSourceIds: ["sq", "sr", "sx"],
          categoryOverrideId: "c",
          status: "posted",
          pendingReason: null,
        },
      },
    ]);
  });

  test("the Owner may keep the other one", () => {
    const target = onRecord({ money: rupiah(99) });
    expect(answerDuplicate(pending, { sameAs: target, keep: target }, context)[0]).toEqual(
      gone("p"),
    );
  });

  test.each([
    ["a locked row", { occurredAt: Date.UTC(2025, 5, 1) }],
    ["a deleted row", { deletedAt: 1 }],
  ])("%s takes the sources, whatever the Owner would keep, and nothing else", (_, over) => {
    const target = onRecord({ money: rupiah(1), ...over });
    for (const keep of [undefined, pending, target])
      expect(
        answerDuplicate(pending, { sameAs: target, ...(keep ? { keep } : {}) }, context),
      ).toEqual([
        gone("p"),
        { op: "set", entity: "transaction", id: "r", set: { alsoSourceIds: ["sx", "sp", "sq"] } },
      ]);
  });

  const market = { ...statement, rateSource: "frankfurter" as const };

  test("a kept row that waits as a duplicate goes on waiting", () => {
    const waiting = onRecord({ status: "pending", pendingReason: "duplicate", money: rupiah(99) });
    const [, kept] = answerDuplicate(pending, { sameAs: waiting }, context);
    expect(kept).toMatchObject({ id: "p" });
    expect(kept).not.toHaveProperty("set.status");
  });

  test.each([
    ["the larger of two stated rupiah", statement, { ...statement, amount: minor(101) }],
    ["the larger of two market rupiah", market, { ...market, amount: minor(101) }],
    ["a row with a rate over one without", null, market],
  ])("on equal foreign money, keeps %s", (_, onRecordIdr, pendingIdr) => {
    const asked = { ...pending, money: usd(5), idr: pendingIdr };
    const target = onRecord({ money: usd(5), idr: onRecordIdr });
    expect(answerDuplicate(asked, { sameAs: target }, context)[0]).toEqual(gone("r"));
  });

  test.each(["statement", "owner"] as const)(
    "keeps a rate by %s over a larger one at the market",
    (rateSource) => {
      const stated = { ...pending, money: usd(5), idr: { ...statement, rateSource } };
      const target = onRecord({ money: usd(5), idr: { ...market, amount: minor(101) } });
      expect(answerDuplicate(stated, { sameAs: target }, context)[0]).toEqual(gone("r"));
    },
  );

  test("keeps a rupiah row over a larger foreign one at the market, from either side", () => {
    const foreign = { money: usd(5), idr: { ...market, amount: minor(101) } };
    expect(answerDuplicate(pending, { sameAs: onRecord(foreign) }, context)[0]).toEqual(gone("r"));
    const asked = { ...pending, ...foreign };
    expect(answerDuplicate(asked, { sameAs: onRecord() }, context)[0]).toEqual(gone("p"));
  });

  test("keeps the larger of two at the market", () => {
    const asked = { ...pending, money: usd(6), idr: market };
    const target = onRecord({ money: usd(5), idr: market });
    expect(answerDuplicate(asked, { sameAs: target }, context)[0]).toEqual(gone("r"));
  });

  test("the same payment hands a foreign row the rupiah the bank took", () => {
    const stated = { ...pending, money: usd(5), idr: statement };
    const target = onRecord({ money: usd(5), status: "pending", pendingReason: "fx" });
    expect(answerDuplicate(stated, { sameAs: target, keep: target }, context)[1]).toMatchObject({
      set: { status: "posted", pendingReason: null, idr: { rateSource: "statement" } },
    });
    const other = onRecord({ money: usd(6), idr: null });
    expect(answerDuplicate(stated, { sameAs: other, keep: other }, context)[1]).not.toHaveProperty(
      "set.idr",
    );
  });

  test("another payment posts it, or leaves it waiting for a rate", () => {
    expect(answerDuplicate(pending, "another", context)).toMatchObject([
      { set: { status: "posted", pendingReason: null } },
    ]);
    expect(answerDuplicate({ ...pending, money: usd(5) }, "another", context)).toMatchObject([
      { set: { status: "pending", pendingReason: "fx" } },
    ]);
  });
});

describe("attach", () => {
  const charged = { amount: minor(100), date: "2026-06-10" as LocalDate };
  const add = { sourceIds: ["n"], note: "new", charged };

  test("keeps a note that is there", () => {
    expect(attach(row({ note: "old" }), add)).toMatchObject({ set: { alsoSourceIds: ["n"] } });
    expect(attach(row({ note: "old" }), add)).not.toHaveProperty("set.note");
  });

  test.each(["statement", "owner"] as const)("leaves a rate by %s alone", (rateSource) => {
    const foreign = row({ money: usd(5), idr: { ...statement, rateSource } });
    expect(attach(foreign, add)).not.toHaveProperty("set.idr");
  });

  test("replaces a market rate, and a rupiah row takes none", () => {
    const foreign = row({ money: usd(5), idr: { ...statement, rateSource: "frankfurter" } });
    expect(attach(foreign, add)).toHaveProperty("set.idr.rateSource", "statement");
    expect(attach(row(), add)).not.toHaveProperty("set.idr");
  });
});
