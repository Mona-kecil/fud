import type { D1Database } from "@cloudflare/workers-types";
import { Miniflare } from "miniflare";
import { applyMigrations } from "../store/d1/harness.ts";

/** A new V2 D1 on this machine, kept under `directory`. */
export async function openLocalD1(directory: string) {
  const miniflare = new Miniflare({
    modules: true,
    script: "export default { fetch: () => new Response() }",
    d1Databases: ["DB"],
    d1Persist: directory,
  });
  const db = (await miniflare.getD1Database("DB")) as unknown as D1Database;
  await applyMigrations(db);
  return { db, dispose: () => miniflare.dispose() };
}
