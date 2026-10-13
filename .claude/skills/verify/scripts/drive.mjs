#!/usr/bin/env node
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { WorkOS } from "@workos-inc/node";
import { join } from "node:path";
import {
  browser,
  assertClientHealthy,
  capture as captureEvidence,
  check,
  context,
  credentials,
  event,
  json,
  load,
  label,
  main,
  monthLabel,
  names,
  setOwner,
  shiftMonth,
  scrub,
  table,
  today,
} from "../lib/runtime.mjs";

await main(async () => {
  const state = await load(process.argv[2]);
  const feature = process.argv[3] ?? "all";
  check(
    [
      "all",
      "signed-out",
      "month",
      "groups-view",
      "trends",
      "payee",
      "group-suggestion",
      "big-payments",
      "emails",
      "desktop",
      "not-found",
    ].includes(feature),
    "Unknown feature.",
  );
  check(today() === state.seed.today, "Jakarta date changed. Launch a new run.");
  const env = await credentials();
  const chrome = await browser(state);
  let stage = "signed-out";
  const contexts = [];
  const result = {
    at: new Date().toISOString(),
    feature,
    appUrl: state.appUrl,
    backendUrl: state.backendUrl,
    signedOut: [],
    assertions: [],
    clientErrors: [],
    consoleNoise: [],
    iconRequests: [],
  };
  const waitForLoaded = async (page) => {
    const signedOut = page.getByRole("link", { name: /Continue with Google/ });
    if (!(await signedOut.isVisible())) {
      const route = new URL(page.url());
      if (route.pathname === "/") {
        await page
          .getByRole("heading", {
            name: monthLabel(route.searchParams.get("month") ?? state.seed.month),
            exact: true,
            includeHidden: true,
          })
          .waitFor();
        // The heading changes before the query returns. This region includes the empty state.
        await page
          .getByRole("region", { name: "Transactions", exact: true, includeHidden: true })
          .waitFor();
      } else if (route.pathname === "/payee") {
        await page
          .getByRole("region", { name: "Payee Transactions", exact: true, includeHidden: true })
          .waitFor();
      } else if (route.pathname === "/trends") {
        await page
          .getByRole("group", { name: "Months", exact: true, includeHidden: true })
          .or(page.getByText("No Transactions yet.", { exact: true }))
          .waitFor();
      } else if (route.pathname === "/emails") {
        await page.getByRole("heading", { name: "Inbound Emails", exact: true }).waitFor();
        await page.getByText(/^Last email /).waitFor();
      } else check(false, "No loaded-content contract for this route.");
    }
    // Native History changes can paint before Next finishes mounting the new route.
    // Let route requests settle before interacting with controls that hold local state.
    await page.waitForLoadState("networkidle");
    await page
      .getByRole("status", { includeHidden: true })
      .filter({ hasText: /^(Loading|Opening)\b/ })
      .waitFor({ state: "hidden" });
    if (
      new URL(page.url()).pathname === "/payee" &&
      !(await signedOut.isVisible()) &&
      (await page.getByRole("dialog").count()) === 0
    ) {
      // Trial clicks wait for stable geometry without pressing Back. Motion's
      // JavaScript slide is not disabled by Playwright's screenshot animation option.
      await page.getByRole("button", { name: /^(Back|Close Payee)$/ }).click({ trial: true });
    }
  };
  const capture = async (page, ...args) => {
    await waitForLoaded(page);
    await captureEvidence(page, ...args);
  };
  try {
    const anonymous = await context(
      chrome.client,
      state,
      false,
      result.clientErrors,
      result.consoleNoise,
    );
    contexts.push(anonymous);
    await assertClientHealthy(anonymous, stage);
    const recordIcons = (ctx) =>
      ctx.on("request", (request) => {
        const url = new URL(request.url());
        if (url.origin === state.appUrl && ["/icon.svg", "/favicon.ico"].includes(url.pathname))
          result.iconRequests.push({ path: url.pathname });
      });
    recordIcons(anonymous);
    const out = await anonymous.newPage();
    let anonymousBackendConnections = 0;
    out.on("websocket", (socket) => {
      if (new URL(socket.url()).port === new URL(state.backendUrl).port)
        anonymousBackendConnections++;
    });
    for (const route of ["/", "/trends", `/payee?name=${encodeURIComponent(names.history)}`]) {
      const response = await out.goto(state.appUrl + route);
      check(response.status() === 200, "Signed-out route must return HTTP 200.");
      await out.getByRole("link", { name: /Continue with Google/ }).waitFor();
      const body = await out.locator("body").innerText();
      const html = await response.text();
      const privateStrings = [
        ...Object.values(names),
        ...Object.values(names).map(label),
        "3.252.000",
        "3.050.000",
        "202.000",
        "1.500.000",
        "750.000",
        "350.000",
        "450.000",
        "45.000",
        "2.000.000",
        "32.000",
        "137.000",
        "12.000",
        "12,50",
      ];
      check(
        privateStrings.every((value) => !body.includes(value)),
        "Signed-out route exposed fictional data.",
      );
      // Next reflects the caller's Payee key in its Flight route payload without reading the backend.
      const requestedKey = new URL(out.url()).searchParams.get("name");
      check(
        privateStrings
          .filter((value) => value !== requestedKey)
          .every((value) => !html.includes(value)),
        "Signed-out response exposed data beyond the requested route key.",
      );
      check(anonymousBackendConnections === 0, "Signed-out view connected to the local backend.");
      result.signedOut.push({
        url: out.url(),
        status: response.status(),
        continueWithGoogle: true,
        noSeedNamesOrAmounts: true,
        backendConnections: anonymousBackendConnections,
        requestedRouteKeyReflectedInFlight: Boolean(requestedKey && html.includes(requestedKey)),
      });
      await capture(
        out,
        state,
        `signed-out-${route === "/" ? "month" : route === "/trends" ? "trends" : "payee"}`,
        "auth",
        `Open ${route} without session cookie; verify HTTP 200 and no seed data`,
      );
    }
    await assertClientHealthy(anonymous, stage);
    await anonymous.close();
    const ctx = await context(chrome.client, state, true, result.clientErrors, result.consoleNoise);
    contexts.push(ctx);
    recordIcons(ctx);
    const page = await ctx.newPage();
    page.setDefaultTimeout(30_000);
    const backendSockets = [];
    page.on("websocket", (socket) => {
      const url = new URL(socket.url());
      if (url.port === new URL(state.backendUrl).port)
        backendSockets.push(`${url.protocol}//${url.host}${url.pathname}`);
    });
    const month = state.seed.month;
    const home = () => page.goto(`${state.appUrl}/?month=${month}`);
    const transactions = () => page.getByRole("region", { name: "Transactions", exact: true });
    const slip = (page, title) =>
      page.locator("section").filter({
        has: page.getByRole("heading", { name: title, exact: true }),
      });
    const sections = (page) => page.getByRole("navigation", { name: "Sections", exact: true });
    const assertMonth = async (page, expected) => {
      await page.getByRole("heading", { name: monthLabel(expected), exact: true }).waitFor();
      await waitForLoaded(page);
      const route = new URL(page.url());
      check(
        route.pathname === "/" && route.searchParams.get("month") === expected,
        "Month route differs.",
      );
    };
    const openMonth = async () => {
      await home();
      await page.getByText(/^Spent so far in /).waitFor({ timeout: 60_000 });
      await transactions()
        .getByRole("button", { name: new RegExp(names.history, "i") })
        .first()
        .waitFor();
    };
    stage = "month";
    await assertClientHealthy(ctx, stage);
    await openMonth();
    if (process.env.VERIFY_CLIENT_ERROR_PROBE === "1") {
      const error = page.waitForEvent("pageerror");
      await page.evaluate(() =>
        setTimeout(() => {
          throw new Error("verify-probe");
        }),
      );
      await error;
      await assertClientHealthy(ctx, stage);
    }
    const sealed = (await ctx.cookies()).find((cookie) => cookie.name === "wos-session")?.value;
    check(sealed, "Sealed AuthKit cookie is missing.");
    const session = await new WorkOS(env.WORKOS_API_KEY, {
      clientId: env.WORKOS_CLIENT_ID,
    }).userManagement
      .loadSealedSession({ sessionData: sealed, cookiePassword: env.WORKOS_COOKIE_PASSWORD })
      .authenticate();
    check(
      session.authenticated && session.user.id === env.VERIFY_WORKOS_USER_ID,
      "Sealed session JWT failed the SDK check.",
    );
    const backend = new ConvexHttpClient(state.backendUrl);
    backend.setAuth(session.accessToken);
    const query = (name, args) => backend.query(makeFunctionReference(name), args);
    const monthData = await query("spending:month", {
      month,
      throughDay: Number(state.seed.today.slice(8)),
    });
    check(
      monthData &&
        monthData.spentMinor === state.seed.expected.spentMinor &&
        monthData.everydayMinor === state.seed.expected.everydayMinor &&
        monthData.bigMinor === state.seed.expected.bigMinor,
      "Real Month totals differ from the seed expectation.",
    );
    check(backendSockets.length > 0, "No browser connection to this run backend.");
    result.authenticated = {
      backendUrl: state.backendUrl,
      backendSockets,
      sealedCookieName: "wos-session",
      jwtCheckedByPublicQueries: true,
      monthTotals: {
        spentMinor: monthData.spentMinor,
        everydayMinor: monthData.everydayMinor,
        bigMinor: monthData.bigMinor,
      },
    };
    await event(state, "month", "Open signed-in Month screen", {
      url: page.url(),
      backendUrl: state.backendUrl,
      totals: result.authenticated.monthTotals,
    });
    if (feature === "all" || feature === "month") {
      const total = page.locator("section").filter({ has: page.getByText(/^Spent so far in /) });
      const totalsText = (await total.innerText()).replace(/\s+/g, " ");
      for (const row of [
        "Everyday Rp 202.000",
        "Big Payments Rp 3.050.000",
        `Spent so far in ${monthLabel(month).replace(/ \d{4}$/, "")} Rp 3.252.000`,
      ])
        check(
          totalsText.toLowerCase().includes(row.toLowerCase()),
          `Totals slip must show ${row}.`,
        );
      const day = new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        timeZone: "Asia/Jakarta",
      }).format(new Date(`${state.seed.today}T00:00:00+07:00`));
      const gap = monthData.everydayMinor - monthData.normalMinor;
      const amount = `Rp ${new Intl.NumberFormat("id-ID").format(Math.abs(gap) / 100)}`;
      const lead = `Everyday runs ${amount} ${gap > 0 ? "above" : "under"} usual by ${day}.`;
      await page.getByText(lead, { exact: true }).waitFor();
      await page.getByRole("heading", { name: "Pace", exact: true }).waitFor();
      result.month = { lead, totals: result.authenticated.monthTotals };
      await capture(
        page,
        state,
        "month",
        "month",
        "Open current month; verify Spent = Everyday + Big Payments and seed rows",
      );
      check(
        (await transactions()
          .getByRole("button", { name: /Demo Station → Paper Garden/ })
          .count()) === 1,
        "Grab Trip label is absent.",
      );
      check(
        (await transactions()
          .getByRole("button", { name: new RegExp(names.foreign, "i") })
          .count()) === 1,
        "Foreign currency row is absent.",
      );
      const groups = slip(page, "Groups");
      await groups.getByRole("button", { name: /^Groceries/ }).click();
      await transactions().getByText("Showing", { exact: false }).waitFor();
      check(
        (await transactions().getByRole("button").filter({ hasNotText: "Show all" }).count()) === 2,
        "Groceries filter must show one debit and one refund.",
      );
      await transactions().scrollIntoViewIfNeeded();
      await capture(
        page,
        state,
        "month-groceries",
        "month",
        "Filter Groceries; only its debit and refund remain",
      );
      await transactions().getByRole("button", { name: "Show all", exact: true }).click();
      await page.getByRole("button", { name: "Previous month", exact: true }).click();
      await assertMonth(page, shiftMonth(month, -1));
      await capture(
        page,
        state,
        "month-previous",
        "month",
        "Choose Previous month; route and heading change",
      );
      await page.getByRole("button", { name: "Next month", exact: true }).click();
      await assertMonth(page, month);
      check(
        await page.getByRole("button", { name: "Next month", exact: true }).isDisabled(),
        "Next month must stop at the current month.",
      );
      await transactions()
        .getByRole("button", { name: new RegExp(names.history, "i") })
        .first()
        .click();
      await page.getByRole("heading", { name: label(names.history), exact: true }).waitFor();
      await waitForLoaded(page);
      check(
        new URL(page.url()).searchParams.get("name") === names.history,
        "Month Transaction must open its Payee route.",
      );
      await event(state, "month", "Open Lantern Market from a Transaction row", {
        url: page.url(),
        name: names.history,
      });
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await assertMonth(page, month);
      result.assertions.push(
        "Month lead and totals, Pace, Grab Trip label, foreign currency, Groceries filter, previous/next navigation, Transaction Payee route",
      );
    }
    await assertClientHealthy(ctx, stage);
    if (feature === "all" || feature === "groups-view") {
      stage = "groups-view";
      await assertClientHealthy(ctx, stage);
      await openMonth();
      const switcher = page.getByRole("radiogroup", { name: "Show Groups as", exact: true });
      const radio = (name) => switcher.getByRole("radio", { name, exact: true });
      check((await radio("Usual").getAttribute("aria-checked")) === "true", "Start with Usual.");
      await radio("Blocks").click();
      check(
        (await radio("Blocks").getAttribute("aria-checked")) === "true",
        "Blocks must be checked.",
      );
      await slip(page, "Groups")
        .getByRole("button", { name: /^Shopping,/ })
        .waitFor();
      await slip(page, "Groups").scrollIntoViewIfNeeded();
      await capture(
        page,
        state,
        "groups-blocks",
        stage,
        "Choose Blocks; Groups become sized tiles",
      );
      const localStorageView = await page.evaluate(() => localStorage.getItem("nota.view"));
      const cookieView = (await ctx.cookies(state.appUrl)).find(
        ({ name }) => name === "nota.view",
      )?.value;
      check(
        localStorageView === "blocks" && cookieView === "blocks",
        "Both stores must hold blocks.",
      );
      const response = await page.reload();
      check(response.status() === 200, "Groups reload must return 200.");
      // The Owner gate renders before live data. Read its server-provided Dashboard prop
      // in the Flight HTML, then check the first loaded Groups control after reload.
      const html = (await response.text()).replaceAll('\\"', '"');
      check(html.includes('"initialView":"blocks"'), "Server HTML must carry initialView blocks.");
      await waitForLoaded(page);
      check(
        (await radio("Blocks").getAttribute("aria-checked")) === "true",
        "Blocks must survive reload.",
      );
      check(
        (await page.evaluate(() => localStorage.getItem("nota.view"))) === "blocks",
        "Reload must retain localStorage.",
      );
      await slip(page, "Groups").scrollIntoViewIfNeeded();
      await capture(
        page,
        state,
        "groups-blocks-reloaded",
        stage,
        "Reload; server Flight prop and first loaded radio keep Blocks",
      );
      await radio("Usual").click();
      check((await radio("Usual").getAttribute("aria-checked")) === "true", "Restore Usual.");
      check(
        (await page.evaluate(() => localStorage.getItem("nota.view"))) === "tally",
        "Restore tally in localStorage.",
      );
      check(
        (await ctx.cookies(state.appUrl)).find(({ name }) => name === "nota.view")?.value ===
          "tally",
        "Restore tally cookie.",
      );
      result.groupsView = {
        localStorageView,
        cookieView,
        serverInitialView: "blocks",
        checkedAfterReload: "Blocks",
        method:
          "Reload response Flight HTML contains Dashboard initialView blocks; radio checked at first loaded Groups",
        restored: "tally",
      };
      await event(state, stage, "Read saved Groups view and restore Usual", result.groupsView);
      result.assertions.push(
        "Blocks capture, reload, server HTML, localStorage, cookie, restored Usual",
      );
      await assertClientHealthy(ctx, stage);
    }
    if (feature === "all" || feature === "big-payments") {
      stage = "big-payments";
      await assertClientHealthy(ctx, stage);
      await openMonth();
      const big = slip(page, "Big Payments");
      await big.scrollIntoViewIfNeeded();
      check(
        (await big.getByRole("button").count()) === 4,
        "Big payments must contain four seed rows.",
      );
      check(
        (await big.innerText()).replace(/\s+/g, " ").includes("Rp 3.050.000"),
        "Big payments slip must total Rp 3.050.000.",
      );
      for (const name of [names.rent, names.education, names.travel, names.big])
        check(
          (await big.getByRole("button", { name: new RegExp(name, "i") }).count()) === 1,
          "A Big Payment is missing.",
        );
      await capture(
        page,
        state,
        "big-payments",
        "big-payments",
        "Inspect Big payments: Rent, Education, Travel, and Rp 800,000 or more",
      );
      const payees = [];
      for (const [key, rupiah] of [
        [names.rent, "750.000"],
        [names.education, "350.000"],
        [names.travel, "450.000"],
        [names.big, "1.500.000"],
      ]) {
        await openMonth();
        const row = big.getByRole("button", { name: new RegExp(key, "i") });
        check(
          (await row.innerText()).replace(/\s+/g, " ").includes(`Rp ${rupiah}`),
          "Big Payment row amount differs.",
        );
        await row.click();
        await page.getByRole("heading", { name: label(key), exact: true }).waitFor();
        await waitForLoaded(page);
        const route = new URL(page.url());
        check(
          route.pathname === "/payee" &&
            route.searchParams.get("name") === key &&
            route.searchParams.get("month") === month,
          "Big Payment has the wrong Payee route.",
        );
        payees.push({ name: key, month, amount: `Rp ${rupiah}` });
        await event(state, stage, "Open Big Payment row's Payee", { name: key, url: page.url() });
      }
      await capture(
        page,
        state,
        "big-payment-payee",
        stage,
        "Open MARBLE DESK from Big Payments; Payee appears",
      );
      result.bigPayments = payees;
      result.assertions.push("Four Big Payments and their Payee link");
      await assertClientHealthy(ctx, stage);
    }
    if (feature === "all" || feature === "trends") {
      stage = "trends";
      await assertClientHealthy(ctx, stage);
      await openMonth();
      await sections(page).getByRole("link", { name: "Trends", exact: true }).click();
      await waitForLoaded(page);
      const data = await query("spending:trends", { today: state.seed.today });
      const usual = data.groups.find((group) => group.group === "groceries")?.usualMinor;
      check(
        data.months.length === 12 && usual === state.seed.expected.groceriesUsualMinor,
        "Trends same-day median differs.",
      );
      const lead = page.locator("p").filter({ hasText: /^Shopping has/ });
      await lead.waitFor();
      const leadText = (await lead.innerText()).replace(/\s+/g, " ");
      check(
        /^Shopping has Rp 1\.500\.000 by .+\.$/.test(leadText),
        "Trends must lead with Shopping above its zero usual.",
      );
      const bars = page.getByRole("group", { name: "Months", exact: true });
      check(
        (await bars.getByRole("button").count()) === 12,
        "Months must have twelve bar buttons.",
      );
      const monthsSlip = slip(page, "Spent each month");
      const readout = monthsSlip.locator('[aria-live="polite"]');
      const before = await readout.innerText();
      check(
        before.includes(monthLabel(month)) && before.includes("3.252.000"),
        "Readout must start at current month.",
      );
      const partial =
        Number(state.seed.today.slice(8)) <
        new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate();
      const against = slip(page, "Groups against usual");
      const groceries = against.getByRole("button", { name: /^Groceries/ });
      await groceries.getByText(partial ? /^Usual by / : /^Usual /).waitFor();
      const usualDay = new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        timeZone: "Asia/Jakarta",
      }).format(new Date(`${state.seed.today}T00:00:00+07:00`));
      const usualText = `${partial ? `Usual by ${usualDay}` : "Usual"} Rp ${new Intl.NumberFormat("id-ID").format(state.seed.expected.groceriesUsualMinor / 100)}`;
      check(
        (await groceries.innerText()).replace(/\s+/g, " ").includes(usualText),
        `Groceries must show ${usualText}.`,
      );
      await capture(
        page,
        state,
        "trends-usual",
        stage,
        "Open Trends; lead, twelve bars and Groups against usual",
      );
      await groceries.scrollIntoViewIfNeeded();
      await capture(
        page,
        state,
        "trends-against-usual",
        stage,
        "Scroll to Groceries; Usual by today's date and the seeded median",
      );
      const previous = shiftMonth(month, -1);
      const past = bars.getByRole("button", { name: new RegExp(`^${monthLabel(previous)}:`) });
      await past.click();
      await readout.getByText(monthLabel(previous), { exact: true }).waitFor();
      const pickedMinor = data.months.find(({ month }) => month === previous).spentMinor;
      const pickedAmount = `Rp ${new Intl.NumberFormat("id-ID").format(pickedMinor / 100)}`;
      try {
        await readout.getByText(pickedAmount, { exact: true }).waitFor();
      } catch {
        check(
          false,
          `Selected month must settle at ${pickedAmount}. Readout: ${(await readout.innerText()).replace(/\s+/g, " ")}`,
        );
      }
      const after = await readout.innerText();
      check(
        after !== before && (await past.getAttribute("aria-pressed")) === "true",
        "Picking a month must change the readout and pressed bar.",
      );
      await capture(
        page,
        state,
        "trends-picked",
        stage,
        "Pick the previous month; readout and pressed bar change",
      );
      await monthsSlip
        .getByRole("button", {
          name: `Open ${monthLabel(previous).replace(/ \d{4}$/, "")}`,
          exact: true,
        })
        .click();
      await assertMonth(page, previous);
      await event(state, stage, "Open picked month from readout", {
        url: page.url(),
        expectedMonth: previous,
      });
      await page.goto(`${state.appUrl}/trends?month=${month}`);
      await capture(page, state, "trends-direct", stage, "Open signed-in Trends route");
      await sections(page).getByRole("link", { name: "Month", exact: true }).click();
      await assertMonth(page, month);
      await event(state, stage, "Return through Sections Month link", {
        url: page.url(),
        expectedMonth: month,
      });
      result.trends = {
        months: 12,
        lead: leadText,
        readoutBefore: before,
        readoutAfter: after,
        usualLabel: partial ? "Usual by" : "Usual",
        groceriesUsualMinor: usual,
        priorMonths: 6,
        lateMonthPaymentMinor: 90000000,
        sameDayComparison: true,
      };
      result.assertions.push(
        "Trends lead, twelve bar buttons, picking readout, same-day Usual, Open month, direct route, Month link",
      );
      await assertClientHealthy(ctx, stage);
    }
    if (feature === "all" || feature === "payee") {
      stage = "payee";
      await assertClientHealthy(ctx, stage);
      await openMonth();
      await transactions()
        .getByRole("button", { name: new RegExp(names.history, "i") })
        .first()
        .click();
      await page.getByRole("heading", { name: label(names.history), exact: true }).waitFor();
      await waitForLoaded(page);
      const region = page.getByRole("region", { name: "Payee Transactions", exact: true });
      check(
        (await region.getByRole("heading", { level: 2 }).count()) === 3,
        "Payee must start with three Transaction months.",
      );
      await page.getByRole("button", { name: "Show earlier payments", exact: true }).waitFor();
      await region.scrollIntoViewIfNeeded();
      await capture(
        page,
        state,
        "payee-before",
        "payee",
        "Open LANTERN MARKET from Month Transactions; exactly three newest Transaction months",
      );
      await page.getByRole("button", { name: "Show earlier payments", exact: true }).click();
      await region.getByRole("heading", { level: 2 }).nth(8).waitFor();
      check(
        (await region.getByRole("heading", { level: 2 }).count()) === 9,
        "Reveal must add six Transaction months.",
      );
      // The app moves focus in an effect after the new months render, so poll for it.
      const revealed = await region
        .getByRole("heading", { name: new RegExp(`^${monthLabel(shiftMonth(month, -3))}`) })
        .elementHandle();
      check(
        await page
          .waitForFunction((element) => element === document.activeElement, revealed, {
            timeout: 5_000,
          })
          .then(
            () => true,
            () => false,
          ),
        "First revealed month must receive focus.",
      );
      await region
        .getByRole("heading", { name: new RegExp(`^${monthLabel(shiftMonth(month, -3))}`) })
        .evaluate((heading) => heading.scrollIntoView({ block: "center", behavior: "instant" }));
      await capture(
        page,
        state,
        "payee-after",
        "payee",
        "Press Show earlier payments; nine months appear and first new heading receives focus",
      );
      await region
        .getByRole("heading", { name: new RegExp(`^${monthLabel(shiftMonth(month, -3))}`) })
        .getByRole("link")
        .click();
      await assertMonth(page, shiftMonth(month, -3));
      await event(state, "payee", "Open revealed Transaction month", {
        url: page.url(),
        expectedMonth: shiftMonth(month, -3),
      });
      await page.goto(
        `${state.appUrl}/payee?name=${encodeURIComponent(names.history)}&month=${month}`,
      );
      await page.getByRole("heading", { name: label(names.history), exact: true }).waitFor();
      await waitForLoaded(page);
      check(
        (await region.getByRole("heading", { level: 2 }).count()) === 3,
        "Direct Payee route must reset the reveal.",
      );
      const back = page.getByRole("button", { name: "Back", exact: true });
      check(
        await back.evaluate(
          (button) => getComputedStyle(button.parentElement).position === "sticky",
        ),
        "Payee back bar must be sticky.",
      );
      await back.click();
      await assertMonth(page, month);
      await slip(page, "Repeating Payments")
        .getByRole("button", { name: new RegExp(`^${label(names.rent)}`) })
        .click();
      await page.getByRole("heading", { name: label(names.rent), exact: true }).waitFor();
      await capture(
        page,
        state,
        "payee-repeating",
        "payee",
        "Open CEDAR RENT from Repeating payments",
      );
      await page
        .getByRole("list", { name: "Spent each month", exact: true })
        .getByRole("link", { name: new RegExp(`^${monthLabel(month)}:`) })
        .click();
      await page.getByRole("heading", { name: monthLabel(month), exact: true }).waitFor();
      await event(state, "payee", "Open Payee chart month", {
        url: page.url(),
        expectedMonth: month,
      });
      result.payee = { before: 3, after: 9, focusedMonth: shiftMonth(month, -3), stickyBack: true };
      result.assertions.push(
        "Payee three-month start, six-month reveal, focus, month link, direct route reset, return link, Repeating payment entry, chart month",
      );
      await assertClientHealthy(ctx, stage);
    }
    if (feature === "all" || feature === "group-suggestion") {
      stage = "group-suggestion";
      await assertClientHealthy(ctx, stage);
      await openMonth();
      check(
        monthData.suggestions.some(
          (suggestion) => suggestion.name === names.suggestion && suggestion.group === "food",
        ),
        "Seed Group Suggestion is absent.",
      );
      await slip(page, "Needs a Group")
        .getByRole("button", { name: "Other Group", exact: true })
        .click();
      const dialog = page.getByRole("dialog", { name: label(names.suggestion), exact: true });
      await dialog.getByRole("button", { name: "Food & drink · Suggested", exact: true }).waitFor();
      await capture(
        page,
        state,
        "group-suggestion",
        "group-suggestion",
        "Choose Needs a Group Other Group; KOPI ORBIT offers Food & drink · Suggested",
      );
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      check((await page.getByRole("dialog").count()) === 0, "Escape must close the sheet.");
      check(
        !(await table(state, "payees")).some(({ name }) => name === names.suggestion),
        "Closing the sheet must leave Kopi Orbit Not grouped.",
      );
      await transactions()
        .getByRole("button", { name: new RegExp(names.suggestion, "i") })
        .click();
      await page.getByRole("button", { name: "Change", exact: true }).click();
      await dialog.getByRole("button", { name: "Food & drink · Suggested", exact: true }).waitFor();
      check(
        (await dialog.innerText()).replace(/\s+/g, " ").includes("Rp 45.000 all time"),
        "Payee Change sheet must show Rp 45.000 all time.",
      );
      await capture(
        page,
        state,
        "group-payee-suggestion",
        "group-suggestion",
        "Open Payee Change; same suggestion appears above ordered choices",
      );
      await dialog.getByRole("button", { name: "Food & drink · Suggested", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page.reload();
      await page.getByRole("heading", { name: label(names.suggestion), exact: true }).waitFor();
      await page
        .locator("section")
        .filter({ has: page.getByRole("button", { name: "Change", exact: true }) })
        .getByText("Food & drink", { exact: true })
        .waitFor();
      const persisted = (await table(state, "payees")).find((row) => row.name === names.suggestion);
      check(persisted?.group === "food", "Suggested Group did not persist.");
      await capture(
        page,
        state,
        "group-confirmed",
        "group-suggestion",
        "Confirm suggestion, reload Payee, read stored Group",
      );
      await event(state, "group-suggestion", "Read back mutation side effect", {
        name: names.suggestion,
        storedGroup: persisted.group,
        confirmedAfterReload: true,
      });
      await page.getByRole("button", { name: "Change", exact: true }).click();
      await dialog.getByRole("button", { name: "Remove group", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page.reload();
      await page
        .locator("section")
        .filter({ has: page.getByRole("button", { name: "Change", exact: true }) })
        .getByText("Not grouped", { exact: true })
        .waitFor();
      check(
        !(await table(state, "payees")).some((row) => row.name === names.suggestion),
        "Group cleanup did not restore seed state.",
      );
      result.assertions.push(
        "Group Suggestion via Needs a Group Other Group and Payee Change, Escape, confirm, persistence, Remove group",
      );
      await assertClientHealthy(ctx, stage);
    }
    if (feature === "all" || feature === "emails") {
      stage = "emails";
      await assertClientHealthy(ctx, stage);
      const response = await page.goto(`${state.appUrl}/emails`);
      check(response.status() === 200, "Emails must return 200.");
      await waitForLoaded(page);
      const emails = await query("inboundEmails:recent", {});
      const lead = page.getByText(/^Last email /);
      check(
        (await lead.innerText()).includes(`${emails.length} in a format fud does not know.`),
        "Emails lead must count unknown formats.",
      );
      const rows = slip(page, "Inbound Emails").getByRole("listitem");
      check(
        (await rows.count()) === emails.length && emails.length > 0,
        "Emails rows differ from the backend.",
      );
      result.emails = {
        status: response.status(),
        lead: await lead.innerText(),
        rows: emails.length,
      };
      await capture(
        page,
        state,
        "emails",
        stage,
        "Open Emails; last email, unknown formats and Inbound Emails",
      );
      await assertClientHealthy(ctx, stage);
    }
    if (feature === "all" || feature === "desktop") {
      stage = "desktop";
      const desktop = await context(
        chrome.client,
        state,
        true,
        result.clientErrors,
        result.consoleNoise,
        {
          viewport: { width: 1440, height: 900 },
          deviceScaleFactor: 1,
          isMobile: false,
          hasTouch: false,
        },
      );
      contexts.push(desktop);
      recordIcons(desktop);
      await assertClientHealthy(desktop, stage);
      const wide = await desktop.newPage();
      await wide.goto(`${state.appUrl}/?month=${month}`);
      await waitForLoaded(wide);
      const rail = sections(wide);
      await rail.getByText("fud", { exact: true }).waitFor();
      check(
        await wide.evaluate(
          () =>
            innerWidth === 1440 && innerHeight === 900 && !matchMedia("(pointer: coarse)").matches,
        ),
        "Desktop must be 1440×900 with a fine pointer.",
      );
      for (const [name, path] of [
        ["Month", "/"],
        ["Trends", "/trends"],
        ["Emails", "/emails"],
      ]) {
        await rail.getByRole("link", { name, exact: true }).click();
        await waitForLoaded(wide);
        check(new URL(wide.url()).pathname === path, "Sidebar route differs.");
        check(
          (await rail.getByRole("link", { name, exact: true }).getAttribute("aria-current")) ===
            "page",
          "Sidebar must mark its active screen.",
        );
        await capture(
          wide,
          state,
          `desktop-${name.toLowerCase()}`,
          stage,
          `Choose ${name} through the desktop sidebar`,
        );
      }
      result.desktop = {
        viewport: { width: 1440, height: 900 },
        isMobile: false,
        hasTouch: false,
        routes: ["/", "/trends", "/emails"],
      };
      await assertClientHealthy(desktop, stage);
      await desktop.close();
    }
    if (feature === "all" || feature === "not-found") {
      stage = "not-found";
      await assertClientHealthy(ctx, stage);
      // APIRequestContext uses the real session without turning an expected HTTP 404
      // into a browser console.error, which the shared client-error gate must reject.
      const path = `/verify-missing-${state.id}`;
      const response = await ctx.request.get(state.appUrl + path);
      check(response.status() === 404, "Unknown route with a valid session must return HTTP 404.");
      const html = await response.text();
      check(
        html.includes("This page could not be found"),
        "Unknown route must render Next's not-found page.",
      );
      result.notFound = {
        path,
        status: response.status(),
        session: "same sealed Owner session",
        method: "Browser context request with real cookies",
      };
      await event(state, stage, "Request unknown route with valid session", result.notFound);
      await assertClientHealthy(ctx, stage);
    }
    stage = "owner-negative";
    await assertClientHealthy(ctx, stage);
    try {
      await setOwner(state, "user_fictional_verify_denied");
      const denied = await query("spending:month", { month });
      check(denied === null, "Owner gate must refuse public Month data.");
      await home();
      await page
        .getByRole("heading", { name: "This fud belongs to someone else.", exact: true })
        .waitFor();
      const text = await page.locator("body").innerText();
      check(
        Object.values(names).every((name) => !text.toUpperCase().includes(name)),
        "Non-Owner view exposed seed names.",
      );
      await assertClientHealthy(ctx, stage);
      result.ownerNegative = {
        publicMonthReturnedNull: true,
        uiHeading: "This fud belongs to someone else.",
        seedNamesAbsent: true,
        screenshotSkipped: "This view prints the sign-in ID; keep that credential out of evidence.",
      };
      await event(
        state,
        "auth",
        "Set fictional local Owner id; reload sealed session; public query returns null",
        result.ownerNegative,
      );
    } finally {
      await setOwner(state, env.VERIFY_WORKOS_USER_ID);
    }
    await openMonth();
    check(
      (await query("spending:month", { month })).spentMinor === state.seed.expected.spentMinor,
      "Restore Owner before cleanup.",
    );
    result.ownerNegative.restored = true;
    await event(state, "auth", "Restore local Owner id; reload same sealed session", {
      result: "seeded dashboard returned",
      backendUrl: state.backendUrl,
    });
    await assertClientHealthy(ctx, stage);
    await ctx.close();
    await assertClientHealthy(ctx, stage);
    for (const featureContext of contexts) await assertClientHealthy(featureContext, stage);
    result.completedFeatures = [
      "signed-out",
      ...[
        "month",
        "groups-view",
        "big-payments",
        "trends",
        "payee",
        "group-suggestion",
        "emails",
        "desktop",
        "not-found",
      ].filter((mode) => feature === "all" || feature === mode),
    ];
    result.exitCode = 0;
    await json(join(state.evidence, `drive-${feature}.json`), result);
    console.log(
      `DRIVE passed: ${feature}; signed-out routes 200; real backend ${state.backendUrl}; Owner refusal and restore.`,
    );
  } catch (error) {
    for (const ctx of contexts) {
      try {
        await assertClientHealthy(ctx, stage);
      } catch (clientError) {
        if (result.clientErrors.length > 0) error = clientError;
      }
    }
    await json(join(state.evidence, `drive-${feature}.json`), {
      ...result,
      failedStage: stage,
      reason: scrub(error.message, env),
      exitCode: 1,
    });
    console.error(`Failed stage: ${stage}`);
    console.error(scrub(error.message, env));
    throw new Error("Drive failed.");
  } finally {
    await chrome.close();
  }
});
