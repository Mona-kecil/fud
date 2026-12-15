import { readFile, readdir } from "node:fs/promises";
import { unstable_splitSqlQuery } from "wrangler";

const directory = new URL("../migrations/", import.meta.url);
export const migrations = (await readdir(directory))
  .filter((file) => /^\d{4}.*\.sql$/.test(file))
  .sort();

/** @param {import("@cloudflare/workers-types").D1Database} db @param {string[]} files */
export async function applyMigrations(db, files = migrations) {
  for (const file of files) {
    const sql = await readFile(new URL(file, directory), "utf8");
    // Use the same parser as Wrangler for multi-statement trigger bodies.
    await db.batch(unstable_splitSqlQuery(sql).map((statement) => db.prepare(statement)));
  }
}
