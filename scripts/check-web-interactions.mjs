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

  await page.goto(new URL("/demo?group=ungrouped&q=nasi", origin).href);
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("searchbox", { name: "Cari transaksi" })).toHaveValue("nasi");
  await expect(page.getByRole("combobox", { name: "Kategori transaksi" })).toHaveValue("ungrouped");
  await page
    .getByRole("link", { name: /^Nasi Blossom/ })
    .or(page.getByRole("button", { name: /^Nasi Blossom/ }))
    .click();
  await expect(page.getByRole("heading", { name: "Nasi Blossom", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/demo\/payee\?/);
  assert.equal(new URL(page.url()).searchParams.get("q"), "nasi");
  const payeeUrl = page.url();
  const edit = page.getByRole("button", { name: "Ubah", exact: true });
  await edit.click();
  const dialog = page.getByRole("dialog", { name: "Nasi Blossom", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Nasi Blossom" })).toBeFocused();
  await capture("group-sheet");
  const choices = dialog.getByRole("button");
  await choices.last().focus();
  await page.keyboard.press("Tab");
  await expect(choices.first()).toBeFocused();
  await page.goBack();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(payeeUrl);
  await expect(edit).toBeFocused();

  await edit.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Makan & minum", exact: true }).click();
  await expect(dialog).toBeHidden();
  const storedGroup = await page.evaluate(() => {
    const edits = JSON.parse(sessionStorage.getItem("fud.demo.v1") ?? "{}");
    return edits.groups?.find(([name]) => name === "NASI BLOSSOM")?.[1];
  });
  assert.equal(storedGroup, "food", "The confirmed Group is persisted in the demo");
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { name: "Nasi Blossom", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Pilih Makan & minum", exact: true })).toHaveCount(
    0,
  );
  await capture("group-confirmed");

  await page.goto(new URL("/demo?section=categories", origin).href);
  await page.waitForLoadState("networkidle");
  const blocks = page.getByRole("radio", { name: "Blok", exact: true });
  await blocks.click();
  await expect(blocks).toHaveAttribute("aria-checked", "true");
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(blocks).toHaveAttribute("aria-checked", "true");
  assert.equal(await page.evaluate(() => localStorage.getItem("demo.nota.view")), "blocks");
  await capture("groups-persisted");

  await page.goto(new URL("/demo/settings", origin).href);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Coba pengenalan", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Atur Fud untukmu" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Pengaturan", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Atur Fud untukmu" })).toHaveCount(0);
  await page.goForward();
  await expect(page.getByRole("heading", { name: "Atur Fud untukmu" })).toBeVisible();
  await capture("onboarding-forward");

  await page.goto(new URL("/demo/settings", origin).href);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Atur ulang demo", exact: true }).click();
  assert.equal(await page.evaluate(() => sessionStorage.getItem("fud.demo.v1")), null);
  assert.deepEqual(errors, [], "Completed demo interactions without browser errors");
  await writeFile(`${output}/interactions.json`, JSON.stringify(actions, null, 2) + "\n");
  console.log(
    "Verified Group focus, history, persistence, view preference, onboarding, and reset.",
  );
  await context.close();
} finally {
  await browser.close();
}
