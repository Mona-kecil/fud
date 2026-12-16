// @vitest-environment happy-dom

import { defaultPolicy } from "../domain/spendingPolicy";
import { act, createElement, createRoot, type Root } from "./fixtures/svelte-harness.svelte";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import AiControl from "../src/lib/nota/AiControl.svelte";
import Nota from "../src/lib/nota/Nota.svelte";
import { type Live, type PayeeData } from "../src/lib/nota/context";
import { netAmount } from "../app/money";

import { defaultPreferences } from "../domain/preferences";
import { summarizeMonth, summarizePayee } from "../domain/spendingRules";
import { payeeData } from "./fixtures/payee";
import { liveData, monthData } from "./fixtures/nota";

vi.mock("$app/state", async () => ({
  page: (await import("./fixtures/svelte-harness.svelte")).page,
}));
vi.mock("$app/navigation", async () => ({
  goto: (await import("./fixtures/svelte-harness.svelte")).goto,
}));

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("prefers-reduced-motion"),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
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
  sessionStorage.clear();
  window.history.replaceState(null, "", "/?month=2026-10");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const text = (element: Element) => element.textContent?.replace(/\s+/g, " ").trim();
const mount = async (live: Live, url = "/?month=2026-10") => {
  window.history.replaceState(null, "", url);
  await act(async () => root.render(createElement(Nota, { live })));
  if (url === "/?section=ask")
    await vi.waitFor(() => expect(container.querySelector(".prompts")).not.toBeNull(), {
      timeout: 15000,
    });
};
function button(name: string | RegExp, scope: ParentNode = document) {
  const matches = [
    ...scope.querySelectorAll<HTMLElement>('button:not([role="radio"]), a[data-transaction]'),
  ].filter((element) => {
    const label = element.getAttribute("aria-label") ?? text(element) ?? "";
    return typeof name === "string" ? label === name : name.test(label);
  });
  expect(matches, `button named ${name}`).toHaveLength(1);
  return matches[0];
}
const paragraphs = () => [...container.querySelectorAll("p")].map(text);
const click = async (element: HTMLElement) => act(async () => element.click());

async function choose(label?: string) {
  const current = container.querySelector<HTMLElement>('[aria-controls="category-choices"]')!;
  if (current.getAttribute("aria-expanded") !== "true") await click(current);
  if (label === undefined) return;
  const chips = [...container.querySelectorAll<HTMLElement>("[aria-pressed]")];
  await click(chips.find((chip) => text(chip) === label)!);
}
test("a correction previews its full scope, projects the new total, rolls back and retries", async () => {
  const pending = Promise.withResolvers<unknown>();
  const save = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(undefined);
  const live = liveData({ setPayeeGroup: save });
  await mount(live, "/payee?name=GRAB&month=2026-10");
  await choose("Rekening sendiri");
  expect(text(container)).toContain("Semua transaksi lama dan baru");
  expect(save).not.toHaveBeenCalled();
  await click(button("Simpan"));
  expect(save).toHaveBeenCalledExactlyOnceWith(payeeData().counterparty, "own");
  expect(text(container)).toContain("Rekening sendiri · tidak dihitung");
  expect(text(container.querySelector("[data-month-total]")!)).toBe("Rp 0");
  await mount(live, "/?month=2026-10&section=reports");
  expect(text(container)).toContain("Memperbarui pembanding");
  await act(() => pending.reject(new Error("private")));
  expect(text(container)).toContain("Gagal menyimpan");
  expect(text(container)).not.toContain("private");
  expect(text(container.querySelector("[data-month-total]")!)).toBe("Rp 600.000");
  await click(button("Coba lagi"));
  expect(save).toHaveBeenCalledTimes(2);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});
test("choosing the saved category again clears the preview", async () => {
  await mount(liveData({ usePayee: () => payeeData("transport") }), "/payee?name=GRAB");
  await choose("Hiburan");
  expect(container.querySelector('[role="status"]')).not.toBeNull();
  await choose("Transportasi");
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(text(container)).not.toContain("Simpan");
});
test("an unsure first choice shows one tap that saves it, hides while saving, then offers undo", async () => {
  const pending = Promise.withResolvers<string>();
  const save = vi.fn().mockReturnValue(pending.promise);
  await mount(
    liveData({ setPayeeGroup: save, undoCorrection: vi.fn() }),
    "/payee?name=GRAB&month=2026-10",
  );
  expect(save).not.toHaveBeenCalled();
  await click(button("Jadikan Transportasi"));
  expect(save).toHaveBeenCalledExactlyOnceWith(payeeData().counterparty, "transport");
  expect(text(container)).not.toContain("Jadikan");
  await act(async () => pending.resolve("saved-id"));
  expect(button("Batalkan koreksi")).toBeDefined();
});
test("the first choice is hidden while the categories are open, once grouped, or without one", async () => {
  const offer = () =>
    [...container.querySelectorAll("button")].filter((b) => text(b)?.startsWith("Jadikan"));
  await mount(liveData(), "/payee?name=GRAB&month=2026-10");
  expect(offer()).toHaveLength(1);
  await choose();
  expect(offer()).toHaveLength(0);

  await mount(liveData({ usePayee: () => payeeData("food") }), "/payee?name=GRAB&month=2026-10");
  expect(offer()).toHaveLength(0);
  await mount(
    liveData({ usePayee: () => ({ ...payeeData(), automaticGroup: "transport" }) }),
    "/payee?name=GRAB&month=2026-10",
  );
  expect(offer()).toHaveLength(0);
  await mount(
    liveData({ usePayee: () => payeeData(null, null) }),
    "/payee?name=GRAB&month=2026-10",
  );
  expect(offer()).toHaveLength(0);
});
test("a category chip previews its scope and the pressed chip is the current category", async () => {
  const live = liveData();
  await mount(live, "/payee?name=GRAB&month=2026-10");
  await choose();
  const pressed = () =>
    [...container.querySelectorAll("[aria-pressed='true']")].map((chip) => text(chip));
  expect(pressed()).toEqual([]);
  expect(text(container)).not.toContain("Simpan");
  await choose("Transportasi");
  expect(pressed()).toEqual(["Transportasi"]);
  expect(text(container)).toContain("sebagai Transportasi");
  expect(live.setPayeeGroup).not.toHaveBeenCalled();
  await choose("Hiburan");
  expect(pressed()).toEqual(["Hiburan"]);
  await click(button("Simpan"));
  expect(live.setPayeeGroup).toHaveBeenCalledExactlyOnceWith(
    payeeData().counterparty,
    "entertainment",
  );
});

