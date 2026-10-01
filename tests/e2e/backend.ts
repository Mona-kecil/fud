import { execFile } from "node:child_process";
import { promisify } from "node:util";

export type Backend = { cwd: string; endpoint: string };
declare module "vitest" {
  interface ProvidedContext {
    backend: Backend;
  }
}

// This public fixture value is only used by the disposable local backend.
export const testKey = "fud-e2e-placeholder";
export const backendEnv: NodeJS.ProcessEnv = {
  ...process.env,
  CONVEX_AGENT_MODE: "anonymous",
  // Polling avoids EMFILE when the CLI watches dependencies on macOS.
  CHOKIDAR_USEPOLLING: "true",
  CI: "1",
};
for (const name of [
  "CONVEX_DEPLOYMENT",
  "CONVEX_DEPLOY_KEY",
  "CONVEX_SELF_HOSTED_URL",
  "CONVEX_SELF_HOSTED_ADMIN_KEY",
  "CONVEX_URL",
]) {
  delete backendEnv[name];
}
export async function convex(cwd: string, args: string[]) {
  const { stdout } = await promisify(execFile)("npx", ["--no-install", "convex", ...args], {
    cwd,
    env: backendEnv,
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}
