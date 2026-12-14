import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, expect } from "@playwright/test";

const origin = process.argv[2] ?? "http://localhost:3100";
const output = resolve(process.argv[3] ?? ".verify/svelte-migration/current");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
const actions = [];
try {
  const context = await browser.newContext({
    viewport: { width: 430, height: 932 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
    timezoneId: "Asia/Jakarta",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("request", (request) => {
    assert.ok(!new URL(request.url()).pathname.startsWith("/api/fud"), "Demo privacy");
  });
  const capture = async (name) => {
    assert.deepEqual(errors, [], `${name} browser errors`);
    const indicator = await page.addStyleTag({
      content: "nextjs-portal { display: none !important; }",
    });
    await page.screenshot({ path: `${output}/${name}.png` });
    await indicator.evaluate((node) => node.remove());
    actions.push({ name, path: new URL(page.url()).pathname, errors: [...errors] });
  };

  await page.goto(new URL("/demo", origin).href);
  await page.waitForLoadState("networkidle");
  const daily = page.getByRole("region", { name: "Pengeluaran per hari" });
  await expect(daily.locator("strong")).toHaveText("Rp 84.000");
  await expect(
    page.getByRole("link", { name: /^Oktober sampai hari ini .*Rp 3\.197\.000/ }),
  ).toBeVisible();
  await expect(page.getByRole("slider")).toHaveCount(0);
  await capture("home");
  const search = page.getByRole("searchbox");
  await search.fill("maple market");
  await expect(page.getByRole("status")).toContainText("Rp 220.000 dari 2 transaksi");
  await expect(page.locator(".results .option")).toHaveCount(2);
  await expect(page).toHaveURL(new URL("/demo", origin).href);
  await capture("answer");
  await page.getByRole("button", { name: "Hapus pencarian" }).click();
  await search.fill("terry");
  await expect(page.getByRole("status")).toContainText("1 transaksi, tidak dihitung");
  await expect(page.locator(".results .option")).toContainText("Terry Sample");
  await expect(page.locator(".results .option")).toContainText("Uang masuk");
  await expect(page.locator("[data-month-total]")).toHaveText("Rp 3.197.000");
  await capture("incoming");
  await page.getByRole("button", { name: "Hapus pencarian" }).click();
  const examples = page.getByRole("button", { name: "Contoh pertanyaan" });

  await expect(examples).toHaveAttribute("aria-expanded", "true");
  await expect(daily).toBeVisible();
  await expect(page).toHaveURL(new URL("/demo", origin).href);
  for (const [prompt, answer] of [
    ["Paling banyak untuk apa?", "Tempat tinggal · Rp 2.400.000"],
    ["Hari termahal?", "2 Okt · Rp 2.400.000"],
    ["Ada pengembalian dana?", "Rp 15.000 dikembalikan"],
    ["Bagaimana 7 hari terakhir?", "Tidak ada transaksi pembanding"],
    ["Kemarin habis berapa?", "23 Okt · Rp 235.000"],
    ["Bulan ini lebih boros?", "Rp 3.197.000"],
  ]) {
    await page.getByRole("button", { name: prompt, exact: true }).click();
    await expect(page.getByRole("status")).toContainText(answer);
    await expect(page.getByText("Kirim ke DeepSeek")).toHaveCount(0);
    await expect(page.getByRole("button", { name: prompt, exact: true })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(page.getByRole("button", { name: "Hari termahal?" })).toBeVisible();
    await expect(search).toHaveValue("");
    if (prompt === "Kemarin habis berapa?") await capture("expanded");
  }
  await page.keyboard.press("Escape");
  await expect(page.getByRole("status")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Bulan ini lebih boros?" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(examples).toBeFocused();
  await expect(examples).toHaveAttribute("aria-expanded", "false");
  await page.goto(new URL("/demo?section=ask", origin).href, { waitUntil: "networkidle" });
  const month = page.getByRole("button", { name: "Bulan ini lebih boros?" });
  await month.focus();
  await page.keyboard.press("Enter");
  await expect(month).toBeFocused();
  await expect(page.locator(".reply[role=status]")).toContainText("Rp 3.197.000");
  await capture("dropdown");
  await page.keyboard.press("Space");
  await expect(month).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".reply[role=status]")).toHaveCount(0);
  await page.goto(new URL("/demo?group=food&q=nasi", origin).href, { waitUntil: "networkidle" });
  await expect(search).toHaveValue("nasi");
  await page.locator("[data-transaction]").click();
  const panel = page.getByRole("dialog", { name: "Penerima" });
  await expect(panel.getByRole("heading", { name: "Nasi Blossom" })).toBeVisible();
  await expect(page).toHaveURL(/demo\/payee\?/);
  assert.equal(new URL(page.url()).searchParams.get("q"), "nasi");
  const category = panel.locator('[aria-controls="category-choices"]');
  const chip = (name) => panel.getByRole("button", { name, exact: true });
  await expect(category).toContainText("Makan & minum");
  await category.click();
  await chip("Rekening sendiri").click();
  await expect(panel.getByRole("status")).toContainText("transaksi lama dan baru");
  assert.equal(await page.evaluate(() => sessionStorage.getItem("fud.demo.v1")), null);
  await capture("correction");
  await panel.getByRole("button", { name: "Simpan", exact: true }).click();
  await expect(category).toContainText("Rekening sendiri · tidak dihitung");
  await panel.getByRole("button", { name: "Batalkan koreksi" }).click();
  await expect(category).toContainText("Makan & minum");
  await category.click();
  await chip("Rekening sendiri").click();
  await panel.getByRole("button", { name: "Simpan", exact: true }).click();
  await expect(category).toContainText("Rekening sendiri · tidak dihitung");
  await page.reload({ waitUntil: "networkidle" });
  await expect(category).toContainText("Rekening sendiri · tidak dihitung");
  await category.click();
  await chip("Tebakan Fud").click();
  await panel.getByRole("button", { name: "Simpan", exact: true }).click();
  await expect(category).not.toContainText("tidak dihitung");
  await page.goto(new URL("/demo/payee?name=MY%20SAMPLE%20SAVINGS", origin).href, {
    waitUntil: "networkidle",
  });
  await category.click();
  await chip("Tebakan Fud").click();
  await panel.getByRole("button", { name: "Simpan", exact: true }).click();
  await expect(category).not.toContainText("tidak dihitung");
  await page.goto(new URL("/demo", origin).href, { waitUntil: "networkidle" });
  await expect(page.locator("[data-month-total]")).toHaveText("Rp 4.197.000");
  const own = page.getByRole("button", { name: "Rekening sendiri", exact: true });
  await expect(own).toBeVisible();
  await capture("transfer-check");
  await own.click();
  await expect(page.locator("[data-month-total]")).toHaveText("Rp 3.197.000");
  await page.getByRole("button", { name: "Batalkan koreksi" }).click();
  await expect(page.locator("[data-month-total]")).toHaveText("Rp 4.197.000");
  await own.click();
  await page.reload({ waitUntil: "networkidle" });
  await expect(own).toHaveCount(0);
  await expect(page.locator("[data-month-total]")).toHaveText("Rp 3.197.000");
  await page.goto(new URL("/demo/settings", origin).href);
  await page.waitForLoadState("networkidle");
  const theme = (name) => page.getByRole("radio", { name, exact: true });
  const surface = page.locator("html");
  await expect(theme("Sistem")).toBeChecked();
  await theme("Gelap").check();
  await expect(surface).toHaveCSS("background-color", "rgb(28, 24, 23)");
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(theme("Gelap")).toBeChecked();
  await capture("dark-settings");
  await page.emulateMedia({ colorScheme: "dark" });
  await theme("Terang").check();
  await expect(surface).toHaveCSS("background-color", "rgb(255, 249, 235)");
  await theme("Sistem").check();
  await expect(surface).toHaveCSS("background-color", "rgb(28, 24, 23)");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(surface).toHaveCSS("background-color", "rgb(255, 249, 235)");
  await page.getByRole("button", { name: "Coba pengenalan", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Mulai dengan Fud" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Pengaturan", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Mulai dengan Fud" })).toHaveCount(0);
  await page.goForward();
  await expect(page.getByRole("heading", { name: "Mulai dengan Fud" })).toBeVisible();
  await page.locator('img[src="/mascot-welcome-v1.png"]').evaluate((img) => img.decode());
  await capture("onboarding-forward");

  await page.goto(new URL("/demo/settings", origin).href);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Atur ulang demo", exact: true }).click();
  assert.equal(await page.evaluate(() => sessionStorage.getItem("fud.demo.v1")), null);
  await context.close();

  const desktop = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    timezoneId: "Asia/Jakarta",
    reducedMotion: "reduce",
  });
  desktop.on("pageerror", (error) => errors.push(error.message));
  desktop.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  desktop.on("request", (request) => {
    assert.ok(!new URL(request.url()).pathname.startsWith("/api/fud"), "Demo privacy");
  });
  await desktop.goto(new URL("/demo", origin).href, { waitUntil: "networkidle" });
  const entries = desktop.locator("[data-transaction]");
  const first = desktop.locator(".results .option").first();
  await expect(entries).toHaveCount(4);
  const field = desktop.getByRole("searchbox");
  await field.fill("maple market");
  await expect(desktop.locator(".results .option")).toHaveCount(2);
  await first.click();
  const drawer = desktop.getByRole("dialog", { name: "Penerima" });
  const close = drawer.getByRole("button", { name: "Kembali" });
  await expect(drawer.getByRole("region", { name: "Transaksi yang dipilih" })).toBeVisible();
  await expect(close).toBeFocused();
  await desktop.keyboard.press("Shift+Tab");
  await expect(
    drawer.getByRole("button", { name: "Tampilkan pembayaran sebelumnya" }),
  ).toBeFocused();
  await desktop.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await desktop.keyboard.press("Escape");
  await expect(first).toBeFocused();
  await desktop.setViewportSize({ width: 390, height: 844 });
  await expect(desktop.getByRole("status")).toContainText("Rp 220.000 dari 2 transaksi");
  await desktop.getByRole("button", { name: "Hapus pencarian" }).click();
  await desktop.keyboard.press("Escape");
  const follow = (name) => desktop.getByRole("link", { name, exact: true }).click();
  await follow("Riwayat lengkap");
  await field.fill("nasi");
  await expect(entries).toHaveCount(1);
  await desktop.getByRole("button", { name: "Hapus filter" }).click();
  await expect(field).toHaveValue("");
  await desktop.setViewportSize({ width: 1440, height: 900 });
  await follow("Beranda Fud");
  await desktop.getByRole("link", { name: /^Oktober sampai hari ini .*Rp 3\.197\.000/ }).click();
  const chart = desktop.getByRole("slider").locator("svg");
  await expect(chart).toBeVisible();
  await desktop.getByRole("button", { name: /^Belanja dapur/ }).click();
  await desktop.getByRole("link", { name: /^Maple Market/ }).click();
  await expect(drawer).toBeVisible();
  await desktop.goBack();
  await expect(chart).toBeVisible();
  await follow("Pembayaran rutin");
  await expect(desktop.getByText("Lantern House Rent", { exact: true })).toBeVisible();
  await desktop.goBack();
  await follow("Tren bulanan");
  await expect(desktop.getByText("Pengeluaran tiap bulan", { exact: true })).toBeVisible();
  await follow("Pengaturan");
  await expect(desktop.getByRole("heading", { name: "Pengaturan" })).toBeVisible();
  assert.deepEqual(errors, [], "Completed demo interactions without browser errors");
  await writeFile(`${output}/interactions.json`, JSON.stringify(actions, null, 2) + "\n");
  console.log(
    "Verified desktop and mobile navigation, resizing, focus, answers, filters, reports, preferences and reset.",
  );
  await desktop.close();
} finally {
  await browser.close();
}
