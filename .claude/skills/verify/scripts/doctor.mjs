#!/usr/bin/env node
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  check,
  browser,
  credentials,
  event,
  json,
  listeners,
  load,
  main,
  processes,
  reachable,
  root,
  table,
} from "../lib/runtime.mjs";

await main(async () => {
  const state = await load(process.argv[2]);
  await credentials();
  check(
    ((await stat(join(root, ".env.verify.local"))).mode & 0o777) === 0o600,
    "Require mode 0600 for .env.verify.local.",
  );
  const versions = {};
  for (const name of ["next", "convex", "@workos-inc/authkit-nextjs", "@workos-inc/node"])
    versions[name] = JSON.parse(
      await readFile(join(root, "node_modules", name, "package.json"), "utf8"),
    ).version;
  check(
    versions.next.startsWith("16.") && versions["@workos-inc/authkit-nextjs"] === "4.4.0",
    "Review helper compatibility after dependency changes.",
  );
  const all = await processes();
  const ownership = [];
  for (const process of state.processes.filter((p) => p.name !== "chrome"))
    check(
      all.some((p) => p.pid === process.pid && p.started === process.started),
      "A launched server is gone.",
    );
  for (const port of state.ports) {
    const found = await listeners(port);
    check(
      found.length > 0 &&
        found.every((p) => state.processes.some((entry) => p.pgid === entry.pgid)),
      "Run port has no owned listener.",
    );
    ownership.push({ port, listeners: found });
  }
  check(await reachable(`${state.backendUrl}/version`), "Local Convex version endpoint failed.");
  const response = await fetch(state.appUrl, { redirect: "manual" });
  const html = await response.text();
  check(
    response.status === 200 && html.includes("Continue with Google"),
    "Signed-out Next health check failed.",
  );
  check(
    (await table(state, "transactions")).length === state.seed.transactionCount,
    "Seed count changed.",
  );
  const chrome = await browser(state);
  await chrome.close();
  const result = {
    at: new Date().toISOString(),
    appUrl: state.appUrl,
    backendUrl: state.backendUrl,
    versions,
    ownership,
    signedOutStatus: response.status,
    credentialsPresent: true,
    chromePresent: true,
    seedCount: state.seed.transactionCount,
    auth: "Sign-in and drive prove the session, JWT, and Owner gate.",
  };
  await json(join(state.evidence, "doctor.json"), result);
  await event(state, "doctor", "Read-only health check", { result: "passed" });
  console.log(
    "DOCTOR passed: versions, credentials, owned ports, local backend, seed, signed-out view, system Chrome.",
  );
});
