// @vitest-environment happy-dom

import type { AskResult } from "../domain/ask";
import { defaultPolicy } from "../domain/spendingPolicy";
import { act, createElement, createRoot, type Root } from "./fixtures/svelte-harness.svelte";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import Demo from "../src/lib/Demo.svelte";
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

beforeAll(async () => {
  await import("../src/lib/nota/AskFud.svelte");
}, 30000);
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

async function enter(selector: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(selector)!;
  await act(() => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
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
test("demo onboarding does not stay open after Back removes setup, and Forward reopens it", async () => {
  window.history.replaceState(null, "", "/demo/settings?month=2026-10");
  const render = () => act(async () => root.render(createElement(Demo)));
  await render();
  await click(button("Coba pengenalan"));
  await render();
  expect(window.location.search).toContain("setup=1");
  expect(container.querySelector("h1")?.textContent).toBe("Mulai dengan Fud");
  const travel = async (direction: "back" | "forward") => {
    await act(async () => {
      const changed = new Promise<void>((resolve) =>
        window.addEventListener("popstate", () => resolve(), { once: true }),
      );
      window.history[direction]();
      await changed;

      root.render(createElement(Demo));
    });
  };
  await travel("back");
  expect(window.location.search).not.toContain("setup=1");
  expect(container.querySelector("h1")?.textContent).toBe("Pengaturan");
  await travel("forward");
  expect(container.querySelector("h1")?.textContent).toBe("Mulai dengan Fud");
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

test("home opens on today, searches by name and keeps the month total independent", async () => {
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
  await enter('input[type="search"]', "GRAB");
  expect(text(container)).toContain("Rp 14.000 dari 4 transaksi");
  expect(text(container)).toContain("pengembalian dana");
  expect(hero()).toBe("Rp 9.000");
  expect(rows()).toEqual(["nota-9", "nota-8", "nota-7"]);
  expect(container.querySelectorAll(".results .option")).toHaveLength(4);
  expect(text(container.querySelector("[data-month-total]")!)).toBe("Rp 14.000");
  await enter('input[type="search"]', "kemarin habis berapa?");
  expect(text(container)).toContain("Tidak ada transaksi yang cocok.");
  await click(button("Hapus pencarian"));
  await click(container.querySelector<HTMLAnchorElement>('a[href="/?month=2026-10"]')!);
  expect(rows()).toEqual(["nota-9", "nota-8", "nota-7", "nota-6"]);
});
test("past dashboard shows the month without offering current questions", async () => {
  await mount(liveData({ month: "2026-09" }), "/?month=2026-09&section=daily");
  expect(container.querySelector('[aria-label="Pengeluaran per hari"]')).toBeNull();
  expect(text(container)).toContain("September 2026");
  expect(text(container)).toContain("Rp 600.000");
  expect(container.querySelector("input[type=search]")).toBeNull();
});
test("several incoming transactions share one notification with a working reveal", async () => {
  const live = liveData();
  live.unseen = new Set(live.data!.transactions.map((row) => row._id));
  await mount(live, "/");
  const notices = container.querySelector('[aria-label="Notifikasi"]')!;
  expect(text(notices)).toContain("2 transaksi baru");
  await click(button("Lihat", notices));
  expect(text(notices)).toBe("");
  expect(container.querySelector('input[type="search"]')).not.toBeNull();
});

const askResult = {
  answer: "Sejauh ini Rp 100.",
  evidence: [
    {
      kind: "query" as const,
      period: { from: "2026-10-01", to: "2026-10-09", partial: true },
      rows: [{ merchant: "GRAB", spent: 100, count: 2, spent_delta_pct: -12.5 }],
      total: { spent: 100, count: 2 },
      more: 0,
    },
    { kind: "calc" as const, expr: "round(100/3,1)", result: 33.3 },
  ],
  proposals: [],
  changes: [],
};
function completed(question: string, result: AskResult = askResult, id = 1) {
  return {
    type: "done" as const,
    thread: "thread",
    turn: { id, question, createdAt: Date.now(), expiresAt: Date.now() + 3 * 86400000, result },
  };
}
const submit = async () => {
  await act(() =>
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  if (window.location.search === "?section=ask")
    await vi.waitFor(() => expect(container.querySelector("textarea")).not.toBeNull(), {
      timeout: 15000,
    });
};

test("arrow keys select a transaction and open it above the merchant history without calling AI", async () => {
  const send = vi.fn();
  const live = liveData({ ask: { mode: "full", send } });
  await mount(live, "/");
  await enter('input[type="search"]', "grab");
  await act(() =>
    container
      .querySelector("input[type=search]")!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      ),
  );
  await submit();
  expect(live.markSeen).toHaveBeenCalledWith(live.data!.transactions[1]._id);
  expect(container.querySelector('[aria-label="Transaksi yang dipilih"]')).not.toBeNull();
  expect(send).not.toHaveBeenCalled();
});

test("typing filters by name without parsing, and nothing is sent until Enter", async () => {
  const send = vi.fn();
  await mount(liveData({ ask: { mode: "supervised", send } }), "/");
  await enter('input[type="search"]', "berapa habis di Grab?");
  expect(button("Tanya AI")).toBeTruthy();
  await enter('input[type="search"]', "grab");
  expect(text(container)).toContain("dari 2 transaksi");
  expect(window.location.search).toBe("");
  expect(send).not.toHaveBeenCalled();
  expect(text(container)).not.toContain("Kirim ke DeepSeek");
});

test("Enter sends one question, shows the loading state, then the answer and its working", async () => {
  const pending = Promise.withResolvers<ReturnType<typeof completed>>();
  const send = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(
      completed(
        "Kemarin?",
        {
          ...askResult,
          answer:
            "**Hemat**\n\n|A|B|\n|---|---|\n|1|2|\n\n<img src=x> ![pixel](https://external.example/pixel) [cek](https://external.example)",
        },
        2,
      ),
    );
  await mount(liveData({ ask: { mode: "supervised", send } }), "/");
  const question = "berapa habis di Grab?";
  await enter('input[type="search"]', question);
  await submit();
  expect(send).toHaveBeenCalledExactlyOnceWith(question, null, expect.any(Function));
  expect(text(container)).toContain("Mengirim pertanyaan…");
  await act(() => {
    send.mock.calls[0][2]({ kind: "model", round: 1 });
    send.mock.calls[0][2]({ kind: "query" });
  });
  expect(text(container)).toContain("Membaca transaksi…");
  expect(text(container.querySelector("details")!)).toContain("Menunggu DeepSeek");
  expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
  await act(async () => pending.resolve(completed(question)));
  expect(text(container)).toContain("Sejauh ini Rp 100.");
  const working = container.querySelector("details")!;
  expect(text(working)).toContain("1 Okt – 9 Okt · sampai hari ini");
  const table = [...working.querySelectorAll("tr")].map((tr) =>
    [...tr.children].map((cell) => text(cell)),
  );
  expect(table).toEqual([
    ["Penerima", "Pengeluaran", "Jumlah", "Pengeluaran selisih %"],
    ["GRAB", "Rp 100", "2", "−12,5%"],
    ["Total", "Rp 100", "2", "–"],
  ]);
  expect(text(working)).toContain("round(100/3,1) = 33,3");
  expect(window.location.search).toBe("?section=ask");
  await enter("textarea", "Kemarin?");
  await act(() =>
    container
      .querySelector("textarea")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true })),
  );
  expect(send).toHaveBeenCalledTimes(1);
  await click(button("Kirim pertanyaan"));
  expect(send).toHaveBeenLastCalledWith("Kemarin?", "thread", expect.any(Function));
  expect(container.querySelectorAll('article[data-role="assistant"]')).toHaveLength(2);
  expect(container.querySelector(".md strong")?.textContent).toBe("Hemat");
  expect(container.querySelector(".md table")).not.toBeNull();
  expect(container.querySelector(".md img, .md a")).toBeNull();
});

test("with access off, Ask AI points to the setting and sends nothing", async () => {
  const send = vi.fn();
  await mount(liveData({ ask: { mode: "off", send } }), "/");
  await enter('input[type="search"]', "grab");
  await click(button("Tanya AI"));
  await vi.waitFor(() => expect(container.querySelector("textarea")?.value).toBe("grab"));
  expect(send).not.toHaveBeenCalled();
  const link = container.querySelector<HTMLAnchorElement>('.notice a[href*="/settings"]')!;
  expect(text(link)).toBe("Pengaturan");
  expect(text(container)).toContain("Izinkan DeepSeek di Pengaturan");
  await mount(liveData(), "/");
  await enter('input[type="search"]', "grab");
  expect(container.querySelector('button[aria-label="Tanya AI"]')).toBeNull();
});

test("a call limit and a failure each say so and keep the draft", async () => {
  const { CallLimitError } = await import("../app/data");
  const send = vi
    .fn()
    .mockRejectedValueOnce(new CallLimitError())
    .mockRejectedValueOnce(new Error("x"));
  await mount(liveData({ ask: { mode: "full", send } }), "/");
  await enter('input[type="search"]', "berapa ya?");
  await submit();
  expect(text(container)).toContain("Batas AI tercapai.");
  expect(container.querySelector("textarea")?.value).toBe("berapa ya?");
  await click(button("Kirim pertanyaan"));
  expect(text(container)).toContain("Fud belum bisa menjawab. Coba lagi.");
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
});

test("a proposal waits for Setujui and then saves through the Correction path", async () => {
  const proposal = {
    payee: "STUDIO Ω",
    from: null,
    to: "entertainment" as const,
    affectedCount: 2,
  };
  const send = vi
    .fn()
    .mockResolvedValue(
      completed("ubah studio jadi hiburan", { ...askResult, proposals: [proposal] }),
    );
  const live = liveData({
    ask: { mode: "supervised", send },
    setPayeeGroup: vi.fn(async () => "batch-1"),
    undoCorrection: vi.fn(async () => {}),
  });
  await mount(live, "/");
  await enter('input[type="search"]', "ubah studio jadi hiburan");
  await submit();
  expect(text(container)).toContain(
    "Studio Ω Belum dikategorikan → Hiburan 2 transaksi, lama dan baru",
  );
  expect(live.setPayeeGroup).not.toHaveBeenCalled();
  await click(button("Setujui"));
  expect(live.setPayeeGroup).toHaveBeenCalledExactlyOnceWith("STUDIO Ω", "entertainment");
  expect(container.querySelector("button:not([disabled])")).not.toBeNull();
  expect(text(container)).not.toContain("Setujui");
  await click(button("Batalkan koreksi"));
  expect(live.undoCorrection).toHaveBeenCalledExactlyOnceWith("batch-1");
});

test("a change saved in full mode offers Undo", async () => {
  const change = {
    payee: "STUDIO Ω",
    from: "food" as const,
    to: "entertainment" as const,
    id: "batch-9",
  };
  const send = vi.fn().mockResolvedValue(completed("studio", { ...askResult, changes: [change] }));
  const undo = vi.fn().mockRejectedValueOnce(new Error("x")).mockResolvedValueOnce(undefined);
  await mount(liveData({ ask: { mode: "full", send }, undoCorrection: undo }), "/");
  await enter('input[type="search"]', "studio");
  await submit();
  expect(text(container)).toContain("Studio Ω Makan & minum → Hiburan Tersimpan");
  await click(button("Batalkan"));
  expect(text(container)).toContain("Belum dibatalkan.");
  await click(button("Batalkan"));
  expect(undo).toHaveBeenCalledTimes(2);
  expect(undo).toHaveBeenLastCalledWith("batch-9");
  expect(text(container)).toContain("Dibatalkan");
  expect(text(container)).not.toContain("Batalkan");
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

test("local questions stay within loaded history and filtered totals clear in one tap", async () => {
  const live = liveData();
  await mount(live, "/?section=ask");
  expect(text(container)).not.toContain("7 hari terakhir");
  expect(text(container)).toContain("Kemarin habis berapa?");
  await mount(live, "/?month=2026-10&q=impossible&group=own");
  expect(text(container)).toContain("0 transaksi");
  await click(button("Hapus filter"));
  expect(window.location.search).toBe("?month=2026-10");
  expect(container.querySelectorAll("[data-transaction]")).toHaveLength(2);
});

test("a past month link cannot answer questions about today with old data", async () => {
  await mount(liveData({ month: "2026-09" }), "/?month=2026-09&section=ask");
  expect(container.querySelector('[data-screen="reports"]')).not.toBeNull();
  expect(text(container)).not.toContain("Kemarin habis berapa?");
});

test("the rows behind a local answer exclude own transfers and foreign refunds", async () => {
  const tx = monthData().transactions[0];
  const transactions = [
    { ...tx, _id: "own", group: "own" as const },
    { ...tx, _id: "usd", currency: "USD" },
    { ...tx, _id: "refund", group: "food" as const },
  ].map((row) => ({ ...row, direction: "credit" as const }));
  const ask = vi.fn();
  await mount(
    liveData({ data: monthData({ transactions }), ask: { mode: "supervised", send: ask } }),
    "/?section=ask",
  );
  await click(button("Ada pengembalian dana?"));

  expect(container.querySelector("[data-transaction]")?.id).toBe("nota-refund");
  await click(button("Ada pengembalian dana?"));
  expect(container.querySelector("[data-transaction]")).toBeNull();
  expect(ask).not.toHaveBeenCalled();
});

test("quick questions keep their place, preserve a draft, and expand one local answer at a time", async () => {
  const ask = vi.fn();
  await mount(liveData({ ask: { mode: "supervised", send: ask } }), "/?section=ask");
  const field = container.querySelector("textarea")!;
  await enter("textarea", "Kopi Lantern");
  const first = button("Bulan ini lebih boros?");
  const next = button("Kemarin habis berapa?");
  await click(first);
  expect(first.getAttribute("aria-expanded")).toBe("true");
  expect(document.getElementById(first.getAttribute("aria-controls")!)?.textContent).toContain(
    "Rp",
  );
  expect(button("Kemarin habis berapa?")).toBe(next);
  await click(next);
  expect(first.getAttribute("aria-expanded")).toBe("false");
  expect(next.getAttribute("aria-expanded")).toBe("true");
  const panel = (id: string) => document.getElementById(id)!;
  expect(
    panel(next.getAttribute("aria-controls")!).querySelectorAll('[role="status"]'),
  ).toHaveLength(1);
  expect(panel(first.getAttribute("aria-controls")!).querySelector('[role="status"]')).toBeNull();
  expect(field.value).toBe("Kopi Lantern");
  await click(next);
  expect(panel(next.getAttribute("aria-controls")!).querySelector('[role="status"]')).toBeNull();
  expect(field.value).toBe("Kopi Lantern");
  expect(ask).not.toHaveBeenCalled();
});

test("home opens questions in place without losing the timeline or duplicating transaction anchors", async () => {
  const live = liveData();
  await mount(live, "/");
  const timeline = container.querySelector('[aria-label="Transaksi"]')!;
  const trigger = button("Contoh pertanyaan");
  await click(trigger);
  const prompt = button("Hari termahal?");
  await click(prompt);
  expect(window.location.search).toBe("");
  expect(timeline.isConnected).toBe(true);
  const ids = [...container.querySelectorAll("[id]")].map((el) => el.id);
  expect(new Set(ids).size).toBe(ids.length);
  await act(() =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })),
  );
  expect(document.activeElement).toBe(prompt);
  await act(() =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })),
  );
  expect(document.activeElement).toBe(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(timeline.isConnected).toBe(true);
});

