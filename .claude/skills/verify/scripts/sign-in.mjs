#!/usr/bin/env node
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { WorkOS } from "@workos-inc/node";
import {
  assertClientHealthy,
  browser,
  check,
  context,
  credentials,
  event,
  load,
  main,
} from "../lib/runtime.mjs";

await main(async () => {
  const state = await load(process.argv[2]);
  const env = await credentials();
  const workos = new WorkOS(env.WORKOS_API_KEY, { clientId: env.WORKOS_CLIENT_ID });
  const auth = await workos.userManagement.authenticateWithPassword({
    clientId: env.WORKOS_CLIENT_ID,
    email: env.VERIFY_WORKOS_EMAIL,
    password: env.VERIFY_WORKOS_PASSWORD,
    session: { sealSession: true, cookiePassword: env.WORKOS_COOKIE_PASSWORD },
  });
  check(
    auth.user.id === env.VERIFY_WORKOS_USER_ID && auth.sealedSession,
    "Test user or sealed session differs.",
  );
  const chrome = await browser(state);
  try {
    const ctx = await context(chrome.client, state, false);
    await ctx.addCookies([
      {
        name: "wos-session",
        value: auth.sealedSession,
        url: state.appUrl,
        httpOnly: true,
        secure: false,
        sameSite: "Lax",
      },
    ]);
    const page = await ctx.newPage();
    await page.goto(state.appUrl);
    await page.getByRole("heading", { name: /^Spent so far in/ }).waitFor({ timeout: 60_000 });
    await page
      .getByRole("region", { name: "Transactions", exact: true })
      .getByRole("link", { name: new RegExp(state.seed.names.history, "i") })
      .first()
      .waitFor();
    await assertClientHealthy(ctx, "sign-in");
    await ctx.storageState({ path: join(state.temp, "storage-state.json") });
    await chmod(join(state.temp, "storage-state.json"), 0o600);
    await event(
      state,
      "auth",
      "Authenticate through WorkOS Staging API; install sealed wos-session; open real dashboard",
      {
        appUrl: state.appUrl,
        backendUrl: state.backendUrl,
        expectedUserMatched: true,
        ownerGatePassed: true,
        result: "seeded dashboard rendered",
      },
    );
    await ctx.close();
    await assertClientHealthy(ctx, "sign-in");
    console.log(
      "SIGNED IN: WorkOS Staging seal, real proxy, Convex JWT, Owner gate, seeded dashboard.",
    );
  } finally {
    await chrome.close();
  }
});
