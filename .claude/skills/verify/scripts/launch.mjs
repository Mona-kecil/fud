#!/usr/bin/env node
import { access, chmod, cp, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  backendEnv,
  check,
  cleanup,
  command,
  convex,
  credentials,
  event,
  freePort,
  json,
  listeners,
  main,
  paths,
  processes,
  reachable,
  root,
  save,
  spawnService,
  waitFor,
} from "../lib/runtime.mjs";
import { seed } from "../lib/seed.mjs";

await main(async () => {
  const id = process.argv[2];
  const run = paths(id);
  const secrets = await credentials();
  check(process.versions.node.split(".")[0] === "24", "Use Node 24.");
  check((await command("pnpm", ["--version"])).trim() === "10.28.2", "Use pnpm 10.28.2.");
  try {
    await access(run.evidence);
    throw new Error("Run id already has evidence.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await mkdir(join(root, ".verify/runs"), { recursive: true, mode: 0o700 });
  await mkdir(run.evidence, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(tmpdir(), `fud-verify-${id}-`));
  await chmod(temp, 0o700);
  const state = {
    id,
    temp,
    evidence: run.evidence,
    backend: join(temp, "backend"),
    app: join(temp, "app"),
    processes: [],
    ports: [],
    port3000: await listeners(3000),
  };
  await save(state);
  let stage = "copy";
  try {
    for (const directory of [state.backend, state.app]) await mkdir(directory);
    for (const file of ["convex", "convex.json", "package.json"])
      await cp(join(root, file), join(state.backend, file), { recursive: true });
    // Exclude caches and env files so Next cannot load checkout credentials or share its dev lock.
    await cp(root, state.app, {
      recursive: true,
      filter: (source) => {
        if (source === root.slice(0, -1)) return true;
        const relative = source.slice(root.length).split("/");
        return !relative.some(
          (part) =>
            [
              "node_modules",
              ".git",
              ".next",
              ".convex",
              ".verify",
              ".claude",
              ".agents",
              ".vercel",
              ".pnpm-store",
              "coverage",
            ].includes(part) ||
            part.startsWith(".env") ||
            part.endsWith(".tsbuildinfo"),
        );
      },
    });
    for (const directory of [state.backend, state.app])
      await symlink(join(root, "node_modules"), join(directory, "node_modules"), "dir");
    for (let i = 0; i < 3; i++) state.ports.push(await freePort(state.ports));
    const [cloudPort, sitePort, nextPort] = state.ports;
    state.backendUrl = `http://127.0.0.1:${cloudPort}`;
    state.siteUrl = `http://127.0.0.1:${sitePort}`;
    state.appUrl = `http://127.0.0.1:${nextPort}`;
    await save(state);
    stage = "backend-start";
    await spawnService(
      state,
      "convex",
      process.execPath,
      [
        join(root, "node_modules/convex/bin/main.js"),
        "dev",
        "--local-cloud-port",
        String(cloudPort),
        "--local-site-port",
        String(sitePort),
      ],
      state.backend,
      backendEnv(),
    );
    await waitFor(async () => {
      try {
        await access(join(state.backend, ".env.local"));
        return reachable(`${state.backendUrl}/version`);
      } catch {
        return false;
      }
    }, "Local Convex port");
    await chmod(join(state.backend, ".env.local"), 0o600);
    stage = "backend-env";
    await convex(state, ["env", "set", "WORKOS_CLIENT_ID"], secrets.WORKOS_CLIENT_ID);
    await convex(state, ["env", "set", "OWNER_WORKOS_USER_ID"], secrets.VERIFY_WORKOS_USER_ID);
    await convex(state, ["env", "set", "INBOUND_EMAIL_SECRET"], "fud-verify-fictional-inbound");
    await waitFor(
      async () =>
        (await readFile(join(temp, "convex.log"), "utf8")).includes("Convex functions ready"),
      "Convex functions ready",
    );
    // A second anonymous dev command refuses a running backend. Let its owning watcher redeploy.
    stage = "backend-auth-config";
    const readyCount = (await readFile(join(temp, "convex.log"), "utf8")).split(
      "Convex functions ready",
    ).length;
    const authFile = join(state.backend, "convex/auth.config.ts");
    await writeFile(authFile, (await readFile(authFile, "utf8")) + "\n");
    await waitFor(
      async () =>
        (await readFile(join(temp, "convex.log"), "utf8")).split("Convex functions ready").length >
        readyCount,
      "Auth config redeploy",
    );
    stage = "seed";
    state.seed = await seed(state);
    stage = "playwright-install";
    await command(
      "npm",
      [
        "install",
        "--prefix",
        join(temp, "browser"),
        "--no-audit",
        "--no-fund",
        "--ignore-scripts",
        "playwright-core@latest",
      ],
      { cwd: temp, env: backendEnv(), timeout: 120_000 },
    );
    const nextEnv = {
      ...backendEnv(),
      NODE_ENV: "development",
      NEXT_TELEMETRY_DISABLED: "1",
      WORKOS_API_KEY: secrets.WORKOS_API_KEY,
      WORKOS_CLIENT_ID: secrets.WORKOS_CLIENT_ID,
      WORKOS_COOKIE_PASSWORD: secrets.WORKOS_COOKIE_PASSWORD,
      WORKOS_COOKIE_NAME: "wos-session",
      NEXT_PUBLIC_WORKOS_REDIRECT_URI: "http://localhost:3000/callback",
      NEXT_PUBLIC_CONVEX_URL: state.backendUrl,
    };
    stage = "next-start";
    await spawnService(
      state,
      "next",
      process.execPath,
      [
        join(root, "node_modules/next/dist/bin/next"),
        "dev",
        "--webpack",
        "--hostname",
        "127.0.0.1",
        "--port",
        String(nextPort),
      ],
      state.app,
      nextEnv,
    );
    await waitFor(
      async () =>
        (await readFile(join(temp, "next.log"), "utf8")).includes("Ready in") &&
        (await reachable(state.appUrl)),
      "Next Ready in and HTTP 200",
    );
    state.members = (await processes()).filter((p) =>
      state.processes.some((entry) => entry.pgid === p.pgid),
    );
    await save(state);
    await json(join(run.evidence, "launch.json"), {
      at: new Date().toISOString(),
      id,
      appUrl: state.appUrl,
      backendUrl: state.backendUrl,
      siteUrl: state.siteUrl,
      temp,
      ports: state.ports,
      processes: state.processes,
      port3000: state.port3000,
      readiness: ["Convex functions ready", "Next Ready in", "GET / 200"],
      viewport: { width: 430, height: 932, deviceScaleFactor: 2 },
    });
    await event(state, "launch", "Launch isolated app and schema-validated fictional data", {
      result: "ready",
    });
    console.log(`READY ${state.appUrl}\nBACKEND ${state.backendUrl}\nEVIDENCE ${state.evidence}`);
  } catch (error) {
    const failure = {
      result: "failed",
      stage,
      type: error.name,
      code: error.code,
      ...(error.code === "ERR_ASSERTION" ? { reason: error.message } : {}),
    };
    await event(state, "launch", "Launch failed; tear down this attempt", failure);
    console.error(`Launch failed at ${stage}${failure.reason ? ": " + failure.reason : ""}`);
    await cleanup(id);
    throw new Error("Launch failed.");
  }
});
