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
    ["all", "month", "trends", "payee", "group-suggestion", "big-payments"].includes(feature),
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
          .getByRole("list", { name: "Monthly Spent", exact: true, includeHidden: true })
          .or(page.getByText("No transactions yet.", { exact: true }))
          .waitFor();
      } else check(false, "No loaded-content contract for this route.");
    }
    await page
      .getByRole("status", { includeHidden: true })
      .filter({ hasText: /^(Loading|Opening)\b/ })
      .waitFor({ state: "hidden" });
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
    const openMonth = async () => {
      await home();
      await page.getByRole("heading", { name: /^Spent so far in/ }).waitFor({ timeout: 60_000 });
      await transactions()
        .getByRole("link", { name: new RegExp(names.history, "i") })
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
      await capture(
        page,
        state,
        "month",
        "month",
        "Open current month; verify Spent = Everyday + Big Payments and seed rows",
      );
      check(
        (await transactions()
          .getByRole("link", { name: /Demo Station → Paper Garden/ })
          .count()) === 1,
        "Grab Trip label is absent.",
      );
      check(
        (await transactions()
          .getByRole("link", { name: new RegExp(names.foreign, "i") })
          .count()) === 1,
        "Foreign currency row is absent.",
      );
      await page.getByRole("button", { name: /Not counted · My accounts/ }).click();
      check(
        (await transactions().getByRole("link").count()) === 1,
        "My accounts filter must show one transfer.",
      );
      await capture(
        page,
        state,
        "month-my-accounts",
        "month",
        "Filter My accounts; transfer appears apart from Spent",
      );
      await page.getByRole("button", { name: "Show all", exact: true }).click();
      await page.getByRole("button", { name: "Previous month", exact: true }).click();
      await page
        .getByRole("heading", { name: monthLabel(shiftMonth(month, -1)), exact: true })
        .waitFor();
      await waitForLoaded(page);
      await capture(
        page,
        state,
        "month-previous",
        "month",
        "Choose Previous month; route and heading change",
      );
      await page.getByRole("button", { name: "Next month", exact: true }).click();
      await page.getByRole("heading", { name: monthLabel(month), exact: true }).waitFor();
      await waitForLoaded(page);
      check(
        await page.getByRole("button", { name: "Next month", exact: true }).isDisabled(),
        "Next month must stop at the current month.",
      );
      result.assertions.push(
        "Month totals, Grab Trip label, foreign currency, My accounts, previous/next navigation",
      );
    }
    await assertClientHealthy(ctx, stage);
    if (feature === "all" || feature === "big-payments") {
      stage = "big-payments";
      await assertClientHealthy(ctx, stage);
      await openMonth();
      const big = page.getByRole("region", { name: "Big payments", exact: true });
      await big.scrollIntoViewIfNeeded();
      check(
        (await big.getByRole("link").count()) === 4,
        "Big payments must contain four seed rows.",
      );
      for (const name of [names.rent, names.education, names.travel, names.big])
        check(
          (await big.getByRole("link", { name: new RegExp(name, "i") }).count()) === 1,
          "A Big Payment is missing.",
        );
      await capture(
        page,
        state,
        "big-payments",
        "big-payments",
        "Inspect Big payments: Rent, Education, Travel, and Rp 800,000 or more",
      );
      await big.getByRole("link", { name: new RegExp(names.big, "i") }).click();
      await page.getByRole("heading", { name: label(names.big), exact: true }).waitFor();
      check(
        new URL(page.url()).searchParams.get("name") === names.big,
        "Big Payment link has the wrong Payee key.",
      );
      await capture(
        page,
        state,
        "big-payment-payee",
        "big-payments",
        "Open MARBLE DESK from Big payments; Payee page appears",
      );
      result.assertions.push("Four Big Payments and their Payee link");
      await assertClientHealthy(ctx, stage);
    }
    if (feature === "all" || feature === "trends") {
      stage = "trends";
      await assertClientHealthy(ctx, stage);
      await openMonth();
      await page.getByRole("link", { name: /Trends across months/ }).click();
      await page.getByRole("heading", { name: "Trends", exact: true }).waitFor();
      const data = await query("spending:trends", { today: state.seed.today });
      const usual = data.groups.find((group) => group.group === "groceries")?.usualMinor;
      check(
        data.months.length === 12 && usual === state.seed.expected.groceriesUsualMinor,
        "Trends same-day median differs.",
      );
      const group = page
        .getByRole("listitem")
        .filter({ has: page.getByRole("heading", { name: "Groceries", exact: true }) });
      const lastDay = new Date(`${month}-01T00:00:00Z`);
      lastDay.setUTCMonth(lastDay.getUTCMonth() + 1);
      lastDay.setUTCDate(0);
      const partial = Number(state.seed.today.slice(8)) < lastDay.getUTCDate();
      await group.getByText(partial ? /^Usual by / : /^Usual /).waitFor();
      await group.scrollIntoViewIfNeeded();
      await capture(
        page,
        state,
        "trends-usual",
        "trends",
        "Open Trends across months; compare Groceries through today with six prior months through the same Jakarta day",
      );
      const past = page
        .getByRole("list", { name: "Monthly Spent", exact: true })
        .getByRole("link", { name: new RegExp(`^${monthLabel(shiftMonth(month, -1))}:`) });
      await past.click();
      await page
        .getByRole("heading", { name: monthLabel(shiftMonth(month, -1)), exact: true })
        .waitFor();
      await event(state, "trends", "Open a past month bar", {
        url: page.url(),
        expectedMonth: shiftMonth(month, -1),
      });
      await page.goto(`${state.appUrl}/trends?month=${month}`);
      await page.getByRole("heading", { name: "Spent across months", exact: true }).waitFor();
      await capture(page, state, "trends-direct", "trends", "Open signed-in Trends route");
      await page
        .getByRole("navigation", { name: "Return to spending month", exact: true })
        .getByRole("link")
        .click();
      await page.getByRole("heading", { name: monthLabel(month), exact: true }).waitFor();
      await event(state, "trends", "Return through month link above Trends", {
        url: page.url(),
        expectedMonth: month,
      });
      result.trends = {
        months: 12,
        usualLabel: partial ? "Usual by" : "Usual",
        groceriesUsualMinor: usual,
        priorMonths: 6,
        lateMonthPaymentMinor: 90000000,
        sameDayComparison: true,
      };
      result.assertions.push(
        "Trends twelve months, same-day Usual median, past-month bar link, direct route, return link",
      );
      await assertClientHealthy(ctx, stage);
    }
    if (feature === "all" || feature === "payee") {
      stage = "payee";
      await assertClientHealthy(ctx, stage);
      await openMonth();
      await transactions()
        .getByRole("link", { name: new RegExp(names.history, "i") })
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
      await capture(
        page,
        state,
        "payee-before",
        "payee",
        "Open LANTERN MARKET from Month Transactions; exactly three newest Transaction months",
      );
      await page.getByRole("button", { name: "Show earlier payments", exact: true }).click();
      check(
        (await region.getByRole("heading", { level: 2 }).count()) === 9,
        "Reveal must add six Transaction months.",
      );
      check(
        await region
          .getByRole("heading", { name: monthLabel(shiftMonth(month, -3)), exact: true })
          .evaluate((element) => element === document.activeElement),
        "First revealed month must receive focus.",
      );
      await capture(
        page,
        state,
        "payee-after",
        "payee",
        "Press Show earlier payments; nine months appear and first new heading receives focus",
      );
      await region
        .getByRole("heading", { name: monthLabel(shiftMonth(month, -3)), exact: true })
        .getByRole("link")
        .click();
      await page
        .getByRole("heading", { name: monthLabel(shiftMonth(month, -3)), exact: true })
        .waitFor();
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
      await page
        .getByRole("navigation", { name: "Return to spending month", exact: true })
        .getByRole("link")
        .click();
      await page.getByRole("heading", { name: monthLabel(month), exact: true }).waitFor();
      await page
        .getByRole("region", { name: "Repeating payments", exact: true })
        .getByRole("link", { name: label(names.rent), exact: true })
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
      await page.getByRole("button", { name: /1 payee this month has no group/ }).click();
      const dialog = page.getByRole("dialog", { name: label(names.suggestion), exact: true });
      await dialog.getByRole("button", { name: "Food & drink · Suggested", exact: true }).waitFor();
      await capture(
        page,
        state,
        "group-suggestion",
        "group-suggestion",
        "Open no-group prompt; KOPI ORBIT offers Food & drink · Suggested",
      );
      await dialog.getByRole("button", { name: "Close group choices", exact: true }).click();
      check(
        (await page.getByRole("dialog").count()) === 0,
        "Close group choices must close the sheet.",
      );
      await transactions()
        .getByRole("link", { name: new RegExp(names.suggestion, "i") })
        .click();
      await page.getByRole("button", { name: "Change", exact: true }).click();
      await dialog.getByRole("button", { name: "Food & drink · Suggested", exact: true }).waitFor();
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
      await page.locator(".payee-group").getByText("Food & drink", { exact: true }).waitFor();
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
      await page.locator(".payee-group").getByText("Not grouped", { exact: true }).waitFor();
      check(
        !(await table(state, "payees")).some((row) => row.name === names.suggestion),
        "Group cleanup did not restore seed state.",
      );
      result.assertions.push(
        "Group Suggestion via Month prompt and Payee Change, close, confirm, persistence, Remove group",
      );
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
      ...(error.code === "ERR_ASSERTION" ? { reason: scrub(error.message, env) } : {}),
      exitCode: 1,
    });
    console.error(`Failed stage: ${stage}`);
    if (result.clientErrors.length > 0) console.error(scrub(error.message, env));
    throw new Error("Drive failed.");
  } finally {
    await chrome.close();
  }
});
