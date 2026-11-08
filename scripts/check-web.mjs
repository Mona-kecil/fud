import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

const origin = process.argv[2] ?? "http://localhost:3100";
const output = resolve(process.argv[3] ?? ".verify/svelte-migration/current");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
const results = [];
try {
  for (const [device, viewport] of [
    ["mobile", { width: 430, height: 932 }],
    ["desktop", { width: 1440, height: 900 }],
  ]) {
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      isMobile: device === "mobile",
      hasTouch: device === "mobile",
      timezoneId: "Asia/Jakarta",
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    const errors = [];
    const privateRequests = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/fud"))
        privateRequests.push(new URL(request.url()).pathname);
    });
    for (const [name, path, content] of [
      ["month", "/demo", "3.197.000"],
      ["daily", "/demo?section=daily", "Harian"],
      ["groups", "/demo?section=categories", "Kategori"],
      ["repeating", "/demo?section=repeating", device === "mobile" ? "Rutin" : "Pembayaran rutin"],
      ["trends", "/demo/trends", "Pengeluaran tiap bulan"],
      ["emails", "/demo/emails", device === "mobile" ? "Pengaturan" : "Sample receipt"],
      ["settings", "/demo/settings", "Batas pembayaran besar"],
      ["payee", "/demo/payee?name=MAPLE%20MARKET&month=2026-10", "Maple Market"],
    ]) {
      const response = await page.goto(new URL(path, origin).href);
      await page.waitForLoadState("networkidle");
      assert.equal(response.status(), 200, `${device} ${name} HTTP status`);
      await page.getByText(content, { exact: false }).filter({ visible: true }).first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert.deepEqual(errors, [], `${device} ${name} browser errors`);
      assert.deepEqual(privateRequests, [], "The demo must not fetch a private API");
      const proof = await page.evaluate(() => {
        const root = document.querySelector("nextjs-portal")?.shadowRoot;
        if (
          root?.querySelector(
            '[data-nextjs-dialog],[data-error="true"],[data-issues-count]:not([data-issues-count="0"])',
          )
        )
          throw new Error("The Next development overlay reports an error");
        return {
          text: document.body.innerText.replace(/\s+/g, " ").trim(),
          headings: [...document.querySelectorAll("h1,h2,h3")].map((node) => node.textContent),
          controls: [...document.querySelectorAll("button,select,input,a")].map((node) => ({
            tag: node.tagName,
            name: node.getAttribute("aria-label") ?? node.textContent?.replace(/\s+/g, " ").trim(),
          })),
        };
      });
      const indicator = await page.addStyleTag({
        content: "nextjs-portal { display: none !important; }",
      });
      await page.screenshot({ path: `${output}/${device}-${name}.png`, fullPage: true });
      await indicator.evaluate((node) => node.remove());
      results.push({ device, path, ...proof });
    }
    await context.close();
  }
  await writeFile(`${output}/screens.json`, JSON.stringify(results, null, 2) + "\n");
  console.log(
    `Verified ${results.length} demo screens without private API calls or browser errors.`,
  );
} finally {
  await browser.close();
}