test("required Owner onboarding survives a URL without setup and keeps category setup optional", async () => {
  const live = liveData({
    preferences: { ...defaultPreferences, onboarded: false },
    setPreferences: vi.fn(async (input) => {
      const saved = { ...input, onboarded: true };
      live.preferences = saved;
      return saved;
    }),
  });
  await mount(live, "/?month=2026-10&setup=1");
  await mount(live);
  expect(container.querySelector("h1")?.textContent).toBe("Mulai dengan Fud");
  expect(container.textContent).not.toContain("Kategori pilihanmu");
  await click(button("Lewati, buka Fud"));
  expect(live.setPreferences).toHaveBeenCalledExactlyOnceWith({
    groups: defaultPreferences.groups,
  });
  expect(container.querySelector('[aria-label="Pengeluaran per hari"]')).not.toBeNull();
});

test.each([
  [60_000_000, 40_000_000, "Pengeluaran Rp 200.000 di atas kebiasaan sampai 9 Okt."],
  [20_000_000, 40_000_000, "Pengeluaran Rp 200.000 di bawah kebiasaan sampai 9 Okt."],
  [40_000_000, null, "Pembanding tersedia setelah ada tiga bulan sebelumnya."],
])(
  "Month answers with spending %i against usual %s",
  async (spentMinor, usualSpentMinor, answer) => {
    await mount(
      liveData({ data: monthData({ spentMinor, usualSpentMinor }) }),
      "/?month=2026-10&section=reports",
    );
    expect(paragraphs()).toContain(answer);
  },
);

test("a refund reads as money back", async () => {
  const [first, second] = monthData().transactions;
  const data = monthData({
    transactions: [{ ...first, direction: "credit", amountMinor: 200_000_000 }, second],
  });
  await mount(liveData({ data }), "/?month=2026-10&section=daily");
  const refund = container.querySelector("[data-transaction]")!;
  expect(text(refund)).toContain("+ Rp 2.000.000");
  expect(text(refund)).toContain("pengembalian dana");
  expect(text(container)).not.toContain("Pembayaran besar");
});

test("Payee renders its stats, Jakarta dates, monthly links, trip label, and foreign currency notice", async () => {
  await mount(liveData(), "/payee?name=GRAB&month=2026-08");
  expect([...container.querySelectorAll("h1")].map(text)).toContain("Grab");
  const facts = [...container.querySelectorAll("dl > div")].map(text);
  expect(facts).toContain("Pembayaran 4");
  expect(facts).toContain("Rata-rata pembayaran Rp 152");
  expect(facts).toContain("Pembayaran pertama 1 Jan 2024");
  expect(facts).toContain("Pembayaran terakhir 2 Okt 2026");
  expect(container.querySelector('ul[aria-label="Pengeluaran tiap bulan"]')).not.toBeNull();
  expect(
    container.querySelector(`a[aria-label="Oktober 2026: ${netAmount(9100)}"]`),
  ).not.toBeNull();
  const transactions = container.querySelector('section[aria-label="Transaksi penerima"]')!;
  expect(text(transactions)).toContain("Lantern Gate → Maple Court");
  expect(text(transactions)).toContain("+ Rp 10");
  expect(text(transactions)).toContain("US$5,00");
  expect(text(container)).toContain("Hanya IDR");
  for (const month of ["2026-10", "2026-09", "2024-01"]) {
    expect(transactions.querySelector(`h2 a[href="/?month=${month}"]`)).not.toBeNull();
  }
});

test("My accounts calls spending Moved and does not count it", async () => {
  await mount(liveData({ usePayee: () => payeeData("own") }), "/payee?name=GRAB");
  expect(text(container)).toContain("Rekening sendiri · tidak dihitung");
  expect(text(container)).toContain("Dipindahkan di Oktober");
  expect(container.querySelector('ul[aria-label="Perpindahan tiap bulan"]')).not.toBeNull();
  expect(container.querySelector('ul[aria-label="Pengeluaran tiap bulan"]')).toBeNull();
});

