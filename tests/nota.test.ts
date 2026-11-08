// @vitest-environment happy-dom

import { act, createElement, createRoot, type Root } from "./fixtures/svelte-harness.svelte";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { renderSvelte } from "./fixtures/render-svelte";
import Demo from "../src/lib/Demo.svelte";
import AiControl from "../src/lib/nota/AiControl.svelte";
import Nota from "../src/lib/nota/Nota.svelte";
import { groupLabel, type InboundEmail, type Live, type PayeeData } from "../src/lib/nota/context";
import { netAmount } from "../app/money";
import { groups } from "../domain/groups";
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
  sessionStorage.clear();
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
    ...scope.querySelectorAll<HTMLElement>('button:not([role="radio"]), a[data-transaction]'),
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
  const element = document.querySelector("dialog");
  expect(element).not.toBeNull();
  return element!;
};
const paragraphs = () => [...container.querySelectorAll("p")].map(text);
const click = async (element: HTMLElement) => act(async () => element.click());

test("category choices project exact figures, block conflicting edits, then roll back and retry outside the closed sheet", async () => {
  const source = { ...payeeData().transactions[0], direction: "debit" as const };
  const transactions = [
    { ...source, _id: "debit", amountMinor: 100_000_000, direction: "debit" as const },
    { ...source, _id: "refund", amountMinor: 20_000_000, direction: "credit" as const },
    { ...source, _id: "usd", amountMinor: 1234, currency: "USD" },
    { ...source, _id: "other", counterparty: "Fictional other", amountMinor: 5_000_000 },
  ];
  const original = structuredClone(transactions);
  const confirmed = (group: PayeeData["group"]) =>
    monthData({
      ...summarizeMonth(
        transactions,
        group === null ? new Map() : new Map([["GRAB", group]]),
        "2026-10",
        9,
      ),
      suggestions: group === null ? [{ name: "GRAB", group: "transport" }] : [],
    });
  let serverGroup: PayeeData["group"] = null;
  const first = Promise.withResolvers<unknown>();
  const second = Promise.withResolvers<unknown>();
  const retry = Promise.withResolvers<unknown>();
  const live = liveData({
    data: confirmed(serverGroup),
    usePayee: () => ({
      ...payeeData(),
      ...summarizePayee(transactions.slice(0, 3), serverGroup, "2026-10-09"),
    }),
    setPayeeGroup: vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(retry.promise),
  });
  const summary = () => text(container.querySelector('[aria-label="Ringkasan pengeluaran"]')!);
  await mount(live, "/payee?name=GRAB&month=2026-10");
  await click(button("Ubah"));
  await click(button(/^Rekening sendiri/, dialog()));
  expect(document.querySelector('dialog[data-state="open"]')).toBeNull();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(text(container)).toContain("Dipindahkan · tidak dihitung");
  expect(container.querySelector('[aria-label="Transaksi penerima"]')?.textContent).not.toContain(
    "Pembayaran besar",
  );
  expect(
    [...container.querySelectorAll("button")].some((item) => text(item) === "Pilih Transportasi"),
  ).toBe(false);
  await mount(live, "/?month=2026-10&section=daily");
  expect(summary()).toContain("Rp 50.000");
  expect(summary()).toMatch(/Pembayaran besar.*Rp 0/);
  const slider = container.querySelector('[role="slider"]')!;
  expect(slider.getAttribute("aria-valuetext")?.replace(/\s/g, " ")).toContain("Harian Rp 50.000");
  expect(slider.getAttribute("aria-valuetext")).toContain("Memperbarui pembanding");
  expect(text(container)).not.toContain("Pembanding tersedia setelah");
  await mount(live, "/?month=2026-10&section=categories");
  expect(text(container)).toContain("Rekening sendiri memindahkan Rp 800.000");
  expect(text(container)).not.toContain("Belum ada pembanding");
  await mount(live, "/?month=2026-10&page=1&q=Grab&group=own");
  expect(
    [...container.querySelectorAll('[aria-label="Transaksi"] [data-transaction]')].map(
      (row) => row.id,
    ),
  ).toEqual(["nota-debit", "nota-refund", "nota-usd"]);
  expect(text(container)).toContain("US$12,34");
  await mount(live, "/payee?name=GRAB&month=2026-10");
  expect(button("Menyimpan…").hasAttribute("disabled")).toBe(true);
  await click(button("Menyimpan…"));
  expect(document.querySelector('dialog[data-state="open"]')).toBeNull();
  expect(live.setPayeeGroup).toHaveBeenCalledTimes(1);
  serverGroup = "own";
  live.data = confirmed(serverGroup);
  await act(async () => first.resolve({ ok: true }));
  expect(button("Ubah").hasAttribute("disabled")).toBe(false);
  await click(button("Ubah"));
  await click(button("Hapus kategori", dialog()));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(text(container)).not.toContain("Dipindahkan · tidak dihitung");
  expect(container.querySelector('[aria-label="Transaksi penerima"]')?.textContent).toContain(
    "Pembayaran besar",
  );
  await mount(live, "/?month=2026-10&section=categories");
  await click(button("Periksa semua (2)"));
  expect(button("Makan & minum", dialog()).hasAttribute("disabled")).toBe(true);
  await click(button("Makan & minum", dialog()));
  expect(live.setPayeeGroup).toHaveBeenCalledTimes(2);
  await act(async () => {
    window.history.back();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(document.querySelector('dialog[data-state="open"]')).toBeNull();
  await act(async () => second.reject(new Error("latest write rejection")));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Gagal menyimpan");
  await click(button("Coba lagi", container));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await mount(live, "/?month=2026-10&section=daily");
  expect(summary()).toContain("Rp 850.000");
  expect(summary()).toContain("Harian −Rp 150.000");
  expect(summary()).toMatch(/Pembayaran besar.*Rp 1.000.000/);
  serverGroup = null;
  live.data = confirmed(serverGroup);
  await act(async () => retry.resolve({ ok: true }));
  expect(summary()).toContain("Rp 850.000");
  expect(text(container)).not.toContain("Memperbarui pembanding");
  expect(transactions).toEqual(original);
  expect(live.setPayeeGroup).toHaveBeenCalledTimes(3);
});

test("batch choices advance and close at the last selection while history views wait and rejection restores the month", async () => {
  const source = { ...payeeData().transactions[0], direction: "debit" as const };
  const rows = [
    { ...source, _id: "first", counterparty: "Fictional first", amountMinor: 3_000_000 },
    { ...source, _id: "last", counterparty: "Fictional last", amountMinor: 2_000_000 },
  ];
  const first = Promise.withResolvers<unknown>();
  const last = Promise.withResolvers<unknown>();
  const live = liveData({
    data: monthData({ ...summarizeMonth(rows, new Map(), "2026-10", 9), suggestions: [] }),
    setPayeeGroup: vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise),
  });
  await mount(live, "/?month=2026-10&section=categories");
  await click(button("Periksa semua (2)"));
  await click(button("Makan & minum", dialog()));
  expect(dialog().querySelector("h2")?.textContent).toBe("Fictional last");
  await click(button("Belanja dapur", dialog()));
  expect(document.querySelector('dialog[data-state="open"]')).toBeNull();
  expect(text(button(/^Makan & minum/))).toContain("Rp 30.000");
  expect(text(button(/^Belanja dapur/))).toContain("Rp 20.000");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await mount(live, "/trends?month=2026-10");
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Memperbarui tren…");
  expect(container.querySelector("[inert]")?.getAttribute("style")).toContain("hidden");
  await mount(live, "/?month=2026-10&section=repeating");
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    "Memperbarui pembayaran rutin…",
  );
  await act(async () => {
    first.reject(new Error("fixture rejection"));
    last.reject(new Error("fixture rejection"));
  });
  await mount(live, "/?month=2026-10&section=categories");
  expect(text(container)).toContain("Periksa semua (2)");
  expect(text(container)).not.toContain("Memperbarui pembanding");
});