test("a merchant suggestion requires explicit sharing and a separate save", async () => {
  const suggestCategory = vi.fn().mockResolvedValue("transport");
  const live = liveData({ suggestCategory });
  await mount(live, "/payee?name=GRAB&month=2026-10");
  await choose();
  expect(suggestCategory).not.toHaveBeenCalled();
  expect(text(container)).toContain("nama “GRAB”");
  await click(button("Minta saran JeV"));
  expect(suggestCategory).toHaveBeenCalledExactlyOnceWith("GRAB");
  expect(text(container)).toContain("sebagai Transportasi");
  expect(container.querySelector("[aria-pressed='true']")?.textContent).toBe("Transportasi");
  expect(live.setPayeeGroup).not.toHaveBeenCalled();
  await click(button("Simpan"));
  expect(live.setPayeeGroup).toHaveBeenCalledExactlyOnceWith(payeeData().counterparty, "transport");
});

test("merchant recognition discloses the automatic scope and requires a versioned opt-in", async () => {
  const merchants = { available: true, enabled: false, generation: 0 };
  const writes: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>(async (input, init) => {
      if (String(input).endsWith("/ai/merchants")) {
        writes.push(JSON.parse(String(init?.body)));
        merchants.enabled = !merchants.enabled;
        merchants.generation++;
        return Response.json({ saved: true });
      }
      return Response.json({ merchants, mcpUrl: null, grants: [], batches: [] });
    }),
  );
  await act(async () => root.render(createElement(AiControl, {})));
  expect(text(container)).toContain("JeV melalui Sumopod");
  expect(text(container)).toContain("100 pembayaran");
  const toggle = container.querySelector<HTMLInputElement>(
    '[aria-describedby="merchant-sharing"]',
  )!;
  expect(toggle.checked).toBe(false);
  expect(writes).toHaveLength(0);
  await click(toggle);
  expect(toggle.checked).toBe(true);
  await click(toggle);
  expect(writes).toEqual([
    { generation: 0, sharePublicBrands: true },
    { generation: 1, sharePublicBrands: false },
  ]);
});
test("Tanya Fud asks once for DeepSeek and a mode, each with its consequence", async () => {
  const ask = { available: true, mode: "off", generation: 0 };
  const writes: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>(async (input, init) => {
      if (String(input).endsWith("/ai/ask-access")) {
        const body = JSON.parse(String(init?.body));
        writes.push(body);
        ask.mode = body.mode;
        ask.generation++;
        return Response.json({ saved: true });
      }
      return Response.json({ ask, mcpUrl: null, grants: [], batches: [] });
    }),
  );
  const onUndo = vi.fn();
  await act(async () => root.render(createElement(AiControl, { onUndo })));
  expect(text(container)).toContain(
    "DeepSeek melalui Sumopod menerima pertanyaanmu dan hasil query: nama penerima, kategori, tanggal, dan nominal transaksi.",
  );
  expect(container.querySelector('input[type="radio"]')).toBeNull();
  const toggle = container.querySelector<HTMLInputElement>('[aria-describedby="ask-sharing"]')!;
  expect(toggle.checked).toBe(false);
  expect(writes).toHaveLength(0);
  await click(toggle);
  expect(writes).toEqual([{ generation: 0, mode: "supervised" }]);
  expect(onUndo).toHaveBeenCalledOnce();
  const modes = [...container.querySelectorAll<HTMLInputElement>('input[name="ask-mode"]')];
  expect(modes.map((mode) => [mode.value, mode.checked])).toEqual([
    ["supervised", true],
    ["full", false],
  ]);
  expect(text(container)).toContain(
    "Fud mengusulkan kategori baru. Kamu menyetujui tiap perubahan.",
  );
  expect(text(container)).toContain(
    "Fud langsung menyimpan perubahan kategori. Kamu bisa membatalkannya.",
  );
  await click(modes[1]);
  expect(writes.at(-1)).toEqual({ generation: 1, mode: "full" });
  await click(container.querySelector<HTMLInputElement>('[aria-describedby="ask-sharing"]')!);
  expect(writes.at(-1)).toEqual({ generation: 2, mode: "off" });
  ask.available = false;
  await click(button("Muat ulang akses AI"));
  expect(container.querySelector('[aria-describedby="ask-sharing"]')).toBeNull();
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
    suggestCategory: vi.fn(),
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

test("chat history opens, paginates and deletes without sending questions to the model", async () => {
  const send = vi.fn();
  const last = completed("Kopi", askResult, 21).turn;
  const first = completed("Belanja", askResult, 1).turn;
  const page = vi
    .fn()
    .mockResolvedValueOnce({ turns: [last], more: true })
    .mockResolvedValueOnce({ turns: [first], more: false });
  const list = vi
    .fn()
    .mockResolvedValueOnce({
      days: 365,
      threads: [
        {
          title: "Belanja",
          thread: "alpha",
          updatedAt: last.createdAt,
          last: last.id,
          titleExpiresAt: first.expiresAt,
        },
      ],
      more: false,
    })
    .mockResolvedValue({ days: 365, threads: [], more: false });
  const remove = vi.fn().mockResolvedValue({ deleted: true });
  await mount(
    liveData({ ask: { mode: "supervised", send, conversations: { list, page, remove } } }),
    "/?section=ask",
  );
  expect(text(container)).toContain("1 tahun");
  await click(button(/^Belanja/, container.querySelector("aside")!));
  expect(page).toHaveBeenCalledWith("alpha", undefined);
  await click(button("Pesan sebelumnya"));
  expect(page).toHaveBeenCalledWith("alpha", 21);
  expect([...container.querySelectorAll('[data-role="user"]')].map(text)).toEqual([
    "Belanja",
    "Kopi",
  ]);
  await click(button("Hapus obrolan"));
  expect(remove).not.toHaveBeenCalled();
  await click(button("Hapus"));
  expect(remove).toHaveBeenCalledWith("alpha");
  expect(text(container)).toContain("Belum ada obrolan.");
  expect(container.querySelector(".md")).toBeNull();
  expect(send).not.toHaveBeenCalled();
});
