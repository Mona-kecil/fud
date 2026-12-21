import { chromium } from "playwright-core"

const base = process.env.BASE ?? "http://127.0.0.1:8787"
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome-stable", headless: true, args: ["--no-sandbox"] })
const say = (label, value) => console.log(`${label}: ${value}`)
const assert = (ok, label) => { say(ok ? "PASS" : "FAIL", label); if (!ok) process.exitCode = 1 }
const post = (owner, amount) => fetch(base + "/api/payments", {
  method: "POST", headers: { "x-owner": owner, "content-type": "application/json" },
  body: JSON.stringify({ counterparty: "seed", amount })
})
const summaryOf = async (owner) => (await fetch(base + "/api/summary", { headers: { "x-owner": owner } })).json()
const summaryText = (page) => page.textContent("[data-testid=summary]")

const gateApi = async (page) => {
  const gate = { answered: false, held: 0, release: () => {} }
  const open = new Promise((resolve) => { gate.release = resolve })
  await page.route("**/api/summary", async (route) => { gate.held++; await open; gate.answered = true; await route.continue() })
  return gate
}
const watchFor = (page, needle) => page.addInitScript((needle) => {
  window.__saw = false
  const check = () => { if (document.body && document.body.innerText.includes(needle)) window.__saw = true }
  new MutationObserver(check).observe(document, { subtree: true, childList: true, characterData: true })
  setInterval(check, 5)
}, needle)

const newContext = async (cookie) => {
  const context = await browser.newContext()
  if (cookie) await context.addCookies([{ name: "owner", value: cookie, url: base }])
  return context
}

await post("alice", 5000)
await post("bob", 2000)

console.log("\n== A. first load as alice: placeholders, then data")
{
  const context = await newContext("alice")
  const page = await context.newPage()
  const requests = []
  page.on("request", (r) => requests.push(new URL(r.url()).pathname))
  const gate = await gateApi(page)
  await page.goto(base + "/", { waitUntil: "commit" })
  await page.waitForSelector("nav", { state: "attached" })
  say("shell nav before data", await page.textContent("nav"))
  await page.waitForSelector("main p:text('Loading')")
  assert(!(await page.$("[data-testid=summary]")), "placeholder shown, no data yet (API held)")
  gate.release()
  await page.waitForSelector("[data-testid=summary]")
  say("data", await summaryText(page))
  assert((await summaryText(page)).startsWith("alice "), "alice's data after the API answers")
  assert(!requests.includes("/favicon.ico"), "no /favicon.ico request")
  await page.waitForTimeout(1500) // the saved copy is written about 1 s after data arrives
  say("saved keys", (await page.evaluate(() => Object.keys(localStorage))).join(" "))
  await context.close()
}

console.log("\n== B. reload shows the saved copy before the API answers, then refreshes")
{
  const context = await newContext("alice")
  const page = await context.newPage()
  await page.goto(base + "/", { waitUntil: "networkidle" })
  const first = await summaryText(page)
  say("first open", first)
  await post("alice", 111)
  const gate = await gateApi(page)
  await page.reload({ waitUntil: "commit" })
  await page.waitForSelector("[data-testid=summary]")
  const early = await summaryText(page)
  say("after reload, API held", `${early} | held requests: ${gate.held} | API answered: ${gate.answered}`)
  assert(early === first && !gate.answered, "saved copy shown while the API has not answered")
  gate.release()
  await page.waitForFunction((old) => document.querySelector("[data-testid=summary]")?.textContent !== old, early, { timeout: 5000 })
  say("after API answers", await summaryText(page))
  assert((await summaryText(page)).includes(`spent ${(await summaryOf("alice")).spent}`), "refreshed to live data")
  await context.close()
}

