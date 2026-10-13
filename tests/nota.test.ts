// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Nota } from "../app/nota/nota";
import type { InboundEmail, Live, PayeeData } from "../app/nota/context";
import { netAmount } from "../app/money";
import { groups } from "../convex/groups";
import { summarizePayee } from "../convex/spendingRules";
import { payeeData } from "./fixtures/payee";
import { liveData, monthData } from "./fixtures/nota";

vi.mock("next/navigation", () => ({
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media === "(prefers-reduced-motion)",
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "scrollTo").mockImplementation(() => {});
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  localStorage.clear();
  document.cookie = "nota.view=; path=/; max-age=0";
  window.history.replaceState(null, "", "/?month=2026-10");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  document.cookie = "nota.view=; path=/; max-age=0";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const text = (element: Element) => element.textContent?.replace(/\s+/g, " ").trim();
const mount = async (live: Live, url = "/?month=2026-10") => {
  window.history.replaceState(null, "", url);
  await act(async () => root.render(createElement(Nota, { live })));
};
function button(name: string | RegExp, scope: ParentNode = document) {
  const matches = [
    ...scope.querySelectorAll<HTMLButtonElement>('button:not([role="radio"])'),
  ].filter((element) => {
    const label = element.getAttribute("aria-label") ?? text(element) ?? "";
    return typeof name === "string" ? label === name : name.test(label);
  });
  expect(matches, `button named ${name}`).toHaveLength(1);
  return matches[0];
}
function radio(name: string) {
  const matches = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].filter(
    (element) => text(element) === name,
  );
  expect(matches, `radio named ${name}`).toHaveLength(1);
  return matches[0];
}
const dialog = () => {
  const element = document.querySelector('[role="dialog"]');
  expect(element).not.toBeNull();
  return element!;
};
const paragraphs = () => [...container.querySelectorAll("p")].map(text);
const click = async (element: HTMLElement) => act(async () => element.click());

test.each([
  [60_000_000, 40_000_000, "Everyday runs Rp 200.000 above usual by 9 Oct."],
  [20_000_000, 40_000_000, "Everyday runs Rp 200.000 under usual by 9 Oct."],
  [40_000_000, null, "No usual yet. fud needs three earlier months to compare."],
])(
  "Month answers with spending %i against usual %s",
  async (everydayMinor, normalMinor, answer) => {
    await mount(liveData({ data: monthData({ everydayMinor, normalMinor }) }));
    expect(paragraphs()).toContain(answer);
  },
);

test("Groups Usual/Blocks switch persists to storage and the cookie, survives remount, and switches back", async () => {
  const live = liveData();
  await mount(live);
  expect(
    container.querySelector('[role="radiogroup"][aria-label="Show Groups as"]'),
  ).not.toBeNull();
  expect(radio("Usual").getAttribute("aria-checked")).toBe("true");
  await click(radio("Blocks"));
  expect(radio("Blocks").getAttribute("aria-checked")).toBe("true");
  expect(radio("Usual").getAttribute("aria-checked")).toBe("false");
  expect(localStorage.getItem("nota.view")).toBe("blocks");
  expect(document.cookie).toContain("nota.view=blocks");
  await act(async () => root.unmount());
  root = createRoot(container);
  await mount(live);
  expect(radio("Blocks").getAttribute("aria-checked")).toBe("true");
  await click(radio("Usual"));
  expect(radio("Usual").getAttribute("aria-checked")).toBe("true");
  expect(localStorage.getItem("nota.view")).toBe("tally");
  expect(document.cookie).toContain("nota.view=tally");
});

test("the server paints the cookie's Groups view, and an unknown stored view falls back to Usual", async () => {
  window.history.replaceState(null, "", "/?month=2026-10");
  const html = renderToString(createElement(Nota, { live: liveData(), initialView: "blocks" }));
  expect(html).toMatch(/aria-checked="true"[^>]*>(?:(?!<\/button>).)*Blocks/);
  localStorage.setItem("nota.view", "bogus");
  await mount(liveData());
  expect(radio("Usual").getAttribute("aria-checked")).toBe("true");
  expect(radio("Blocks").getAttribute("aria-checked")).toBe("false");
});

test("arrow keys move the Groups switch and its focus", async () => {
  await mount(liveData());
  expect(radio("Usual").tabIndex).toBe(0);
  expect(radio("Blocks").tabIndex).toBe(-1);
  radio("Usual").focus();
  await act(async () =>
    radio("Usual").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    ),
  );
  expect(radio("Blocks").getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(radio("Blocks"));
  expect(radio("Blocks").tabIndex).toBe(0);
  await act(async () =>
    radio("Blocks").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    ),
  );
  expect(radio("Usual").getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(radio("Usual"));
});

test("a refund-only Group keeps its row and its sign in both Groups views", async () => {
  const data = monthData({
    spentMinor: 5_000_000,
    groups: [
      { group: "food", amountMinor: 10_000_000, count: 2 },
      { group: "travel", amountMinor: -5_000_000, count: 1 },
    ],
    against: [
      { group: "food", amountMinor: 10_000_000, usualMinor: null },
      { group: "travel", amountMinor: -5_000_000, usualMinor: null },
    ],
  });
  await mount(liveData({ data }));
  expect(text(button(/^Travel/))).toContain("−Rp 50.000");
  await click(radio("Blocks"));
  expect(paragraphs().join(" ")).not.toContain("Share of Rp 50.000 Spent");
  expect(text(container)).toContain("Share of Rp 100.000 before Rp 50.000 back");
  expect(text(button(/^Travel/))).toContain("+Rp 50 rb");
});

test("a Big Payment refund reads as money back", async () => {
  const [first, second] = monthData().transactions;
  const data = monthData({
    bigMinor: -200_000_000,
    transactions: [{ ...first, big: true, direction: "credit", amountMinor: 200_000_000 }, second],
  });
  await mount(liveData({ data }));
  const slip = [...container.querySelectorAll("section")].find(
    (section) => section.querySelector("h2")?.textContent === "Big Payments",
  )!;
  expect(text(slip)).toContain("+Rp 2.000.000");
  expect(text(slip)).toContain("refund");
  const heads = [...container.querySelectorAll("span")].filter(
    (span) => span.textContent === "Big Payments",
  );
  for (const head of heads) {
    const amount = head.parentElement!.lastElementChild!;
    expect(text(amount)).toBe("−Rp 2.000.000");
    expect(amount.className).not.toMatch(/red/);
  }
  expect(heads.length).toBeGreaterThan(0);
});

test("opening a Payee from a Month row shows its name; Change opens the Group sheet and saves the counterparty", async () => {
  const data = payeeData();
  const live = liveData({ usePayee: vi.fn(() => data) });
  await mount(live);
  await click(button(/Lantern Gate → Maple Court/));
  expect(window.location.pathname).toBe("/payee");
  expect(new URLSearchParams(window.location.search).get("name")).toBe("GRAB");
  // Next updates these hooks after pushState; rerender supplies that router notification.
  await act(async () => root.render(createElement(Nota, { live })));
  expect([...container.querySelectorAll("h1")].map(text)).toContain("Grab");
  expect(live.usePayee).toHaveBeenCalledWith("GRAB", "2026-10-09");
  await click(button("Change"));
  const sheet = dialog();
  expect(text(sheet)).toContain("Grab");
  expect(text(sheet)).toContain("all time");
  const titleId = sheet.getAttribute("aria-labelledby");
  expect(titleId).toBeTruthy();
  expect(document.getElementById(titleId!)?.textContent).toBe("Grab");
  for (const { label } of groups) {
    expect(button(label === "My accounts" ? /^My accounts/ : label, sheet)).toBeDefined();
  }
  await click(button("Food & drink", sheet));
  expect(live.setPayeeGroup).toHaveBeenCalledExactlyOnceWith(
    data.transactions[0].counterparty,
    "food",
  );
  expect(document.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
});

test("a suggested Group saves the Payee counterparty and closes the sheet", async () => {
  const data = payeeData();
  const live = liveData({ usePayee: () => data });
  await mount(live, "/payee?name=GRAB&month=2026-08");
  await click(button("Change"));
  await click(button("Transport · Suggested", dialog()));
  expect(live.setPayeeGroup).toHaveBeenCalledExactlyOnceWith(
    data.transactions[0].counterparty,
    "transport",
  );
  expect(document.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
});

test("Payee renders its stats, Jakarta dates, monthly links, trip label, and foreign currency notice", async () => {
  await mount(liveData(), "/payee?name=GRAB&month=2026-08");
  expect([...container.querySelectorAll("h1")].map(text)).toContain("Grab");
  const facts = [...container.querySelectorAll("dl > div")].map(text);
  expect(facts).toContain("Payments4");
  expect(facts).toContain("Average paymentRp 152");
  expect(facts).toContain("First payment1 Jan 2024");
  expect(facts).toContain("Latest payment2 Oct 2026");
  expect(container.querySelector('ul[aria-label="Spent each month"]')).not.toBeNull();
  expect(
    container.querySelector(`a[aria-label="October 2026: ${netAmount(9100)}"]`),
  ).not.toBeNull();
  const transactions = container.querySelector('section[aria-label="Payee Transactions"]')!;
  expect(text(transactions)).toContain("Lantern Gate → Maple Court");
  expect(text(transactions)).toContain("+Rp 10");
  expect(text(transactions)).toContain("US$5,00");
  expect(text(container)).toContain("IDR only");
  for (const month of ["2026-10", "2026-09", "2024-01"]) {
    expect(transactions.querySelector(`h2 a[href="/?month=${month}"]`)).not.toBeNull();
  }
});

test("My accounts calls spending Moved and does not count it", async () => {
  await mount(liveData({ usePayee: () => payeeData("own") }), "/payee?name=GRAB");
  expect(text(container)).toContain("Moved · not counted");
  expect(container.querySelector('ul[aria-label="Moved each month"]')).not.toBeNull();
  expect(container.querySelector('ul[aria-label="Spent each month"]')).toBeNull();
});

test.each([
  { value: undefined, message: "Loading this Payee…" },
  { value: null, message: "This record is unavailable." },
])("Payee handles $message", async ({ value, message }) => {
  await mount(liveData({ usePayee: () => value }), "/payee?name=GRAB");
  expect(paragraphs()).toContain(message);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("an empty Payee omits earlier payments and the foreign notice", async () => {
  const value = {
    ...payeeData(),
    transactions: [],
    months: [],
    count: 0,
    spentMinor: 0,
    averageDebitMinor: null,
    firstDate: null,
    latestDate: null,
  };
  await mount(liveData({ usePayee: () => value }), "/payee?name=GRAB");
  expect(paragraphs()).toContain("No Transactions for this Payee.");
  expect(text(container)).not.toContain("Show earlier payments");
  expect(text(container)).not.toContain("IDR only");
  expect([...container.querySelectorAll("dl > div")].map(text)).toContain("Average payment—");
});

const historyMonths = [
  "2026-10",
  "2026-08",
  "2026-06",
  "2026-03",
  "2026-02",
  "2025-12",
  "2025-10",
  "2025-09",
  "2025-06",
  "2025-03",
  "2024-12",
];
function historyData(): PayeeData {
  const data = payeeData();
  const transactions = historyMonths.map((month, index) => ({
    ...data.transactions[0],
    _id: `fictional-${index}` as PayeeData["transactions"][number]["_id"],
    currency: "IDR",
    occurredAt: Date.parse(`${month}-01T12:00:00+07:00`),
  }));
  return { ...data, ...summarizePayee(transactions, data.group, data.today) };
}
const headings = () => [
  ...container.querySelectorAll<HTMLHeadingElement>('section[aria-label="Payee Transactions"] h2'),
];
const shownMonths = () =>
  headings().map((heading) => heading.querySelector("a")?.getAttribute("href"));

test("Payee reveals six occupied months per press and focuses the first new month", async () => {
  await mount(liveData({ usePayee: () => historyData() }), "/payee?name=GRAB");
  const hrefs = historyMonths.map((month) => `/?month=${month}`);
  expect(shownMonths()).toEqual(hrefs.slice(0, 3));
  await click(button("Show earlier payments"));
  expect(shownMonths()).toEqual(hrefs.slice(0, 9));
  expect(document.activeElement).toBe(headings()[3]);
  await click(button("Show earlier payments"));
  expect(shownMonths()).toEqual(hrefs);
  expect(document.activeElement).toBe(headings()[9]);
  expect(text(container)).not.toContain("Show earlier payments");
});

test("Payee reveal resets when the URL selects another Payee", async () => {
  const data = historyData();
  const other = { ...data, name: "FICTIONAL CAFE", counterparty: "Fictional cafe" };
  const live = liveData({ usePayee: (name) => (name === "GRAB" ? data : other) });
  await mount(live, "/payee?name=GRAB");
  await click(button("Show earlier payments"));
  expect(headings()).toHaveLength(9);
  await mount(live, "/payee?name=FICTIONAL%20CAFE");
  expect(shownMonths()).toEqual(historyMonths.slice(0, 3).map((month) => `/?month=${month}`));
  expect([...container.querySelectorAll("h1")].map(text)).toContain("Fictional cafe");
});

test("Emails lists each Parse Status and leads with the last email and failed count", async () => {
  const now = Date.parse("2026-10-09T12:00:00+07:00");
  const fields: Pick<InboundEmail, "subject" | "parse">[] = [
    {
      subject: "Fictional payment",
      parse: { status: "parsed", transactionId: payeeData().transactions[0]._id },
    },
    { subject: "Fictional unknown email", parse: { status: "unrecognized" } },
    {
      subject: "Fictional unreadable email",
      parse: { status: "failed", reason: "Fictional missing amount" },
    },
  ];
  const emails: InboundEmail[] = fields.map((email, index) => ({
    ...email,
    _id: `fictional-email-${index}` as InboundEmail["_id"],
    _creationTime: 0,
    gmailMessageId: `fictional-message-${index}`,
    from: "Fictional Bank <bank@example.com>",
    receivedAt: now - 5 * 60_000,
  }));
  await mount(liveData({ now, emails, latestEmailAt: now - 5 * 60_000 }), "/emails");
  expect(paragraphs()).toContain("Last email 5 min ago. 1 could not be read.");
  const rows = [...container.querySelectorAll("li")].map(text);
  expect(rows).toContain("Fictional payment5 min agoRead · Fictional Bank");
  expect(rows).toContain("Fictional unknown email5 min agoUnknown format · Fictional Bank");
  expect(rows).toContain(
    "Fictional unreadable email5 min agoCouldn't read · Fictional BankFictional missing amount",
  );
});

test.each([
  {
    amountMinor: 60_000_000,
    usualMinor: 40_000_000,
    answer: "Food & drink runs Rp 200.000 above usual.",
    lead: "Rp 600.000 by 9 Oct, against a usual Rp 400.000.",
  },
  {
    amountMinor: 60_000_000,
    usualMinor: 0,
    answer: "Food & drink has Rp 600.000 by 9 Oct.",
    lead: "It usually has nothing by now.",
  },
  {
    amountMinor: 20_000_000,
    usualMinor: 40_000_000,
    answer: "Every Group runs at or under usual by 9 Oct.",
    lead: null,
  },
  {
    amountMinor: 60_000_000,
    usualMinor: null,
    answer: "Every Group with a usual runs at or under it by 9 Oct.",
    lead: null,
  },
])("Trends leads with $answer", async ({ amountMinor, usualMinor, answer, lead }) => {
  const trends: NonNullable<Live["trends"]> = {
    today: "2026-10-09",
    months: [
      {
        month: "2026-10",
        spentMinor: amountMinor,
        everydayMinor: amountMinor,
        bigMinor: 0,
        partial: true,
      },
    ],
    groups: [
      { group: "food", amountMinor, usualMinor, months: [amountMinor] },
      { group: "transport", amountMinor: 10_000_000, usualMinor: 10_000_000, months: [10_000_000] },
    ],
  };
  await mount(liveData({ trends }), "/trends");
  expect(paragraphs()).toContain(answer);
  if (lead) expect(paragraphs()).toContain(lead);
});
