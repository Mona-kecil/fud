import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";

const origin = process.argv[2] ?? "http://localhost:3100";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  page.on("request", (request) => {
    assert.ok(!new URL(request.url()).pathname.startsWith("/api/fud"), "Demo privacy");
  });
  await page.goto(new URL("/demo?group=ungrouped&q=nasi", origin).href);
  const transaction = page.getByRole("link", { name: /^Nasi Blossom/ });
  await expect(transaction).toHaveCount(1);
  await transaction.click();
  await expect(page.getByRole("heading", { name: "Nasi Blossom", exact: true })).toBeVisible();
  const url = new URL(page.url());
  assert.equal(url.pathname, "/demo/payee");
  assert.equal(url.searchParams.get("q"), "nasi");
  assert.equal(url.searchParams.get("group"), "ungrouped");
  console.log("Verified transaction navigation with JavaScript disabled.");
  await context.close();
} finally {
  await browser.close();
}
