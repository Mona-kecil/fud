// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

// A deleted Transaction keeps its row so a later receipt with the same reference
// stays out. Every read goes through `liveTransactions`. Only the sites below read
// the base table, each for a reason a read cannot share.
const allowed: { file: string; sql: string; why: string }[] = [
  {
    file: "worker/ledger.ts",
    sql: "SELECT deletedAt FROM transactions WHERE userId = ? AND _id = ?",
    why: "A repeated delete must tell a deleted id from one this Owner never had.",
  },
  {
    file: "worker/ingestion.ts",
    sql: "SELECT 1 FROM transactions WHERE userId = ? AND _id = ? AND deletedAt IS NOT NULL",
    why: "A commit retry says when its Transaction was deleted instead of naming it.",
  },
  {
    file: "worker/ledger.ts",
    sql: "(SELECT _id FROM transactions WHERE userId = ? AND ${lookup})",
    why: "A reference copy must point its email at the deleted Transaction, not insert a new one.",
  },
  {
    file: "scripts/verify-live.mjs",
    sql: "SELECT COUNT(*) AS bad_provenance FROM transactions",
    why: "The provenance check covers deleted rows too.",
  },
];

const root = new URL("..", import.meta.url).pathname;
const roots = ["worker", "domain", "app", "src", "scripts"];
const source = /\.(ts|mjs|svelte)$/;
const base = /\b(?:FROM|JOIN)\s+transactions\b/gi;

function files(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : files(path);
    return source.test(entry.name) ? [path] : [];
  });
}

function found() {
  return roots.flatMap(files).flatMap((file) => {
    const text = readFileSync(join(root, file), "utf8");
    return [...text.matchAll(base)].map((match) => {
      const line = text.slice(0, match.index).split("\n").length;
      const start = text.lastIndexOf("\n", match.index) + 1;
      const end = text.indexOf("\n", match.index);
      return { file, line, text: text.slice(start, end === -1 ? undefined : end) };
    });
  });
}

test("code reads Transactions through liveTransactions, except at the sites listed here", () => {
  const unlisted = found().filter(
    ({ file, text }) => !allowed.some((site) => site.file === file && text.includes(site.sql)),
  );
  expect(
    unlisted.map(({ file, line }) => `${file}:${line}`),
    "A read of a deleted Transaction brings it back into totals and lists. Select FROM liveTransactions instead of transactions. If this site must see deleted rows, list it in tests/read-guard.test.ts with the reason.",
  ).toEqual([]);
});

test("every listed site still exists", () => {
  const sites = found();
  for (const { file, sql } of allowed)
    expect(
      sites.some((site) => site.file === file && site.text.includes(sql)),
      `${file} no longer holds: ${sql}`,
    ).toBe(true);
});