test.each([
  { value: undefined, message: "Memuat penerima…" },
  { value: null, message: "Catatan belum dapat dimuat. Coba muat ulang." },
])("Payee handles $message", async ({ value, message }) => {
  await mount(liveData({ usePayee: () => value }), "/payee?name=GRAB");
  expect(paragraphs()).toContain(message);
  expect(document.querySelector("dialog[open]")).toBeNull();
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
  expect(paragraphs()).toContain("Belum ada transaksi untuk penerima ini.");
  expect(text(container)).not.toContain("Tampilkan pembayaran sebelumnya");
  expect(text(container)).not.toContain("Hanya IDR");
  expect([...container.querySelectorAll("dl > div")].map(text)).toContain("Rata-rata pembayaran —");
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
  ...container.querySelectorAll<HTMLHeadingElement>('section[aria-label="Transaksi penerima"] h2'),
];
const shownMonths = () =>
  headings().map((heading) => heading.querySelector("a")?.getAttribute("href"));

test("Payee reveals six occupied months per press and focuses the first new month", async () => {
  await mount(liveData({ usePayee: () => historyData() }), "/payee?name=GRAB");
  const hrefs = historyMonths.map((month) => `/?month=${month}`);
  expect(shownMonths()).toEqual(hrefs.slice(0, 3));
  await click(button("Tampilkan pembayaran sebelumnya"));
  expect(shownMonths()).toEqual(hrefs.slice(0, 9));
  expect(document.activeElement).toBe(headings()[3]);
  await click(button("Tampilkan pembayaran sebelumnya"));
  expect(shownMonths()).toEqual(hrefs);
  expect(document.activeElement).toBe(headings()[9]);
  expect(text(container)).not.toContain("Tampilkan pembayaran sebelumnya");
});

test("Payee reveal resets when the URL selects another Payee", async () => {
  const data = historyData();
  const other = { ...data, name: "FICTIONAL CAFE", counterparty: "Fictional cafe" };
  const live = liveData({ usePayee: (name) => (name === "GRAB" ? data : other) });
  await mount(live, "/payee?name=GRAB");
  await click(button("Tampilkan pembayaran sebelumnya"));
  expect(headings()).toHaveLength(9);
  await mount(live, "/payee?name=FICTIONAL%20CAFE");
  expect(shownMonths()).toEqual(historyMonths.slice(0, 3).map((month) => `/?month=${month}`));
  expect([...container.querySelectorAll("h1")].map(text)).toContain("Fictional cafe");
});

test.each([
  "/",
  "/settings",
  "/emails",
  "/?section=categories",
  "/?month=2026-10",
  "/trends",
  "/payee?name=GRAB",
])("no setup queues or category selectors at %s", async (path) => {
  await mount(liveData(), path);
  expect(text(container)).not.toMatch(
    /Tinjau kategori|Kategori pilihanmu|Sumber struk|Belum dikelompokkan|Kategori otomatis|Email masuk/,
  );
  expect(
    container.querySelector(
      '[aria-label="Kategori transaksi"],input[type="checkbox"],[data-categories]',
    ),
  ).toBeNull();
});
test("the monthly overview links to each merchant by net spend, keeping refunds and excluding own transfers", async () => {
  const tx = monthData().transactions[0];
  const transactions = ["KOPI", "KOPI", "SAVINGS", "USD"].map((counterparty, i) => ({
    ...tx,
    trip: undefined,
    _id: String(i),
    counterparty,
    currency: i === 3 ? "USD" : "IDR",
    direction: i === 0 ? ("debit" as const) : ("credit" as const),
    amountMinor: i === 0 ? 100000 : 120000,
    group: i === 2 ? ("own" as const) : null,
  }));
  const groups = [
    { group: "own" as const, amountMinor: -120000, count: 1 },
    { group: null, amountMinor: -20000, count: 2 },
  ];
  await mount(liveData({ data: monthData({ transactions, groups }) }), "/?section=reports");
  expect(container.querySelectorAll('a[href*="payee?"]')).toHaveLength(0);
  const categories = [...container.querySelectorAll<HTMLElement>("button[aria-controls]")];
  expect(categories.map(text)).toEqual(["Belum dikategorikan −Rp 200"]);
  await click(categories[0]);
  expect(categories[0].getAttribute("aria-expanded")).toBe("true");
  const links = container.querySelectorAll('a[href*="payee?"]');
  expect(links).toHaveLength(1);
  expect(text(links[0])).toContain("−Rp 200");
  await click(links[0] as HTMLAnchorElement);
  expect(window.location.search).toContain("name=KOPI");
});
function suggestionMonth() {
  const base = monthData().transactions[0];
  const at = (counterparty: string, amountMinor: number, day: number, id: string) => ({
    ...base,
    trip: undefined,
    _id: id,
    counterparty,
    amountMinor,
    currency: "IDR",
    direction: "debit" as const,
    group: null,
    occurredAt: Date.parse(`2026-10-${String(day).padStart(2, "0")}T12:00:00+07:00`),
  });
  return monthData({
    transactions: [
      at("Warung Biru", 200000, 8, "latest"),
      at("Jumpstart", 100000, 6, "small"),
      at("WARUNG BIRU", 300000, 2, "earlier"),
      at("Kopi Senja", 400000, 4, "middle"),
      at("Saved Shop", 900000, 3, "saved"),
    ],
    suggestions: [
      { name: "JUMPSTART", group: "food" },
      { name: "WARUNG BIRU", group: "shopping" },
      { name: "KOPI SENJA", group: "transport" },
    ],
  });
}
const offers = () =>
  [...container.querySelectorAll<HTMLElement>('button[aria-label^="Jadikan"]')].map(text);

test("the Saran grup card lists unsure Payees by month Spent and taps one into a Group", async () => {
  const pending = Promise.withResolvers<void>();
  const save = vi.fn().mockReturnValue(pending.promise);
  await mount(
    liveData({ data: suggestionMonth(), setPayeeGroup: save }),
    "/?month=2026-10&section=reports",
  );
  expect(text(container)).toContain("Saran grup 3 penerima");
  expect(offers()).toEqual(["Jadikan Belanja", "Jadikan Transportasi", "Jadikan Makan & minum"]);
  expect(text(button("Warung Biru Rp 5.000"))).toBe("Warung Biru Rp 5.000");
  expect(text(container)).not.toContain("Saved Shop Rp");

  await click(button("Jadikan Belanja untuk Warung Biru"));
  expect(save).toHaveBeenCalledExactlyOnceWith("Warung Biru", "shopping");
  expect(offers()).toEqual(["Jadikan Transportasi", "Jadikan Makan & minum"]);
  expect(text(container)).toContain("2 penerima");

  await click(button("Jadikan Makan & minum untuk Jumpstart"));
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith("Jumpstart", "food");
  expect(offers()).toEqual(["Jadikan Transportasi"]);
});

test("the Saran grup card opens the Payee from its name", async () => {
  const save = vi.fn();
  await mount(
    liveData({ data: suggestionMonth(), setPayeeGroup: save }),
    "/?month=2026-10&section=reports",
  );
  await click(button("Jumpstart Rp 1.000"));
  expect(window.location.search).toContain("name=JUMPSTART");
  expect(save).not.toHaveBeenCalled();
});

test("the Saran grup card is absent without a suggestion", async () => {
  await mount(
    liveData({ data: monthData({ suggestions: [] }) }),
    "/?month=2026-10&section=reports",
  );
  expect(text(container)).not.toContain("Saran grup");
  expect(text(container)).not.toContain("penerima");
  expect(offers()).toEqual([]);
});
test("AI access starts with reads, saves explicit permission changes, and reports a stale Undo without claiming success", async () => {
  const state = {
    mcpUrl: "https://api.example.com/mcp",
    grants: [
      {
        consentId: "consent-example",
        clientId: "client-example",
        allowRules: false,
        access: "read",
        generation: 0,
        createdAt: 0,
      },
    ],
    batches: [
      {
        id: "batch-example",
        consentId: "consent-example",
        status: "applied",
        expectedVersion: 1,
        appliedVersion: 2,
        createdAt: 0,
        expiresAt: 1,
        changes: [{ payeeKey: "FICTIONAL CAFE", from: null, to: "food" }],
      },
    ],
  };
  const onUndo = vi.fn();
  let conflict = true;
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const path = String(input);
    if (path.endsWith("/access")) {
      const body: unknown = JSON.parse(String(init?.body));
      expect(body).toEqual({
        consentId: "consent-example",
        access: "write",
        generation: 0,
        allowRules: state.grants[0].access === "write",
      });
      state.grants[0].allowRules = state.grants[0].access === "write";
      state.grants[0].access = "write";
      return Response.json({ saved: true });
    }
    if (path.endsWith("/undo"))
      return conflict
        ? Response.json({ error: "conflict" }, { status: 409 })
        : Response.json({ saved: true });
    return Response.json(state);
  });
  vi.stubGlobal("fetch", fetch);
  await act(async () => {
    root.render(createElement(AiControl, { onUndo }));
  });
  const select = container.querySelector("select");
  expect(select?.value).toBe("read");
  expect(fetch.mock.calls).toHaveLength(1);
  expect(container.textContent).toContain("transaksi lama dan baru");
  await act(async () => {
    if (!select) throw new Error("AI access selector is missing.");
    select.value = "write";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(select?.value).toBe("write");
  const rules = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(rules.checked).toBe(false);
  await act(async () => rules.click());
  expect(rules.checked).toBe(true);
  await act(async () => button("Batalkan perubahan").click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Kategori sudah berubah",
  );
  expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(3);
  expect(onUndo).not.toHaveBeenCalled();
  conflict = false;
  await click(button("Batalkan perubahan"));
  expect(onUndo).toHaveBeenCalledOnce();
});

test("Inbox uses Jakarta payment dates for pages, day headings and reveal links despite import times", async () => {
  const template = monthData().transactions[0];
  const transactions = Array.from({ length: 45 }, (_, index) => ({
    ...template,
    _id: `entry-${String(index).padStart(2, "0")}`,
    counterparty: `Fictional entry ${index}`,
    amountMinor: 100_000,
    direction: "debit" as const,
    currency: "IDR",
    trip: undefined,
    occurredAt: Date.parse("2026-10-26T02:00:00+07:00") + Math.max(0, index - 1) * 3_600_000,
    _creationTime: Date.parse("2026-10-31T17:00:00Z") - (index === 0 ? 2 : index) * 60_000,
    group: index % 2 === 0 ? ("food" as const) : null,
  })).reverse();
  const live = liveData({ data: monthData({ transactions }) });
  const render = () => act(async () => root.render(createElement(Nota, { live })));
  const ids = () =>
    [...container.querySelectorAll('[aria-label="Transaksi"] [data-transaction]')].map(
      (row) => row.id,
    );
  const total = () => text(container.querySelector("[data-month-total]")!);
  const replace = vi.spyOn(window.history, "replaceState");
  await mount(live);
  expect(ids()).toEqual(
    Array.from({ length: 20 }, (_, index) => `nota-entry-${String(44 - index).padStart(2, "0")}`),
  );
  expect(
    [...container.querySelectorAll('[aria-label="Transaksi"] h2 span:first-child')].map(text),
  ).toEqual(["27 Oktober 2026"]);
  expect(text(container.querySelector('[aria-label="Transaksi"] [data-day-total]')!)).toBe(
    "Rp 22.000",
  );
  expect(text(document.getElementById("nota-entry-44")!)).toContain("27 Okt 2026 · 21:00");
  expect(total()).toBe("Rp 600.000");
  expect(button("Sebelumnya").hasAttribute("disabled")).toBe(true);
  await click(button("Berikutnya"));
  await render();
  expect(ids()).toEqual(
    Array.from({ length: 20 }, (_, index) => `nota-entry-${String(24 - index).padStart(2, "0")}`),
  );
  expect(
    [...container.querySelectorAll('[aria-label="Transaksi"] h2 span:first-child')].map(text),
  ).toEqual(["27 Oktober 2026", "26 Oktober 2026"]);
  expect(text(document.getElementById("nota-entry-23")!)).toContain("27 Okt 2026 · 00:00");
  expect(text(document.getElementById("nota-entry-22")!)).toContain("26 Okt 2026 · 23:00");
  await click(button("Berikutnya"));
  await render();
  expect(ids()).toEqual([
    "nota-entry-04",
    "nota-entry-03",
    "nota-entry-02",
    "nota-entry-00",
    "nota-entry-01",
  ]);
  expect(
    [...container.querySelectorAll('[aria-label="Transaksi"] h2 span:first-child')].map(text),
  ).toEqual(["26 Oktober 2026"]);
  expect(button("Berikutnya").hasAttribute("disabled")).toBe(true);
  expect(total()).toBe("Rp 600.000");

  await mount(live, "/?month=2026-10&group=food");
  await render();
  expect(window.location.search).toBe("?month=2026-10&group=food");
  expect(ids()).toHaveLength(20);
  await click(button("Berikutnya"));
  await render();
  expect(ids()).toEqual(["nota-entry-04", "nota-entry-02", "nota-entry-00"]);
  expect(total()).toBe("Rp 600.000");

  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  replace.mockClear();
  await act(async () => {
    setter.call(search, "entry 44");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await render();
  expect(replace).toHaveBeenCalled();
  expect(window.location.search).toBe("?month=2026-10&group=food&q=entry+44");
  expect(ids()).toEqual(["nota-entry-44"]);
  expect(total()).toBe("Rp 600.000");

  await mount(live, "/trends?month=2026-10&group=food&q=absent");
  live.unseen = new Set(["entry-00"]);
  await render();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await click(button("Lihat"));
  await render();
  await act(async () => {
    await new Promise(requestAnimationFrame);
  });
  expect(window.location.search).toBe("?month=2026-10&page=3");
  expect(document.getElementById("nota-entry-00")?.scrollIntoView).toHaveBeenCalledWith({
    block: "center",
    behavior: "instant",
  });
  live.unseen = new Set();
  live.data = undefined;
  await render();
  expect(window.location.search).toContain("page=3");
  live.data = monthData({ transactions: transactions.slice(0, 1) });
  replace.mockClear();
  await render();
  expect(window.location.search).toBe("?month=2026-10");
  expect(replace).toHaveBeenCalled();
  await render();
  expect(ids()).toHaveLength(1);
  expect(container.querySelector('[aria-label="Halaman transaksi"]')).toBeNull();
  await mount(live, "/?month=2026-10&page=9007199254740992&group=unknown");
  expect(ids()).toHaveLength(1);
  expect(container.querySelector('[aria-label="Kategori transaksi"]')).toBeNull();
});
test("returning from a merchant or settings preserves the search and scroll position", async () => {
  const live = liveData();
  const render = () => act(async () => root.render(createElement(Nota, { live })));
  const list = () => container.querySelector('[aria-label="Transaksi"]')!.parentElement!;

  await mount(live, "/?month=2026-10&q=Grab");
  list().scrollTop = 180;
  await act(async () => list().dispatchEvent(new Event("scroll")));
  const historyBack = vi.spyOn(window.history, "back");
  await click(button(/Lantern Gate → Maple Court/));
  await render();
  expect(window.location.pathname).toBe("/payee");
  expect(window.location.search).toContain("q=Grab");
  expect(
    container.querySelector('[aria-label="Transaksi penerima"] h2 a')?.getAttribute("href"),
  ).toContain("q=Grab");
  await click(button("Kembali", container.querySelector('[role="dialog"]')!));
  expect(historyBack).toHaveBeenCalledOnce();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await render();
  expect(window.location.search).toBe("?month=2026-10&q=Grab");
  expect(list().scrollTop).toBe(180);
  const settings = container.querySelector<HTMLAnchorElement>('a[aria-label="Pengaturan"]')!;
  expect(settings.getAttribute("href")).toBe("/settings?month=2026-10&q=Grab");
  await click(settings);
  await render();
  expect(container.querySelector("h1")?.textContent).toBe("Pengaturan");
  const loaded = live.data;
  live.data = undefined;
  await click(button("Kembali"));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await render();
  expect(list().scrollTop).toBe(0);
  await act(async () => list().dispatchEvent(new Event("scroll")));
  live.data = loaded;
  await render();
  expect(list().scrollTop).toBe(180);
  await click(button(/Lantern Gate → Maple Court/));
  await render();
  const currentMonth = container.querySelector<HTMLAnchorElement>(
    '[aria-label="Transaksi penerima"] h2 a[href*="month=2026-10"]',
  )!;
  expect(currentMonth).not.toBeNull();
  await click(currentMonth);
  await render();
  expect(list().scrollTop).toBe(0);
});
test("ending a recurring payment updates its total before the response, restores failure and leaves another occurrence visible", async () => {
  const payment = {
    name: "FICTIONAL RENT",
    counterparty: "Fictional rent",
    currency: "IDR",
    amountMinor: 200_000_000,
    group: "rent" as const,
    lastPaidAt: Date.parse("2026-09-02T12:00:00+07:00"),
    nextDate: "2026-10-02",
  };
  const foreign = { ...payment, currency: "USD", amountMinor: 499 };
  const first = Promise.withResolvers<unknown>();
  const retry = Promise.withResolvers<unknown>();
  const end = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
  const record = monthData({ repeating: [payment, foreign] });
  const live = liveData({ month: "2026-09", data: record, endRepeatingPayment: end });
  const render = () => act(async () => root.render(createElement(Nota, { live })));
  await mount(live, "/?month=2026-09&section=repeating");
  await click(button("Akhiri pembayaran rutin ke Fictional rent dalam IDR"));
  expect(end).not.toHaveBeenCalled();
  expect(text(container)).toContain("Rp 2.000.000/bulan");
  await click(button("Konfirmasi: akhiri pembayaran rutin ke Fictional rent dalam IDR"));
  expect(end).toHaveBeenCalledTimes(1);
  expect(
    container.querySelector('[aria-label="Akhiri pembayaran rutin ke Fictional rent dalam IDR"]'),
  ).toBeNull();
  expect(button("Akhiri pembayaran rutin ke Fictional rent dalam USD")).toBeDefined();
  expect(text(container)).toContain("Rp 0/bulan");

  live.month = "2026-10";
  live.data = monthData({
    repeating: [{ ...payment, lastPaidAt: Date.parse("2026-10-02T12:00:00+07:00") }],
  });
  window.history.pushState(null, "", "/?month=2026-10&section=repeating");
  await render();
  expect(button("Akhiri pembayaran rutin ke Fictional rent dalam IDR")).toBeDefined();
  expect(text(container)).toContain("Rp 2.000.000/bulan");
  await act(async () => first.reject(new Error("fixture write failure")));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Gagal mengakhiri");
  expect(window.location.search).toBe("?month=2026-10&section=repeating");

  live.month = "2026-09";
  live.data = record;
  window.history.pushState(null, "", "/?month=2026-09&section=repeating");
  await render();
  expect(button("Akhiri pembayaran rutin ke Fictional rent dalam IDR")).toBeDefined();
  expect(text(container)).toContain("Rp 2.000.000/bulan");
  await click(button("Coba lagi"));
  expect(end).toHaveBeenCalledTimes(2);
  expect(text(container)).toContain("Rp 0/bulan");
  live.data = monthData({ repeating: [foreign] });
  await render();
  await act(async () => retry.resolve({ ok: true }));
  expect(
    container.querySelector('[aria-label="Akhiri pembayaran rutin ke Fictional rent dalam IDR"]'),
  ).toBeNull();
  expect(button("Akhiri pembayaran rutin ke Fictional rent dalam USD")).toBeDefined();
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

test("Rutin retains past-month payments and desktop shares the same navigation and paged inbox", async () => {
  const payment = {
    name: "FICTIONAL RENT",
    counterparty: "Fictional rent",
    currency: "IDR",
    amountMinor: 200_000_000,
    group: "rent" as const,
    lastPaidAt: Date.parse("2026-09-02T12:00:00+07:00"),
    nextDate: "2026-10-02",
  };
  const live = liveData({ month: "2026-09", data: monthData({ repeating: [payment] }) });
  await mount(live, "/?month=2026-09&section=repeating&page=2&group=food&q=rent");
  expect(text(container)).toContain("Rp 2.000.000/bulan");
  await click(button("Akhiri pembayaran rutin ke Fictional rent dalam IDR"));
  expect(live.endRepeatingPayment).not.toHaveBeenCalled();
  await click(button("Konfirmasi: akhiri pembayaran rutin ke Fictional rent dalam IDR"));
  expect(live.endRepeatingPayment).toHaveBeenCalledExactlyOnceWith({
    counterparty: payment.counterparty,
    currency: payment.currency,
    lastPaidAt: payment.lastPaidAt,
  });
  const selector = container.querySelector<HTMLSelectElement>('[aria-label="Bulan transaksi"]')!;
  await act(async () => {
    selector.value = "2026-08";
    selector.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(window.location.search).toBe("?month=2026-08&group=food&q=rent&section=repeating");
  await mount(liveData(), "/?month=2026-10&section=repeating");
  expect(text(container)).toContain("Belum ada pembayaran rutin bulan ini.");

  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: media === "(min-width: 900px)",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const rows = Array.from({ length: 25 }, (_, index) => ({
    ...monthData().transactions[0],
    _id: `desktop-${index}`,
  }));
  await act(() => root.unmount());
  root = createRoot(container);
  await mount(liveData({ data: monthData({ transactions: rows }) }));
  expect(container.querySelector('nav[aria-label="Navigasi Fud"]')).toBeNull();
  expect(container.querySelectorAll('[aria-label="Transaksi"] [data-transaction]')).toHaveLength(
    20,
  );
  expect(container.querySelector('[aria-label="Halaman transaksi"]')).not.toBeNull();
  expect(text(container.querySelector('[aria-label="Transaksi"] h2')!)).toContain("2 Oktober");
  await click(button("Berikutnya"));
  expect(container.querySelectorAll('[aria-label="Transaksi"] [data-transaction]')).toHaveLength(5);
  await mount(liveData(), "/emails");
  expect(container.querySelector("h1")?.textContent).toBe("Pengaturan");
});

test("home opens on today and keeps the month total independent", async () => {
  const tx = monthData().transactions[0];
  const transactions = [9, 8, 7, 6].map((day) => ({
    ...tx,
    _id: String(day),
    amountMinor: 100_000 * day,
    direction: day === 8 ? ("credit" as const) : ("debit" as const),
    occurredAt: Date.parse(`2026-10-0${day}T10:00:00+07:00`),
  }));
  const live = liveData({
    data: monthData({ ...summarizeMonth(transactions, new Map(), "2026-10", 9) }),
  });
  await mount(live, "/");
  const hero = () => text(container.querySelector('[aria-label="Pengeluaran per hari"] strong')!);
  const rows = () => [...container.querySelectorAll("[data-transaction]")].map((row) => row.id);
  expect(hero()).toBe("Rp 9.000");
  expect(rows()).toEqual(["nota-9", "nota-8", "nota-7"]);
  expect(container.querySelector('[role="slider"]')).toBeNull();
  expect(text(container.querySelector("[data-month-total]")!)).toBe("Rp 14.000");
  await click(container.querySelector<HTMLAnchorElement>('a[href="/?month=2026-10"]')!);
  expect(rows()).toEqual(["nota-9", "nota-8", "nota-7", "nota-6"]);
});
test("past dashboard shows the month without offering current questions", async () => {
  await mount(liveData({ month: "2026-09" }), "/?month=2026-09&section=daily");
  expect(container.querySelector('[aria-label="Pengeluaran per hari"]')).toBeNull();
  expect(text(container)).toContain("September 2026");
  expect(text(container)).toContain("Rp 600.000");
});
test("several incoming transactions share one notification with a working reveal", async () => {
  const live = liveData();
  live.unseen = new Set(live.data!.transactions.map((row) => row._id));
  await mount(live, "/");
  const notices = container.querySelector('[aria-label="Notifikasi"]')!;
  expect(text(notices)).toContain("2 transaksi baru");
  await click(button("Lihat", notices));
  expect(text(notices)).toBe("");
});

test("a busy day links to all transactions and explains exclusions", async () => {
  const tx = monthData().transactions[0];
  const transactions = Array.from({ length: 9 }, (_, i) => ({
    ...tx,
    _id: String(i),
    counterparty: "Cafe " + i,
    occurredAt: Date.parse("2026-10-09T10:00:00+07:00") - i * 60000,
    group: i === 0 ? ("own" as const) : ("food" as const),
    currency: i === 1 ? "USD" : "IDR",
  }));
  await mount(liveData({ data: monthData({ transactions }) }), "/");
  const rows = () => [...container.querySelectorAll("[data-transaction]")].map((row) => row.id);
  expect(rows()).toHaveLength(6);
  await click(container.querySelector<HTMLAnchorElement>('a[href="/?month=2026-10"]')!);
  expect(rows()).toHaveLength(9);
  expect(text(container)).toContain("USD, tidak dihitung");
  expect(text(container)).toMatch(/Rekening sendiri · .* · tidak dihitung/);
});

test("filtered totals clear in one tap", async () => {
  const live = liveData();
  await mount(live, "/?month=2026-10&q=impossible&group=own");
  expect(text(container)).toContain("0 transaksi");
  await click(button("Hapus filter"));
  expect(window.location.search).toBe("?month=2026-10");
  expect(container.querySelectorAll("[data-transaction]")).toHaveLength(2);
});
test("personal rules can be restored without any active AI connection", async () => {
  const defaults = {
    usualIdr: 1000,
    usualPercent: 3,
    aboveIdr: 50000,
    abovePercent: 10,
    alertIdr: 250000,
    alertPercent: 50,
  };
  const state = {
    mcpUrl: null,
    grants: [],
    batches: [],
    policy: { revision: 7, rules: { ...defaults, alertPercent: 80 } },
  };
  const onUndo = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>(async (input, init) => {
      if (String(input).endsWith("reset-rules")) {
        expect(JSON.parse(String(init?.body))).toEqual({ expectedRevision: 7 });
        state.policy.rules = defaults;
        return Response.json({ saved: true });
      }
      return Response.json(state);
    }),
  );
  await act(async () => root.render(createElement(AiControl, { onUndo })));
  expect(text(container)).toContain("80%");
  await click(button("Kembalikan batas awal"));
  expect(onUndo).toHaveBeenCalledOnce();
  expect(text(container)).not.toContain("Batas pengeluaran pribadi");
});

test("home exposes the month amount as the link name and spells out meaningful overspending", async () => {
  await mount(liveData(), "/");
  const link = container.querySelector("[data-month-total]")?.closest("a");
  expect(link?.hasAttribute("aria-label")).toBe(false);
  expect(text(link!)).toBe(
    "Oktober sampai hari ini Rp 200.000 di atas biasanya Rp 600.000 biasanya Rp 400.000",
  );
  expect(link?.querySelector("[data-level]")).not.toBeNull();
  await mount(liveData({ data: monthData({ usualSpentMinor: 59_000_000 }) }), "/");
  expect(text(container)).toContain("Rp 10.000 di atas biasanya");
  await mount(liveData({ data: monthData({ usualSpentMinor: 60_000_000 }) }), "/");
  expect(text(container)).toContain("Sama dengan biasanya");
  await mount(liveData({ data: monthData({ usualSpentMinor: null }) }), "/");
  const bare = container.querySelector("[data-month-total]")!.closest("a")!;
  expect(text(bare)).toBe("Oktober sampai hari ini Rp 600.000");
  expect(bare.querySelector(".pace")).toBeNull();
});

test("home shows sync freshness only with a Gmail connection", async () => {
  const status = (lastImportedAt: number | null) => ({
    configured: true,
    connection: {
      emailAddress: "owner@example.com",
      sources: ["receipts" as const],
      days: 30 as const,
      lastImportedAt,
      status: "idle" as const,
      error: null,
    },
  });
  const gmail = (value: ReturnType<typeof status> | null) => ({
    status: value,
    connect: vi.fn(),
    setReceiptAi: vi.fn(),
    import: vi.fn(),
    disconnect: vi.fn(),
  });
  const live = liveData();
  await mount({ ...live, gmail: gmail(status(live.now - 3 * 60_000)) }, "/");
  expect(text(container)).toContain("Diperbarui 3 menit lalu");
  await mount({ ...live, gmail: gmail(status(null)) }, "/");
  expect(text(container)).not.toContain("Diperbarui");
  await mount(live, "/");
  expect(text(container)).not.toContain("Diperbarui");
});

test("correction undo stays inside the Payee dialog, handles failures, and retries the saved batch", async () => {
  const undoCorrection = vi
    .fn()
    .mockRejectedValueOnce(new Error("private"))
    .mockResolvedValue(undefined);
  const live = liveData({ setPayeeGroup: vi.fn().mockResolvedValue("saved-id"), undoCorrection });
  await mount(live, "/payee?name=GRAB&month=2026-10");
  await choose("Transportasi");
  await click(button("Simpan"));
  const panel = container.querySelector('[role="dialog"]')!;
  await click(button("Batalkan koreksi", panel));
  expect(undoCorrection).toHaveBeenCalledExactlyOnceWith("saved-id");
  expect(text(panel)).toContain("belum dibatalkan");
  expect(text(panel)).not.toContain("private");
  await click(button("Batalkan koreksi", panel));
  expect(undoCorrection).toHaveBeenCalledTimes(2);
  expect(text(panel)).not.toContain("Batalkan koreksi");
});

test.each([
  ["Rekening sendiri", "own"],
  ["Orang lain", "people"],
])(
  "the latest large transfer asks once and supports immediate undo for %s",
  async (label, group) => {
    const transfer = {
      ...monthData().transactions[0],
      direction: "debit" as const,
      amountMinor: 25_000_000,
      trip: undefined,
      bankTransfer: true as const,
      counterparty: "JAMIE SAMPLE",
      group: null,
    };
    const data = monthData({
      transactions: [transfer, { ...transfer, _id: "other", counterparty: "OTHER PERSON" }],
    });
    const live = liveData({
      data,
      setPayeeGroup: vi.fn().mockResolvedValue("transfer-id"),
      undoCorrection: vi.fn(),
    });
    await mount(live, "/");
    expect(text(container)).toContain("Transfer Rp 250.000 ke Jamie Sample");
    expect(text(container)).toContain("transaksi lama dan baru");
    expect(live.setPayeeGroup).not.toHaveBeenCalled();
    await click(button(label));
    expect(live.setPayeeGroup).toHaveBeenCalledExactlyOnceWith("JAMIE SAMPLE", group, true);
    expect(text(container)).not.toContain("itu ke rekeningmu?");
    await click(button("Batalkan koreksi"));
    expect(live.undoCorrection).toHaveBeenCalledExactlyOnceWith("transfer-id");
    expect(text(container)).toContain("Transfer Rp 250.000 ke Jamie Sample");
  },
);

test("home skips old months, credits, purchases, foreign, small, and resolved transfers", async () => {
  const t = {
    ...monthData().transactions[0],
    direction: "debit" as const,
    amountMinor: 25_000_000,
    bankTransfer: true as const,
    counterparty: "JAMIE SAMPLE",
    group: null,
  };
  await mount(
    liveData({
      data: monthData({
        transactions: [
          { ...t, bankTransfer: undefined },
          { ...t, direction: "credit" as const },
          { ...t, currency: "USD" },
          { ...t, amountMinor: 24_999_999 },
          { ...t, group: "people" as const },
          { ...t, group: "own" as const },
        ].map((row, i) => ({ ...row, _id: String(i) })),
      }),
    }),
    "/",
  );
  expect(text(container)).not.toContain("itu ke rekeningmu?");
  await mount(
    liveData({ month: "2026-09", data: monthData({ transactions: [t] }) }),
    "/?section=daily&month=2026-09",
  );
  expect(text(container)).not.toContain("itu ke rekeningmu?");
});

test("an Owner can see the AI rule change in Jakarta time and undo after revocation", async () => {
  const rules = { ...defaultPolicy, alertPercent: 80 };
  const state = {
    mcpUrl: null,
    grants: [],
    batches: [],
    policy: { revision: 1, rules },
    policyHistory: [
      {
        revision: 1,
        action: "set",
        consentId: "prior",
        createdAt: Date.parse("2026-10-01T18:00:00Z"),
        rules,
        previous: defaultPolicy,
      },
    ],
  };
  const onUndo = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>(async (input, init) => {
      if (String(input).endsWith("undo-rules")) {
        expect(JSON.parse(String(init?.body))).toEqual({ expectedRevision: 1 });
        return Response.json({ saved: true });
      }
      return Response.json(state);
    }),
  );
  await act(async () => root.render(createElement(AiControl, { onUndo })));
  expect(text(container)).toContain("Diubah oleh AI");
  expect(text(container)).toMatch(/2 Okt 2026.*01[.:]00 WIB/);
  expect(text(container)).toMatch(/50% · Rp 250.000 → 80%/);
  await click(button("Batalkan perubahan batas"));
  expect(onUndo).toHaveBeenCalledOnce();
});

test("an incoming transfer has a positive amount and never offers to classify a sender as a merchant", async () => {
  const row = {
    ...payeeData().transactions[0],
    incoming: true as const,
    direction: "credit" as const,
    amountMinor: 5000000,
    trip: undefined,
    counterparty: "Sample Sender",
  };
  const live = liveData({
    data: monthData({ transactions: [row], spentMinor: 0 }),
    usePayee: () => ({
      ...payeeData(),
      transactions: [row],
      counterparty: row.counterparty,
      count: 1,
    }),
  });
  await mount(live, "/");
  const item = container.querySelector("[data-transaction]")!;
  expect(text(item)).toContain("uang masuk");
  expect(text(item)).not.toContain("pengembalian dana");
  await mount(live, "/payee?name=SAMPLE%20SENDER");
  const panel = container.querySelector('[role="dialog"]')!;
  expect(text(panel)).toContain("Masuk di Oktober Rp 50.000");
  expect(text(panel)).not.toMatch(/Ubah|Rata-rata pembayaran|Pengeluaran tiap bulan/);
});

const panel = () => container.querySelector<HTMLElement>('[role="dialog"]')!;
const render = (live: Live) => act(async () => root.render(createElement(Nota, { live })));
const picked = () => panel().querySelector('[aria-label="Transaksi yang dipilih"]');
async function pickRide(live: Live, url = "/?month=2026-10") {
  await mount(live, url);
  await click(button(/Lantern Gate → Maple Court/));
  await render(live);
  expect(window.location.pathname).toBe("/payee");
}
const confirmDelete = async () => {
  await click(button(/^Hapus transaksi /, panel()));
  await click(button("Hapus", panel()));
};

test("a tapped Transaction is deleted only after a confirmation that names it", async () => {
  const remove = vi.fn(() => new Promise<void>(() => {}));
  const live = liveData({ deleteTransaction: remove });
  await pickRide(live);

  expect(text(picked()!)).toContain("Lantern Gate → Maple Court");
  await click(button(/^Hapus transaksi Lantern Gate → Maple Court Rp\s101$/, panel()));
  const ask = panel().querySelector('[role="group"]')!;
  expect(text(ask)).toBe(
    "Hapus transaksi ini? Lantern Gate → Maple Court · Rp 101 Tidak bisa dibatalkan. Hapus Batal",
  );
  expect(document.activeElement && text(document.activeElement)).toBe("Batal");
  expect(remove).not.toHaveBeenCalled();

  await click(button("Batal", panel()));
  expect(panel().querySelector('[role="group"]')).toBeNull();
  expect(picked()).not.toBeNull();
  expect(remove).not.toHaveBeenCalled();

  await confirmDelete();
  expect(remove).toHaveBeenCalledExactlyOnceWith("ride");
});

test("Escape in the confirmation cancels it and keeps the panel open", async () => {
  const remove = vi.fn(async () => {});
  const live = liveData({ deleteTransaction: remove });
  await pickRide(live);
  await click(button(/^Hapus transaksi /, panel()));
  await act(async () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );
  expect(panel().querySelector('[role="group"]')).toBeNull();
  expect(button(/^Hapus transaksi /, panel())).toBe(document.activeElement);
  expect(window.location.pathname).toBe("/payee");
  expect(remove).not.toHaveBeenCalled();
});

test("confirming Hapus removes the row from the month list and the Payee panel before the server answers", async () => {
  const pending = Promise.withResolvers<void>();
  const live = liveData({ deleteTransaction: vi.fn(() => pending.promise) });
  await pickRide(live);
  const mentions = () => container.textContent!.match(/Lantern Gate → Maple Court/g)?.length ?? 0;
  expect(mentions()).toBeGreaterThan(1);
  expect(container.querySelector("#nota-ride")).not.toBeNull();

  await confirmDelete();

  expect(mentions()).toBe(0);
  expect(container.querySelector("#nota-ride")).toBeNull();
  expect(picked()).toBeNull();
  expect(panel().querySelector('[aria-label="Transaksi penerima"]')!.textContent).not.toContain(
    "Lantern Gate",
  );
  expect(text(panel())).toContain("Grab");
  expect(window.location.pathname).toBe("/payee");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => pending.resolve());
});

test("confirming Hapus removes the row from Home's timeline at once", async () => {
  const pending = Promise.withResolvers<void>();
  const month = monthData();
  const home = {
    transactions: month.transactions,
    spentMinor: month.spentMinor,
    usualSpentMinor: month.usualSpentMinor,
    rules: defaultPolicy,
    days: [],
    transfer: null,
  };
  const live = liveData({
    data: undefined,
    home,
    deleteTransaction: vi.fn(() => pending.promise),
  });
  await pickRide(live, "/");
  expect(container.querySelector("#nota-ride")).not.toBeNull();

  await confirmDelete();

  expect(container.querySelector("#nota-ride")).toBeNull();
  expect(container.textContent).not.toContain("Lantern Gate");
  await act(async () => pending.resolve());
});

test("a failed delete brings the row back with the failure and a retry that removes it again", async () => {
  const remove = vi
    .fn()
    .mockRejectedValueOnce(new Error("private"))
    .mockReturnValueOnce(new Promise(() => {}));
  const live = liveData({ deleteTransaction: remove });
  await pickRide(live);
  await confirmDelete();

  const failure = container.querySelector('[role="alert"]')!;
  expect(text(failure)).toBe("Gagal menghapus transaksi Grab. Coba lagi");
  expect(text(container)).not.toContain("private");
  expect(picked()).not.toBeNull();
  expect(container.querySelector("#nota-ride")).not.toBeNull();

  await click(button("Coba lagi"));
  expect(remove).toHaveBeenCalledTimes(2);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(picked()).toBeNull();
  expect(container.querySelector("#nota-ride")).toBeNull();
});

test("a second tap on the same delete while it is pending sends nothing more", async () => {
  const remove = vi.fn(() => new Promise<void>(() => {}));
  await pickRide(liveData({ deleteTransaction: remove }));
  await confirmDelete();
  expect(remove).toHaveBeenCalledOnce();
  expect(container.querySelector('[role="group"]')).toBeNull();
});

test("after deleting one of several Transactions, focus lands on the Payee heading", async () => {
  const live = liveData({ deleteTransaction: vi.fn(() => new Promise<void>(() => {})) });
  await pickRide(live);
  await confirmDelete();

  const heading = panel().querySelector("h1")!;
  expect(heading.getAttribute("tabindex")).toBe("-1");
  expect(document.activeElement).toBe(heading);
});

test("deleting the last Transaction of a Payee closes the panel", async () => {
  const only = payeeData();
  const rest = only.transactions.filter(({ _id }) => _id === "ride");
  const live = liveData({
    usePayee: () => ({ ...only, ...summarizePayee(rest, null, "2026-10-09"), transactions: rest }),
    deleteTransaction: vi.fn(() => new Promise<void>(() => {})),
  });
  await pickRide(live);
  const back = vi.spyOn(window.history, "back");

  await confirmDelete();

  expect(back).toHaveBeenCalledOnce();
});

test("opening a Payee from a Suggestion or report offers no delete", async () => {
  await mount(liveData(), "/payee?name=GRAB&month=2026-10");
  expect(picked()).toBeNull();
  expect(
    [...panel().querySelectorAll("button")].some((item) => /^Hapus/.test(text(item) ?? "")),
  ).toBe(false);
});
