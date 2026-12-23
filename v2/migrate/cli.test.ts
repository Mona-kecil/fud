import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { main } from "./cli.ts";
import { bindingQuery, readRaw } from "./read.ts";
import { ASOF, openWorlds, rawDump, type World, type Worlds } from "./testing.ts";
import { world } from "./world.ts";

let worlds: Worlds;
let directory: string;
beforeAll(async () => {
  worlds = await openWorlds();
  await worlds.seed(world);
});
afterAll(() => worlds.dispose());
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "fud-migrate-"));
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

const fetch = (async (_url: unknown, init?: RequestInit) => {
  const { batch } = JSON.parse(String(init?.body)) as {
    batch: Array<{ sql: string; params: string[] }>;
  };
  const results = await worlds.v1.batch(
    batch.map(({ sql, params }) => worlds.v1.prepare(sql).bind(...params)),
  );
  return Response.json({
    success: true,
    result: results.map((entry) => ({ success: true, results: entry.results })),
  });
}) as typeof globalThis.fetch;

async function cli(argv: string[], env: Record<string, string> = {}) {
  const lines: string[] = [];
  const code = await main(argv, {
    env: { CLOUDFLARE_API_TOKEN: "token-contoh", CLOUDFLARE_ACCOUNT_ID: "acct", ...env },
    fetch,
    print: (line) => lines.push(line),
  });
  return { code, out: lines.join("\n") };
}

/** Nothing a person wrote, was paid or signed in with may reach the terminal. */
const secrets = [
  /rekaan/i,
  /khayalan/i,
  /kedai/i,
  /contoh\.test/,
  /Bukti/,
  /owner-(alice|bob)/,
  /e-warung|july-start|consent-1|connection-/,
  /token-contoh|sealed/,
  /2500000|222200|333300|900000/,
];
const expectNoSecrets = (out: string) => {
  for (const secret of secrets) expect(out).not.toMatch(secret);
};

const mode = (path: string) => statSync(path).mode & 0o777;

/** A dump of the seeded V1, or of hand-made rows. */
async function writeDump(world?: World) {
  const raw = world
    ? rawDump(world, true)
    : await readRaw(bindingQuery(worlds.v1), { tokens: true, asOf: ASOF });
  const path = join(directory, "v1.json");
  writeFileSync(path, JSON.stringify(raw), { mode: 0o600 });
  return path;
}

const report = (dump: string) => JSON.parse(readFileSync(`${dump}.report.json`, "utf8"));

describe("read", () => {
  test("writes a private dump and prints counts", async () => {
    const out = join(directory, "v1.json");
    const result = await cli(["read", "--database", "db", "--out", out]);
    expect(result.code).toBe(0);
    expect(mode(out)).toBe(0o600);
    const dump = JSON.parse(readFileSync(out, "utf8"));
    expect(dump.hasTokens).toBe(false);
    expect(JSON.stringify(dump)).not.toContain("sealed");
    expect(result.out).toMatch(/^transactions 20$/m);
    expectNoSecrets(result.out);
  });

  test("--tokens carries the Gmail tokens", async () => {
    const out = join(directory, "v1.json");
    await cli(["read", "--database", "db", "--tokens", "--out", out]);
    expect(readFileSync(out, "utf8")).toContain("sealed-token-contoh");
  });

  test.each([
    ["this checkout", fileURLToPath(new URL("./v1-dump.json", import.meta.url))],
    ["the repository root", fileURLToPath(new URL("../../v1-dump.json", import.meta.url))],
  ])("refuses a path inside %s", async (_name, out) => {
    const result = await cli(["read", "--database", "db", "--out", out]);
    expect(result).toMatchObject({ code: 1, out: "error path.insideGit" });
    expect(existsSync(out)).toBe(false);
  });

  test("refuses a path inside another git repository", async () => {
    execFileSync("git", ["init", "--quiet", directory]);
    const result = await cli(["read", "--database", "db", "--out", join(directory, "v1.json")]);
    expect(result.code).toBe(1);
    expect(existsSync(join(directory, "v1.json"))).toBe(false);
  });

  test("does not overwrite a file", async () => {
    const out = join(directory, "v1.json");
    writeFileSync(out, "milik orang");
    const result = await cli(["read", "--database", "db", "--out", out]);
    expect(result).toMatchObject({ code: 1, out: "error path.exists" });
    expect(readFileSync(out, "utf8")).toBe("milik orang");
  });

  test.each([
    ["no token", { CLOUDFLARE_API_TOKEN: "" }, ["read", "--database", "db", "--out", "x"]],
    ["no database", {}, ["read", "--out", "x"]],
    ["an unknown flag", {}, ["read", "--databse", "db"]],
    ["no command", {}, []],
  ])("%s prints the usage", async (_name, env, argv) => {
    const result = await cli(argv, env);
    expect(result.code).toBe(2);
    expect(result.out).toContain("rehearse --dump");
  });

  test("--help exits clean", async () => {
    expect((await cli(["--help"])).code).toBe(0);
  });
});

describe("rehearse", () => {
  test("migrates into a private local D1, checks, and runs again", async () => {
    const dump = await writeDump();
    const result = await cli(["rehearse", "--dump", dump]);
    expect(result.out).toContain("differences 0");
    expect(result.out).toContain("second run changed nothing");
    expect(result.code).toBe(0);
    expectNoSecrets(result.out);
    const local = readdirSync(directory).find((name) => name.startsWith("rehearsal-"))!;
    expect(mode(join(directory, local))).toBe(0o700);
    expect(mode(`${dump}.report.json`)).toBe(0o600);
    expect(report(dump).differences).toEqual([]);
  });

  test("a difference exits 1 and names rule, Owner number, month and count only", async () => {
    const dump = await writeDump();
    const raw = JSON.parse(readFileSync(dump, "utf8"));
    const drifted = raw.tables.ownerDailySpending.find(
      (row: { date: string }) => row.date === "2026-06-30",
    );
    drifted.spentMinor = 333_300;
    writeFileSync(dump, JSON.stringify(raw));
    const result = await cli(["rehearse", "--dump", dump]);
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/^money\.daily Owner #1 2026-06 count \d+$/m);
    expectNoSecrets(result.out);
    expect(mode(`${dump}.report.json`)).toBe(0o600);
    expect(JSON.stringify(report(dump))).toContain("333300");
  });

  test("an unknown value exits 1 with its rule and Owner number", async () => {
    const dump = await writeDump({
      payees: [{ userId: "owner-alice", name: "WARUNG REKAAN", group: "keluarga", ownerConfirmed: 1 }],
    });
    const result = await cli(["rehearse", "--dump", dump]);
    expect(result).toMatchObject({ code: 1, out: "group.unknown Owner #1" });
    expectNoSecrets(result.out);
    expect(JSON.stringify(report(dump))).toContain("WARUNG REKAAN");
  });

  test("a row the schema rejects exits 1 without quoting it", async () => {
    const dump = await writeDump({ payees: [{ userId: "owner-alice", name: "Rekaan", extra: 1 }] });
    const result = await cli(["rehearse", "--dump", dump]);
    expect(result).toMatchObject({ code: 1, out: "error v1.decode.payees" });
    expectNoSecrets(result.out);
  });

  test("a file that is not JSON exits 1 without quoting it", async () => {
    const dump = join(directory, "v1.json");
    writeFileSync(dump, "Warung Rekaan 2500000");
    const result = await cli(["rehearse", "--dump", dump]);
    expect(result).toMatchObject({ code: 1, out: "error unexpected" });
    expectNoSecrets(result.out);
  });
});
