import { defaultPolicy } from "../domain/spendingPolicy";
import { standing } from "../app/standing";
import { describe, expect, test } from "vitest";
import { alertPayload, evaluateAlert } from "../domain/alertRules";
import { signLevel } from "../domain/spendingRules";

const payment = (date: string, amountMinor: number) => ({
  occurredAt: Date.parse(`${date}T12:00:00+07:00`),
  amountMinor,
  currency: "IDR",
  direction: "debit" as const,
  counterparty: "Fictional shop",
});
const history = ["2026-07-10", "2026-08-10", "2026-09-10"].map((date) => payment(date, 40_000_000));
const now = Date.parse("2026-10-13T12:00:00+07:00");

describe("Far above Alert evaluation", () => {
  test.each([
    [65_000_000, "far"],
    [64_999_999, "above"],
    [45_000_000, "above"],
    [44_999_999, null],
    [35_000_000, null],
  ] as const)("the shared Sign for %i is %s", (amount, level) => {
    expect(signLevel(amount, 40_000_000)).toBe(level);
    expect(evaluateAlert([...history, payment("2026-10-13", amount)], new Map(), now)).toEqual(
      level === "far" ? { today: "2026-10-13", spentMinor: amount, usualMinor: 40_000_000 } : null,
    );
  });

  test("the monthly assessment and notification use the same personal thresholds", () => {
    const rules = { ...defaultPolicy, usualPercent: 8, abovePercent: 20, alertPercent: 75 };
    expect(standing(43_000_000, 40_000_000, false, rules).text).toBe("At usual");
    expect(signLevel(45_000_000, 40_000_000, rules)).toBeNull();
    expect(signLevel(65_000_000, 40_000_000, rules)).toBe("above");
    expect(
      evaluateAlert([...history, payment("2026-10-13", 65_000_000)], new Map(), now, rules),
    ).toBeNull();
    expect(
      evaluateAlert([...history, payment("2026-10-13", 70_000_000)], new Map(), now, rules),
    ).toMatchObject({ spentMinor: 70_000_000 });
  });

  test("no usual or a nonpositive usual has no Sign", () => {
    for (const usual of [null, 0, -10]) expect(signLevel(70_000_000, usual)).toBeNull();
    const current = payment("2026-10-13", 70_000_000);
    expect(evaluateAlert([current], new Map(), now)).toBeNull();
    expect(evaluateAlert([...history.slice(1), current], new Map(), now)).toBeNull();
    expect(
      evaluateAlert(
        [...history.map((row) => ({ ...row, amountMinor: 0 })), current],
        new Map(),
        now,
      ),
    ).toBeNull();
  });

  test("uses today's Jakarta day and includes large payments but excludes future days, My accounts, and other currencies", () => {
    const current = payment("2026-10-13", 65_000_000);
    expect(
      evaluateAlert([...history, current], new Map(), Date.parse("2026-10-12T17:00:00Z")),
    ).not.toBeNull();
    expect(
      evaluateAlert([...history, current], new Map(), Date.parse("2026-10-12T16:59:59Z")),
    ).toBeNull();
    expect(
      evaluateAlert([...history, { ...current, amountMinor: 80_000_000 }], new Map(), now),
    ).toMatchObject({ spentMinor: 80_000_000 });
    expect(
      evaluateAlert([...history, current], new Map([["FICTIONAL SHOP", "own"]]), now),
    ).toBeNull();
    expect(evaluateAlert([...history, { ...current, currency: "USD" }], new Map(), now)).toBeNull();
  });

  test("the last day compares full prior months", () => {
    const lateHistory = ["2026-07-31", "2026-08-31", "2026-09-30"].map((date) =>
      payment(date, 40_000_000),
    );
    expect(
      evaluateAlert(
        [...lateHistory, payment("2026-10-31", 65_000_000)],
        new Map(),
        Date.parse("2026-10-31T12:00:00+07:00"),
      ),
    ).toEqual({
      today: "2026-10-31",
      spentMinor: 65_000_000,
      usualMinor: 40_000_000,
    });
  });
});

test("payload names total spending, the shown date, and the gap using fud money formatting", () => {
  expect(
    alertPayload({ today: "2026-10-13", spentMinor: 420_000_000, usualMinor: 260_000_000 }),
  ).toEqual({
    title: "Pengeluaran jauh di atas kebiasaan",
    body: "Total Rp 4,2 jt sampai 13 Okt, Rp 1,6 jt di atas kebiasaan.",
    url: "/",
  });
  expect(
    alertPayload({ today: "2026-11-01", spentMinor: 65_000_000, usualMinor: 40_000_000 }).body,
  ).toBe("Total Rp 650 rb sampai 1 Nov, Rp 250 rb di atas kebiasaan.");
});

test("only unresolved IDR transfers large enough for this Owner defer a warning, without changing its reported total", () => {
  const transfer = {
    ...payment("2026-10-12", 25_000_000),
    counterparty: "Jamie Sample",
    bankTransfer: true as const,
  };
  const base = [...history, payment("2026-10-13", 40_000_000)];
  expect(evaluateAlert([...base, transfer], new Map(), now)).toBeNull();
  expect(
    evaluateAlert([...base, transfer], new Map([["JAMIE SAMPLE", "people"]]), now),
  ).toMatchObject({ spentMinor: 65_000_000 });
  expect(evaluateAlert([...base, transfer], new Map([["JAMIE SAMPLE", "own"]]), now)).toBeNull();
  expect(
    evaluateAlert(
      [...base, transfer, { ...transfer, counterparty: "Other Person" }],
      new Map(),
      now,
    ),
  ).toBeNull();
  expect(
    evaluateAlert([...base, { ...transfer, counterparty: "KOPI SAMPLE" }], new Map(), now),
  ).toMatchObject({ spentMinor: 65_000_000 });
  expect(
    evaluateAlert([...base, transfer, payment("2026-10-13", 25_000_000)], new Map(), now),
  ).toMatchObject({ spentMinor: 90_000_000 });
  expect(
    evaluateAlert([...base, transfer, payment("2026-10-13", 5_000_000)], new Map(), now, {
      ...defaultPolicy,
      alertIdr: 300_000,
    }),
  ).toMatchObject({ spentMinor: 70_000_000 });
});
