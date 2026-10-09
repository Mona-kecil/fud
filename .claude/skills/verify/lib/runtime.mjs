import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { appendFileSync } from "node:fs";
import { access, open, readFile, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { parseEnv, promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

export const root = fileURLToPath(new URL("../../../../", import.meta.url));
const exec = promisify(execFile);
export const viewport = { width: 430, height: 932 };
export const names = {
  history: "LANTERN MARKET",
  suggestion: "KOPI ORBIT",
  rent: "CEDAR RENT",
  education: "COMET SCHOOL",
  travel: "PAPER HOTEL",
  big: "MARBLE DESK",
  foreign: "CLOUD ATLAS",
  own: "MY DEMO SAVINGS",
  grab: "GRAB* A-VERIFYTRIP",
};
export const label = (name) =>
  name.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
export const today = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
export const monthLabel = (month) =>
  new Intl.DateTimeFormat("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "Asia/Jakarta",
  }).format(new Date(`${month}-01T00:00:00+07:00`));
export function shiftMonth(month, offset) {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}
export const check = (condition, message) => assert.ok(condition, message);
export async function json(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}
export function paths(id) {
  check(
    /^[a-z0-9][a-z0-9-]{0,63}$/.test(id ?? ""),
    "Use a run id with lowercase letters, digits, and hyphens.",
  );
  return {
    state: join(root, ".verify", "runs", `${id}.json`),
    evidence: join(root, ".verify", "evidence", id),
  };
}
export async function load(id) {
  return JSON.parse(await readFile(paths(id).state, "utf8"));
}
export async function save(state) {
  await json(paths(state.id).state, state);
}
export async function event(state, feature, action, result) {
  const entry = { at: new Date().toISOString(), feature, action, ...result };
  await writeFile(join(state.evidence, "actions.jsonl"), `${JSON.stringify(entry)}\n`, {
    flag: "a",
    mode: 0o600,
  });
}
export async function credentials() {
  const env = parseEnv(await readFile(join(root, ".env.local"), "utf8"));
  const verify = parseEnv(await readFile(join(root, ".env.verify.local"), "utf8"));
  for (const name of ["WORKOS_API_KEY", "WORKOS_CLIENT_ID", "WORKOS_COOKIE_PASSWORD"])
    check(env[name], `Missing ${name}.`);
  for (const name of ["VERIFY_WORKOS_EMAIL", "VERIFY_WORKOS_PASSWORD", "VERIFY_WORKOS_USER_ID"])
    check(verify[name], `Missing ${name}.`);
  check(env.WORKOS_API_KEY.startsWith("sk_test_"), "Require a WorkOS Staging API key.");
  check(
    env.WORKOS_COOKIE_PASSWORD.length >= 32,
    "WORKOS_COOKIE_PASSWORD must have at least 32 characters.",
  );
  return { ...env, ...verify };
}
export function scrub(text, secrets) {
  let clean = text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
  for (const value of Object.values(secrets)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length))
    clean = clean.replaceAll(value, "[REDACTED]");
  return clean.replace(/sk_(?:test|live)_[A-Za-z0-9_-]+/g, "[REDACTED]");
}
export async function convexFailure(state, operation, output) {
  const clean = scrub(output, await credentials()).trim();
  const lines = clean.split("\n");
  console.error(`Local Convex ${operation} failed; last ${Math.min(lines.length, 40)} log lines:`);
  console.error(lines.slice(-40).join("\n"));
  await event(state, "convex", "Local CLI failed; retain scrubbed diagnostics", {
    operation,
    tail: lines.slice(-12).join("\n").slice(-4000),
  });
}
export function backendEnv() {
  const env = {
    ...process.env,
    CONVEX_AGENT_MODE: "anonymous",
    CHOKIDAR_USEPOLLING: "true",
    CI: "1",
  };
  for (const name of Object.keys(env)) {
    if (
      /^(CONVEX_|NEXT_PUBLIC_CONVEX_|WORKOS_|VERIFY_WORKOS_)/.test(name) &&
      name !== "CONVEX_AGENT_MODE"
    )
      delete env[name];
  }
  return env;
}
export async function command(command, args, options = {}) {
  return (await exec(command, args, { timeout: 60_000, maxBuffer: 8 * 1024 * 1024, ...options }))
    .stdout;
}
export async function convex(state, args, input) {
  check(
    state.backend.startsWith(state.temp + "/"),
    "Backend must be inside this run scratch directory.",
  );
  const env = parseEnv(await readFile(join(state.backend, ".env.local"), "utf8"));
  check(
    env.CONVEX_DEPLOYMENT?.startsWith("anonymous:"),
    "Refuse a non-anonymous Convex deployment.",
  );
  check(env.NEXT_PUBLIC_CONVEX_URL === state.backendUrl, "Convex URL must match this run.");
  const log = await open(join(state.temp, "convex.log"), "a", 0o600);
  const child = spawn(process.execPath, [join(root, "node_modules/convex/bin/main.js"), ...args], {
    cwd: state.backend,
    env: backendEnv(),
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  let diagnostics = "";
  const record = (chunk) => {
    appendFileSync(log.fd, chunk);
    diagnostics += chunk;
  };
  child.stdout.on("data", (chunk) => {
    output += chunk;
    record(chunk);
  });
  child.stderr.on("data", record);
  child.stdin.on("error", () => {});
  child.stdin.end(input);
  const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
  try {
    // close waits for both streams to drain, including the final error lines.
    const [code] = await once(child, "close");
    if (code !== 0) await convexFailure(state, args[0], diagnostics);
    check(code === 0, `Local Convex ${args[0]} failed.`);
    return output;
  } finally {
    clearTimeout(timer);
    await log.close();
  }
}
export async function setOwner(state, value) {
  await convex(state, ["env", "set", "OWNER_WORKOS_USER_ID"], value);
}
export async function table(state, name) {
  return JSON.parse(await convex(state, ["data", name, "--format", "json", "--limit", "1000"]));
}
export async function freePort(excluded) {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  if (port === 3000 || excluded.includes(port)) return freePort(excluded);
  return port;
}
export async function processes() {
  let text;
  try {
    text = await command("ps", ["-axo", "pid=,ppid=,pgid=,lstart="]);
  } catch {
    check(
      false,
      "Require Unix ps with -axo pid=,ppid=,pgid=,lstart= for process ownership checks.",
    );
  }
  const all = text
    .trim()
    .split("\n")
    .map((line) => {
      const [, pid, ppid, pgid, started] = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/) ?? [];
      return { pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), started };
    });
  check(
    all.every((p) => p.pid > 0 && p.pgid > 0 && p.started) &&
      all.some((p) => p.pid === process.pid),
    "Require Unix ps with lstart timestamps and process group ids.",
  );
  return all;
}
export async function listeners(port) {
  try {
    const output = await command("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]);
    const all = await processes();
    return [...new Set(output.trim().split("\n").map(Number))]
      .map((pid) => all.find((p) => p.pid === pid))
      .filter(Boolean);
  } catch (error) {
    if (error.code === 1 && !error.stderr?.trim()) return [];
    check(
      false,
      "Require lsof with -nP -iTCP:<port> -sTCP:LISTEN -t for listener ownership checks.",
    );
  }
}
export async function recordProcess(state, pid, name) {
  const entry = (await processes()).find((p) => p.pid === pid);
  check(entry && entry.pgid === pid, `${name} must own its process group.`);
  state.processes.push({ ...entry, name });
  state.members = (await processes()).filter((p) =>
    state.processes.some((entry) => entry.pgid === p.pgid),
  );
  await save(state);
}
export async function spawnService(state, name, executable, args, cwd, env) {
  const log = await open(join(state.temp, `${name}.log`), "a", 0o600);
  const child = spawn(executable, args, {
    cwd,
    env,
    detached: true,
    stdio: ["ignore", log.fd, log.fd],
  });
  await once(child, "spawn");
  await recordProcess(state, child.pid, name);
  child.unref();
  await log.close();
}
export async function waitFor(checkState, label, timeout = 120_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await checkState()) return;
    await delay(250);
  }
  throw new Error(`${label} timed out.`);
}
export async function reachable(url) {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
}
export async function browser(state) {
  const { chromium } = await import(
    pathToFileURL(join(state.temp, "browser/node_modules/playwright-core/index.mjs")).href
  );
  const before = await processes();
  let client;
  try {
    client = await chromium.launch({ channel: "chrome", headless: true });
  } catch {
    check(false, "System Google Chrome must launch through Playwright's chrome channel.");
  }
  try {
    const children = (await processes()).filter(
      (p) => p.ppid === process.pid && p.pgid === p.pid && !before.some((old) => old.pid === p.pid),
    );
    check(children.length === 1, "Expected one Chrome process group launched by this helper.");
    await recordProcess(state, children[0].pid, "chrome");
    return {
      client,
      close: () => client.close(),
    };
  } catch (error) {
    await client.close();
    throw error;
  }
}
const browserChecks = new WeakMap();
export async function context(
  client,
  state,
  signedIn = true,
  clientErrors = [],
  consoleNoise = [],
) {
  const secrets = await credentials();
  const ctx = await client.newContext({
    viewport,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "en-GB",
    timezoneId: "Asia/Jakarta",
    colorScheme: "light",
    ...(signedIn ? { storageState: join(state.temp, "storage-state.json") } : {}),
  });
  const checks = { clientErrors, secrets, feature: "auth" };
  browserChecks.set(ctx, checks);
  ctx.on("page", (page) => {
    const record = (type, message) => {
      clientErrors.push({
        at: new Date().toISOString(),
        feature: checks.feature,
        url: scrub(page.url(), secrets),
        type,
        message: scrub(message, secrets),
      });
    };
    page.on("pageerror", (error) => record("pageerror", error.message));
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      // Observed on the signed-out route: Chrome requests /favicon.ico, which fud
      // does not serve. Match that URL and exact 404 text; other resource errors fail.
      if (
        message.text() ===
          "Failed to load resource: the server responded with a status of 404 (Not Found)" &&
        message.location().url === `${state.appUrl}/favicon.ico`
      ) {
        consoleNoise.push({
          at: new Date().toISOString(),
          feature: checks.feature,
          url: scrub(message.location().url, secrets),
          type: "console.error",
          message: scrub(message.text(), secrets),
        });
        return;
      }
      record("console.error", message.text());
    });
  });
  return ctx;
}
export async function assertClientHealthy(ctx, feature) {
  const checks = browserChecks.get(ctx);
  check(checks, "Require the shared verification browser context.");
  checks.feature = feature;
  const assertErrors = () => {
    check(
      checks.clientErrors.length === 0,
      scrub(
        checks.clientErrors
          .map(
            (error) =>
              `Client error in feature ${feature} at ${error.url} (${error.type}, observed in ${error.feature}): ${error.message}`,
          )
          .join("\n"),
        checks.secrets,
      ),
    );
  };
  assertErrors();
  for (const page of ctx.pages()) {
    // Confirmed in Next 16.3.8 dist/compiled/next-devtools/index.js. Query the open
    // shadow root: document CSS and selectors cannot reach its dialog or badge.
    const issues = await page.evaluate(() =>
      [...document.querySelectorAll("nextjs-portal")].flatMap((portal) => {
        const root = portal.shadowRoot;
        if (!root) return ["Next devtools shadow root is unavailable."];
        const dialog = root.querySelector("[data-nextjs-dialog], [data-nextjs-dialog-overlay]");
        const badge = root.querySelector('[data-next-badge][data-error="true"]');
        const count = root.querySelector("[data-issues-count]");
        const issueBadge = root.querySelector("[data-issues]");
        return [
          ...(dialog ? [`Next error dialog: ${dialog.textContent?.trim()}`] : []),
          ...(badge || Number(count?.textContent) > 0 || issueBadge
            ? [
                `Next issues badge: ${issueBadge?.textContent?.trim() ?? count?.textContent?.trim() ?? "error"}`,
              ]
            : []),
        ];
      }),
    );
    for (const message of issues)
      checks.clientErrors.push({
        at: new Date().toISOString(),
        feature,
        url: scrub(page.url(), checks.secrets),
        type: "next-overlay",
        message: scrub(message, checks.secrets),
      });
  }
  assertErrors();
}
export async function capture(page, state, id, feature, action, scope = page.locator("body")) {
  const text = await page.locator("body").innerText();
  const secrets = await credentials();
  for (const value of Object.values(secrets)) {
    if (value && text.includes(value))
      throw new Error("Refuse evidence containing a credential value.");
  }
  await assertClientHealthy(page.context(), feature);
  const style = await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  let indicatorHidden;
  try {
    indicatorHidden = await page.evaluate(() =>
      [...document.querySelectorAll("nextjs-portal")].every(
        (element) => getComputedStyle(element).display === "none",
      ),
    );
    check(indicatorHidden, "Next dev indicator must be hidden before a screenshot.");
    await page.screenshot({
      path: join(state.evidence, `${id}.png`),
      fullPage: true,
      animations: "disabled",
    });
  } finally {
    // Restore the overlay even when capture fails; errors must remain visible during the drive.
    await style.evaluate((element) => element.remove());
  }
  try {
    await assertClientHealthy(page.context(), feature);
  } catch (error) {
    await rm(join(state.evidence, `${id}.png`), { force: true });
    throw error;
  }
  await writeFile(join(state.evidence, `${id}.aria.txt`), await scope.ariaSnapshot(), {
    mode: 0o600,
  });
  await event(state, feature, action, {
    url: page.url(),
    screenshot: `${id}.png`,
    aria: `${id}.aria.txt`,
    devIndicatorHidden: indicatorHidden,
    clientErrors: 0,
    nextIssues: 0,
  });
}
export async function cleanup(id) {
  const state = await load(id);
  const all = await processes();
  const groups = [...new Set(state.processes.map((p) => p.pgid))];
  const targets = all.filter((p) => groups.includes(p.pgid));
  for (const group of groups) {
    const record = state.processes.find((p) => p.pid === group);
    const current = all.find((p) => p.pid === group);
    if (current) check(current.started === record.started, "Refuse a reused process group.");
    else if (targets.some((p) => p.pgid === group)) {
      check(
        state.members?.some((p) =>
          targets.some((t) => t.pid === p.pid && t.started === p.started && t.pgid === group),
        ),
        "Cannot establish process group ownership.",
      );
    } else continue;
    try {
      process.kill(-group, "SIGINT");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
  await delay(1000);
  for (const target of targets) {
    const current = (await processes()).find((p) => p.pid === target.pid);
    if (current?.started === target.started && current.pgid === target.pgid) {
      try {
        process.kill(target.pid, "SIGKILL");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
  }
  await waitFor(
    async () =>
      !(await processes()).some((p) =>
        targets.some((t) => p.pid === t.pid && p.started === t.started),
      ),
    "Recorded processes to stop",
    10_000,
  );
  const after = await processes();
  check(!after.some((p) => groups.includes(p.pgid)), "A recorded process group remains.");
  const ports = [];
  for (const port of state.ports) {
    const found = await listeners(port);
    check(!found.some((p) => groups.includes(p.pgid)), "A recorded listener remains.");
    ports.push({ port, listeners: found, foreign: found.length > 0 });
  }
  const port3000 = await listeners(3000);
  check(
    JSON.stringify(port3000) === JSON.stringify(state.port3000),
    "Port 3000 changed during the run.",
  );
  check(
    resolve(state.temp).startsWith(resolve(tmpdir(), "fud-verify-")),
    "Refuse removal outside run scratch.",
  );
  await rm(state.temp, { recursive: true, force: true });
  let removed = false;
  try {
    await access(state.temp);
  } catch {
    removed = true;
  }
  check(removed, "Scratch directory remains.");
  const { readdir, stat } = await import("node:fs/promises");
  const files = [];
  for (const file of await readdir(state.evidence))
    files.push({ file, bytes: (await stat(join(state.evidence, file))).size });
  const result = {
    at: new Date().toISOString(),
    targets,
    recordedProcesses: state.processes,
    processGroupsGone: true,
    ports,
    port3000,
    port3000Untouched: true,
    tempRemoved: removed,
    evidence: state.evidence,
    files,
  };
  await json(join(state.evidence, "cleanup.json"), result);
  await rm(paths(id).state, { force: true });
  return result;
}
export async function main(action) {
  try {
    await action();
  } catch (error) {
    if (error.code === "ERR_ASSERTION") console.error(error.message);
    console.error(
      "Verification failed. Run cleanup for this run id. Secrets and raw server logs stay in scratch.",
    );
    process.exitCode = 1;
  }
}