console.log("\n== C. cookie switch alice -> bob never shows alice")
{
  const context = await newContext("alice")
  const page = await context.newPage()
  await watchFor(page, "alice")
  await page.goto(base + "/", { waitUntil: "networkidle" })
  assert(await page.evaluate(() => window.__saw), "control: the watcher does see alice while signed in as alice")
  await context.clearCookies()
  await context.addCookies([{ name: "owner", value: "bob", url: base }])
  await page.evaluate(() => { window.__saw = false })
  const gate = await gateApi(page)
  await page.reload({ waitUntil: "commit" })
  await page.waitForSelector("main")
  await page.waitForTimeout(400)
  say("bob, API held, main text", JSON.stringify(await page.textContent("main")))
  gate.release()
  await page.waitForFunction(() => document.querySelector("[data-testid=summary]")?.textContent?.startsWith("bob "), null, { timeout: 5000 })
  say("bob live", await summaryText(page))
  const sawAlice = await page.evaluate(() => window.__saw)
  assert(!sawAlice, "alice's name never appeared on screen after the switch (cached or live)")
  await page.waitForTimeout(1500) // the saved copy is written about 1 s after data arrives
  say("saved keys", (await page.evaluate(() => Object.keys(localStorage))).join(" "))
  await context.close()
}

console.log("\n== D. desync guard: cookie says bob, API answers as alice")
{
  const context = await newContext("bob")
  const page = await context.newPage()
  await watchFor(page, "alice")
  await page.route("**/api/summary", (route) => route.fulfill({
    status: 200, headers: { "content-type": "application/json", "x-owner": "alice" },
    body: JSON.stringify({ owner: "alice", month: "2026-12", spent: 1, count: 1 })
  }))
  await page.goto(base + "/")
  await page.waitForURL("**/signin")
  assert(true, `sent to sign-in: ${page.url()}`)
  assert(!(await page.evaluate(() => window.__saw)), "alice's data never shown")
  await context.close()
}

console.log("\n== E. no login goes to sign-in")
{
  const context = await newContext(null)
  const page = await context.newPage()
  await page.goto(base + "/")
  await page.waitForURL("**/signin", { timeout: 5000 })
  assert(true, `landed on ${page.url()}`)
  await page.fill("#owner", "alice")
  await page.click("button")
  await page.waitForSelector("[data-testid=summary]")
  say("after sign-in", await summaryText(page))
  await context.close()
}

console.log("\n== F. direct load of /month, client navigation, favicon")
{
  const context = await newContext("alice")
  const page = await context.newPage()
  const bad = []
  const requests = []
  page.on("response", (r) => { if (r.status() >= 400) bad.push(`${r.status()} ${new URL(r.url()).pathname}`) })
  page.on("request", (r) => requests.push(new URL(r.url()).pathname))
  let loads = 0
  page.on("load", () => loads++)
  await page.goto(base + "/month", { waitUntil: "networkidle" })
  say("direct /month h1", await page.textContent("h1"))
  say("summary", await summaryText(page))
  assert((await page.textContent("h1")) === "Month", "direct /month renders the Month page")
  const before = loads
  await page.click("nav a[href='/']")
  await page.waitForFunction(() => location.pathname === "/" && document.querySelector("h1")?.textContent === "Home")
  assert(loads === before, "client navigation to / made no document load")
  await page.click("[data-testid=record]")
  await page.waitForSelector("[role=status]")
  say("button", await page.textContent("[role=status]"))
  assert(requests.includes("/api/payments"), "button POSTs /api/payments over real HTTP")
  assert(!requests.includes("/favicon.ico") && !bad.length, `no favicon.ico request, no 4xx/5xx responses (${bad.join(",") || "none"})`)
  await context.close()
}

console.log("\n== G. offline second open: shell plus saved data")
{
  const context = await newContext("alice")
  const page = await context.newPage()
  await page.goto(base + "/", { waitUntil: "networkidle" })
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.reload({ waitUntil: "networkidle" })
  say("controlled by service worker", await page.evaluate(() => !!navigator.serviceWorker.controller))
  const online = await summaryText(page)
  say("online", online)
  await context.setOffline(true)
  await page.reload({ waitUntil: "domcontentloaded" })
  await page.waitForSelector("[data-testid=summary]", { timeout: 8000 })
  say("offline reload", `${await summaryText(page)} | nav: ${await page.textContent("nav")} | notice: ${await page.textContent("[data-testid=stale]").catch(() => "(none)")}`)
  assert((await summaryText(page)) === online, "offline: shell and the saved data show")
  await page.goto(base + "/month", { waitUntil: "domcontentloaded" })
  await page.waitForSelector("[data-testid=summary]", { timeout: 8000 })
  say("offline direct /month", `${await page.textContent("h1")} | ${await summaryText(page)}`)
  await context.close()
}

await browser.close()