test("demo onboarding does not stay open after Back removes setup, and Forward reopens it", async () => {
  window.history.replaceState(null, "", "/demo/settings?month=2026-10");
  const render = () => act(async () => root.render(createElement(Demo)));
  await render();
  await click(button("Coba pengenalan"));
  await render();
  expect(window.location.search).toContain("setup=1");
  expect(container.querySelector("h1")?.textContent).toBe("Atur Fud untukmu");
  const travel = async (direction: "back" | "forward") => {
    await act(async () => {
      const changed = new Promise<void>((resolve) =>
        window.addEventListener("popstate", () => resolve(), { once: true }),
      );
      window.history[direction]();
      await changed;
      // Supply the router notification that Next sends to these hooks.
      root.render(createElement(Demo));
    });
  };
  await travel("back");
  expect(window.location.search).not.toContain("setup=1");
  expect(container.querySelector("h1")?.textContent).toBe("Pengaturan");
  await travel("forward");
  expect(container.querySelector("h1")?.textContent).toBe("Atur Fud untukmu");
});

test("required Owner onboarding survives a URL without setup and stays through Gmail after preferences save", async () => {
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
  expect(container.querySelector("h1")?.textContent).toBe("Atur Fud untukmu");
  await act(async () => container.querySelector("form")?.requestSubmit());
  expect(live.setPreferences).toHaveBeenCalledExactlyOnceWith({
    bigThresholdMinor: defaultPreferences.bigThresholdMinor,
    groups: defaultPreferences.groups,
  });
  await mount(live);
  expect(container.querySelector("h1")?.textContent).toBe("Sambungkan Gmail");
  await click(button("Lewati, buka Fud"));
  expect(container.querySelector('nav[aria-label="Navigasi Fud"]')).not.toBeNull();
});

