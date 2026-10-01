import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";
import { backendEnv, convex, testKey } from "./backend";

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local port");
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

export default async function setup(project: TestProject) {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const cwd = await mkdtemp(join(tmpdir(), "fud-e2e-"));
  let backend: ReturnType<typeof spawn> | undefined;
  async function stop() {
    try {
      if (backend?.pid && backend.exitCode === null && backend.signalCode === null) {
        const exited = once(backend, "exit");
        // npx and its backend belong to one process group.
        process.kill(-backend.pid, "SIGINT");
        if (
          !(await Promise.race([
            exited.then(() => true),
            delay(5000, undefined, { ref: false }).then(() => false),
          ]))
        ) {
          process.kill(-backend.pid, "SIGKILL");
          await exited;
        }
      }
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
  try {
    for (const file of ["convex", "convex.json", "package.json"]) {
      await cp(join(root, file), join(cwd, file), { recursive: true });
    }
    await symlink(join(root, "node_modules"), join(cwd, "node_modules"), "dir");
    const cloudPort = await freePort();
    let sitePort = await freePort();
    while (sitePort === cloudPort) sitePort = await freePort();
    const endpoint = `http://127.0.0.1:${sitePort}/inbound/email`;
    backend = spawn(
      "npx",
      [
        "--no-install",
        "convex",
        "dev",
        "--local-cloud-port",
        String(cloudPort),
        "--local-site-port",
        String(sitePort),
      ],
      {
        cwd,
        env: backendEnv,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    let spawnError: Error | undefined;
    const capture = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-12_000);
    };
    backend.stdout?.on("data", capture);
    backend.stderr?.on("data", capture);
    backend.on("error", (error) => {
      spawnError = error;
    });
    const deadline = Date.now() + 120_000;
    async function until(check: () => Promise<boolean>) {
      while (Date.now() < deadline) {
        if (spawnError) throw spawnError;
        if (backend!.exitCode !== null || backend!.signalCode !== null)
          throw new Error(`Local Convex exited:\n${output}`);
        if (await check()) return;
        await delay(200);
      }
      throw new Error(`Local Convex readiness timed out:\n${output}`);
    }
    await until(async () => {
      try {
        await access(join(cwd, ".env.local"));
        return (
          await fetch(`http://127.0.0.1:${cloudPort}/version`, {
            signal: AbortSignal.timeout(1000),
          })
        ).ok;
      } catch {
        return false;
      }
    });
    await convex(cwd, ["env", "set", "INBOUND_EMAIL_SECRET", testKey]);
    await convex(cwd, ["env", "set", "WORKOS_CLIENT_ID", "client_e2e_placeholder"]);
    await until(async () => {
      if (!output.includes("Convex functions ready")) return false;
      try {
        return (
          (
            await fetch(endpoint, {
              method: "POST",
              headers: { Authorization: `Bearer ${testKey}` },
              body: "{}",
              signal: AbortSignal.timeout(1000),
            })
          ).status === 400
        );
      } catch {
        return false;
      }
    });
    project.provide("backend", { cwd, endpoint });
    return stop;
  } catch (error) {
    await stop();
    throw error;
  }
}