test("Group sheet cannot leave keyboard focus behind it and restores its opener on Escape", async () => {
  const live = liveData();
  await mount(live);
  await click(button(/Lantern Gate → Maple Court/));
  await act(async () => root.render(createElement(Nota, { live })));
  const opener = button("Ubah");
  opener.focus();
  await click(opener);
  const sheet = dialog();
  expect(document.activeElement).toBe(sheet.querySelector("h2"));
  const choices = [...sheet.querySelectorAll<HTMLElement>('button, [tabindex="0"]')];
  const first = choices[0];
  const last = choices.at(-1)!;
  last.focus();
  await act(async () =>
    last.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })),
  );
  expect(document.activeElement).toBe(first);
  await act(async () =>
    first.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }),
    ),
  );
  expect(document.activeElement).toBe(last);
  const background = container.querySelector<HTMLAnchorElement>('a[href="/?month=2026-10"]')!;
  background.focus();
  expect(document.activeElement).toBe(last);
  expect(window.location.pathname).toBe("/payee");
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(document.querySelector('dialog[data-state="open"]')).toBeNull();
  expect(document.activeElement).toBe(opener);
  expect(live.setPayeeGroup).not.toHaveBeenCalled();
  await click(button("Kembali"));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(window.location.pathname).toBe("/");
});

test("Group sheet Back preserves Payee and pending saves without forcing another traversal", async () => {
  const save = Promise.withResolvers<unknown>();
  const live = liveData({
    setPayeeGroup: vi.fn(() => save.promise),
  });
  const render = () => act(async () => root.render(createElement(Nota, { live })));
  const traverse = (direction: "back" | "forward") =>
    act(async () => {
      window.history[direction]();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  await mount(live);
  await click(button(/Lantern Gate → Maple Court/));
  await render();
  const payeeUrl = window.location.href;
  await click(button("Ubah"));
  expect(dialog()).not.toBeNull();
  await traverse("back");
  await render();
  expect(window.location.href).toBe(payeeUrl);
  expect(document.querySelector('dialog[data-state="open"]')).toBeNull();
  await click(button("Ubah"));
  await click(button("Makan & minum", dialog()));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await render();
  expect(document.querySelector('dialog[data-state="open"]')).toBeNull();
  expect(window.location.href).toBe(payeeUrl);
  await act(async () => save.reject(new Error("fixture write failure")));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Gagal menyimpan");
  expect(window.location.href).toBe(payeeUrl);
  expect(live.setPayeeGroup).toHaveBeenCalledTimes(1);
  await traverse("back");
  await render();
  expect(window.location.pathname).toBe("/");
  await click(button(/Lantern Gate → Maple Court/));
  await render();
  await click(button("Ubah"));
  window.history.pushState(null, "", "/trends?month=2026-10");
  await render();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  const back = vi.spyOn(window.history, "back");
  await traverse("back");
  await render();
  expect(back).toHaveBeenCalledOnce();
  expect(window.location.pathname).toBe("/payee");
  expect(document.querySelector('dialog[data-state="open"]')).toBeNull();
});

test.each([
  [60_000_000, 40_000_000, "Pengeluaran harian Rp 200.000 di atas kebiasaan sampai 9 Okt."],
  [20_000_000, 40_000_000, "Pengeluaran harian Rp 200.000 di bawah kebiasaan sampai 9 Okt."],
  [40_000_000, null, "Pembanding tersedia setelah ada tiga bulan sebelumnya."],
])(
  "Month answers with spending %i against usual %s",
  async (everydayMinor, normalMinor, answer) => {
    await mount(
      liveData({ data: monthData({ everydayMinor, normalMinor }) }),
      "/?month=2026-10&section=daily",
    );
    expect(paragraphs()).toContain(answer);
  },
);

test("Groups Usual/Blocks switch persists to storage and the cookie, survives remount, and switches back", async () => {
  const live = liveData();
  await mount(live, "/?month=2026-10&section=categories");
  expect(
    container.querySelector('[role="radiogroup"][aria-label="Tampilan kategori"]'),
  ).not.toBeNull();
  expect(radio("Kebiasaan").getAttribute("aria-checked")).toBe("true");
  await click(radio("Blok"));
  expect(radio("Blok").getAttribute("aria-checked")).toBe("true");
  expect(radio("Kebiasaan").getAttribute("aria-checked")).toBe("false");
  expect(localStorage.getItem("nota.view")).toBe("blocks");
  expect(document.cookie).toContain("nota.view=blocks");
  await act(async () => root.unmount());
  root = createRoot(container);
  await mount(live, "/?month=2026-10&section=categories");
  expect(radio("Blok").getAttribute("aria-checked")).toBe("true");
  await click(radio("Kebiasaan"));
  expect(radio("Kebiasaan").getAttribute("aria-checked")).toBe("true");
  expect(localStorage.getItem("nota.view")).toBe("tally");
  expect(document.cookie).toContain("nota.view=tally");
});

test("the server paints the cookie's Groups view, and an unknown stored view falls back to Usual", async () => {
  window.history.replaceState(null, "", "/?month=2026-10&section=categories");
  const html = await renderSvelte("src/lib/nota/Nota.svelte", {
    live: liveData(),
    initialView: "blocks",
  });
  expect(html).toMatch(/aria-checked="true"[^>]*>(?:(?!<\/button>).)*Blok/);
  localStorage.setItem("nota.view", "bogus");
  await mount(liveData(), "/?month=2026-10&section=categories");
  expect(radio("Kebiasaan").getAttribute("aria-checked")).toBe("true");
  expect(radio("Blok").getAttribute("aria-checked")).toBe("false");
});

test("arrow keys move the Groups switch and its focus", async () => {
  await mount(liveData(), "/?month=2026-10&section=categories");
  expect(radio("Kebiasaan").tabIndex).toBe(0);
  expect(radio("Blok").tabIndex).toBe(-1);
  radio("Kebiasaan").focus();
  await act(async () =>
    radio("Kebiasaan").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    ),
  );
  expect(radio("Blok").getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(radio("Blok"));
  expect(radio("Blok").tabIndex).toBe(0);
  await act(async () =>
    radio("Blok").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
  );
  expect(radio("Kebiasaan").getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(radio("Kebiasaan"));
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
  await mount(liveData({ data }), "/?month=2026-10&section=categories");
  expect(text(button(/^Perjalanan/))).toContain("−Rp 50.000");
  await click(radio("Blok"));
  expect(paragraphs().join(" ")).not.toContain("Bagian dari Rp 50.000 pengeluaran");
  expect(text(container)).toContain("Bagian dari Rp 100.000 sebelum Rp 50.000 dikembalikan");
  expect(text(button(/^Perjalanan/))).toContain("+Rp 50 rb");
});

test("a Big Payment refund reads as money back", async () => {
  const [first, second] = monthData().transactions;
  const data = monthData({
    bigMinor: -200_000_000,
    transactions: [{ ...first, big: true, direction: "credit", amountMinor: 200_000_000 }, second],
  });
  await mount(liveData({ data }), "/?month=2026-10&section=daily");
  const slip = [...container.querySelectorAll("section")].find(
    (section) => section.querySelector("h2")?.textContent === "Pembayaran besar",
  )!;
  expect(text(slip)).toContain("+ Rp 2.000.000");
  expect(text(slip)).toContain("pengembalian dana");
  const heads = [...container.querySelectorAll("span")].filter(
    (span) => span.textContent === "Pembayaran besar",
  );
  for (const head of heads) {
    const amount = head.closest("div")!.nextElementSibling!;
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
  await click(button("Ubah"));
  const sheet = dialog();
  expect(text(sheet)).toContain("Grab");
  expect(text(sheet)).toContain("sepanjang waktu");
  const titleId = sheet.getAttribute("aria-labelledby");
  expect(titleId).toBeTruthy();
  expect(document.getElementById(titleId!)?.textContent).toBe("Grab");
  for (const { id } of groups) {
    expect(button(id === "own" ? /^Rekening sendiri/ : groupLabel(id), sheet)).toBeDefined();
  }
  await click(button("Makan & minum", sheet));
  expect(live.setPayeeGroup).toHaveBeenCalledExactlyOnceWith(
    data.transactions[0].counterparty,
    "food",
  );
  expect(document.querySelector('dialog[data-state="open"]')).toBeNull();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await click(button("Kembali"));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(window.location.pathname).toBe("/");
});

test("a suggested Group saves the Payee counterparty and closes the sheet", async () => {
  const data = payeeData();
  const live = liveData({ usePayee: () => data });
  await mount(live, "/payee?name=GRAB&month=2026-08");
  await click(button("Ubah"));
  await click(button("Transportasi · Saran", dialog()));
  expect(live.setPayeeGroup).toHaveBeenCalledExactlyOnceWith(
    data.transactions[0].counterparty,
    "transport",
  );
  expect(document.querySelector('dialog[data-state="open"]')).toBeNull();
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
  expect(text(container)).toContain("Dipindahkan · tidak dihitung");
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
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: media === "(min-width: 900px)",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  await mount(liveData({ now, emails, latestEmailAt: now - 5 * 60_000 }), "/emails");
  expect(paragraphs()).toContain("Email terakhir 5 menit lalu . 1 gagal dibaca.");
  const rows = [...container.querySelectorAll("li")].map(text);
  expect(rows).toContain("Fictional payment 5 menit lalu Terbaca · Fictional Bank");
  expect(rows).toContain(
    "Fictional unknown email 5 menit lalu Format belum dikenal · Fictional Bank",
  );
  expect(rows).toContain(
    "Fictional unreadable email 5 menit lalu Gagal dibaca · Fictional Bank Fictional missing amount",
  );
});

test.each([
  {
    amountMinor: 60_000_000,
    usualMinor: 40_000_000,
    answer: "Makan & minum mencapai Rp 200.000 di atas kebiasaan.",
    lead: "Rp 600.000 sampai 9 Okt, biasanya Rp 400.000.",
  },
  {
    amountMinor: 60_000_000,
    usualMinor: 0,
    answer: "Makan & minum mencapai Rp 600.000 sampai 9 Okt.",
    lead: "Biasanya belum ada pengeluaran pada tanggal ini.",
  },
  {
    amountMinor: 20_000_000,
    usualMinor: 40_000_000,
    answer: "Semua kategori tidak melebihi kebiasaan sampai 9 Okt.",
    lead: null,
  },
  {
    amountMinor: 60_000_000,
    usualMinor: null,
    answer: "Kategori dengan pembanding tidak melebihi kebiasaan sampai 9 Okt.",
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

test("AI access starts with reads, saves explicit permission changes, and reports a stale Undo without claiming success", async () => {
  const state = {
    mcpUrl: "https://api.example.com/mcp",
    grants: [
      {
        consentId: "consent-example",
        clientId: "client-example",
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
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const path = String(input);
    if (path.endsWith("/access")) {
      const body: unknown = JSON.parse(String(init?.body));
      expect(body).toEqual({ consentId: "consent-example", access: "write" });
      state.grants[0].access = "write";
      return Response.json({ saved: true });
    }
    if (path.endsWith("/undo")) return Response.json({ error: "conflict" }, { status: 409 });
    return Response.json(state);
  });
  vi.stubGlobal("fetch", fetch);
  await act(async () => {
    root.render(createElement(AiControl));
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
  await act(async () => button("Batalkan perubahan").click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Kategori sudah berubah",
  );
  expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(2);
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
  const total = () => text(container.querySelector('[aria-label="Pengeluaran sebulan"]')!);
  const replace = vi.spyOn(window.history, "replaceState");
  await mount(live);
  expect(ids()).toEqual(
    Array.from({ length: 20 }, (_, index) => `nota-entry-${String(44 - index).padStart(2, "0")}`),
  );
  expect(
    [...container.querySelectorAll('[aria-label="Transaksi"] h2 span:first-child')].map(text),
  ).toEqual(["27 Oktober 2026"]);
  expect(container.querySelector('[aria-label="Transaksi"] h2')?.textContent).toContain("20×");
  expect(text(container.querySelector('[aria-label="Transaksi"] section')!)).toContain(
    "Subtotal Rp 20.000",
  );
  expect(text(document.getElementById("nota-entry-44")!)).toContain("27 Okt 2026 · 21:00");
  expect(total()).toBe("Rp 600.000");
  expect(button("Previous").hasAttribute("disabled")).toBe(true);
  await click(button("Next"));
  await render();
  expect(ids()).toEqual(
    Array.from({ length: 20 }, (_, index) => `nota-entry-${String(24 - index).padStart(2, "0")}`),
  );
  expect(
    [...container.querySelectorAll('[aria-label="Transaksi"] h2 span:first-child')].map(text),
  ).toEqual(["27 Oktober 2026", "26 Oktober 2026"]);
  expect(text(document.getElementById("nota-entry-23")!)).toContain("27 Okt 2026 · 00:00");
  expect(text(document.getElementById("nota-entry-22")!)).toContain("26 Okt 2026 · 23:00");
  await click(button("Next"));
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
  expect(button("Next").hasAttribute("disabled")).toBe(true);
  expect(total()).toBe("Rp 600.000");

  const filter = container.querySelector<HTMLSelectElement>('[aria-label="Kategori transaksi"]')!;
  await act(async () => {
    filter.value = "food";
    filter.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await render();
  expect(window.location.search).toBe("?month=2026-10&group=food");
  expect(ids()).toHaveLength(20);
  await click(button("Next"));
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
  expect(button("Previous").hasAttribute("disabled")).toBe(true);
  expect(button("Next").hasAttribute("disabled")).toBe(true);
  await mount(live, "/?month=2026-10&page=9007199254740992&group=unknown");
  expect(ids()).toHaveLength(1);
  expect(
    container.querySelector<HTMLSelectElement>('[aria-label="Kategori transaksi"]')?.value,
  ).toBe("all");
});

test("phone destinations retain Inbox selection and scroll while category entry starts at top", async () => {
  const live = liveData({
    data: monthData({
      transactions: Array.from({ length: 45 }, (_, index) => ({
        ...monthData().transactions[0],
        counterparty: "GRAB* A-FIXTURE",
        _id: `nav-${index}`,
      })),
      groups: [{ group: "food", amountMinor: 60_000_000, count: 2 }],
      against: [{ group: "food", amountMinor: 60_000_000, usualMinor: 40_000_000 }],
    }),
  });
  const render = () => act(async () => root.render(createElement(Nota, { live })));
  const link = (name: string) =>
    [...container.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Navigasi Fud"] a')].find(
      (item) => text(item) === name,
    )!;
  await mount(live, "/?month=2026-10&page=2&q=Grab&group=ungrouped");
  const list = () => container.querySelector('[aria-label="Transaksi"]')!.parentElement!;
  list().scrollTop = 360;
  await act(async () => list().dispatchEvent(new Event("scroll")));
  expect([...container.querySelectorAll('nav[aria-label="Navigasi Fud"] a')].map(text)).toEqual([
    "Inbox",
    "Harian",
    "Kategori",
    "Rutin",
    "Tren",
  ]);
  for (const name of ["Harian", "Kategori", "Rutin", "Tren", "Inbox"]) {
    const destination = link(name);
    expect(destination.href).toContain("page=2&group=ungrouped&q=Grab");
    const url = window.location.href;
    const modified = new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true });
    await act(async () => destination.dispatchEvent(modified));
    expect(modified.defaultPrevented).toBe(false);
    window.history.replaceState(null, "", url);
    await click(destination);
    await render();
    expect(link(name).getAttribute("aria-current")).toBe("page");
    expect(container.querySelector('img[src*="mascot-hug-v1.png"]')).not.toBeNull();
    expect(container.querySelectorAll("h1")).toHaveLength(1);
  }
  expect(list().scrollTop).toBe(360);
  await click(link("Kategori"));
  await render();
  await click(button(/^Makan & minum/));
  await render();
  expect(window.location.search).toBe("?month=2026-10&group=food");
  expect(link("Inbox").getAttribute("aria-current")).toBe("page");
  expect(list().scrollTop).toBe(0);

  live.data = monthData();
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
  await click(button("Kembali"));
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
  await click(link("Tren"));
  await render();
  await click(link("Inbox"));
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

test("Rutin retains past-month payments and end confirmation while desktop keeps its rail and full payment-date list", async () => {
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
  expect([...container.querySelectorAll('nav[aria-label="Navigasi Fud"] > a')].map(text)).toEqual([
    "Bulan",
    "Tren",
    "Email",
    "Atur Fud",
  ]);
  expect(container.querySelectorAll('[aria-label="Transaksi"] [data-transaction]')).toHaveLength(
    25,
  );
  expect(container.querySelector('[aria-label="Halaman transaksi"]')).toBeNull();
  expect(text(container.querySelector('[aria-label="Transaksi"] h2')!)).toContain("2 Okt");
  await mount(liveData(), "/emails");
  expect(container.querySelector("h1")?.textContent).toBe("Email");
});
