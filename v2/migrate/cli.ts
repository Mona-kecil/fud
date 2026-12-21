// The V1 to V2 migration. `bun migrate/cli.ts --help` shows how to run it.
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { checkMigration, type Difference } from "./check.ts";
import { MigrationError } from "./errors.ts";
import { privatePath, writePrivate } from "./files.ts";
import { openLocalD1 } from "./local.ts";
import { ownerIds, ownerRows, planOwner, type OwnerPlan } from "./plan.ts";
import { httpQuery, readRaw } from "./read.ts";
import { decodeDump, tableNames } from "./v1.ts";
import { snapshot, writePlans } from "./write.ts";

const usage = `bun migrate/cli.ts read --database <id> --out <file> [--account <id>] [--tokens]
  Reads V1 from the D1 HTTP API with SELECT only. Needs CLOUDFLARE_API_TOKEN, and
  CLOUDFLARE_ACCOUNT_ID or --account. <file> must be new and outside every git repository.
  --tokens also reads the encrypted Gmail tokens, which the cutover needs.

bun migrate/cli.ts rehearse --dump <file>
  Migrates the dump into a new local V2 D1 beside it, checks it, then migrates again.
  Exit 0 means no difference. 1 means a difference or an error. 2 means a wrong command.

The terminal shows rules, Owner numbers, months and counts. Names, amounts and ids go to
<file>.report.json.`;

export type Io = {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetch?: typeof globalThis.fetch;
  readonly print: (line: string) => void;
};

/** Rules whose `row` holds no private data. */
const printableRow = new Set(["v1.http", "v1.table.unknown"]);

type ReadArgs = {
  readonly token: string;
  readonly accountId: string;
  readonly databaseId: string;
  readonly out: string;
  readonly tokens: boolean;
};

async function read({ out, tokens, ...api }: ReadArgs, io: Io) {
  const path = privatePath(out);
  if (existsSync(path)) throw new MigrationError("path.exists", out);
  const raw = await readRaw(httpQuery({ ...api, fetch: io.fetch }), { tokens, asOf: Date.now() });
  // Saved before decoding, so a row the schema rejects can be looked at.
  writePrivate(path, JSON.stringify(raw), "wx");
  const dump = decodeDump(raw);
  for (const name of tableNames) io.print(`${name} ${dump.tables[name].length}`);
  io.print(`Owners ${ownerIds(dump).length}`);
  return 0;
}

const line = ({ rule, owner, month, count }: Difference) =>
  [rule, `Owner #${owner}`, month, `count ${count}`].filter(Boolean).join(" ");

async function rehearse(path: string, report: (body: object) => void, io: Io) {
  const dump = decodeDump(JSON.parse(readFileSync(path, "utf8")));
  const plans: OwnerPlan[] = [];
  const refused: object[] = [];
  for (const [index, ownerId] of ownerIds(dump).entries()) {
    try {
      plans.push(planOwner(ownerRows(dump, ownerId)));
    } catch (error) {
      if (!(error instanceof MigrationError)) throw error;
      io.print(`${error.rule} Owner #${index + 1}`);
      refused.push({ ownerId, rule: error.rule, row: error.row, detail: error.detail });
    }
  }
  if (refused.length) {
    report({ refused });
    return 1;
  }

  const directory = mkdtempSync(join(dirname(path), "rehearsal-"));
  const local = await openLocalD1(directory);
  try {
    await writePlans(local.db, plans);
    const differences = await checkMigration(dump, local.db);
    const first = await snapshot(local.db);
    await writePlans(local.db, plans);
    const second = await snapshot(local.db);
    const changed = Object.keys(first).filter(
      (table) => JSON.stringify(first[table]) !== JSON.stringify(second[table]),
    );

    report({ differences, changedByRerun: changed });
    io.print(`Owners ${plans.length}`);
    for (const table of ["transactions", "sources", "changes"])
      io.print(`V2 ${table} ${first[table]!.length}`);
    if (dump.tables.gmailConnections.length && !dump.hasTokens)
      io.print(
        `Gmail connections not migrated, the dump has no tokens: ${dump.tables.gmailConnections.length}`,
      );
    for (const difference of differences) io.print(line(difference));
    io.print(`differences ${differences.length}`);
    io.print(changed.length ? `second run changed ${changed.join(", ")}` : "second run changed nothing");
    io.print(`local V2 D1 ${directory}`);
    return differences.length || changed.length ? 1 : 0;
  } finally {
    await local.dispose();
  }
}

export async function main(argv: ReadonlyArray<string>, io: Io): Promise<number> {
  const help = () => {
    io.print(usage);
    return 2;
  };
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        account: { type: "string" },
        database: { type: "string" },
        out: { type: "string" },
        dump: { type: "string" },
        tokens: { type: "boolean" },
        help: { type: "boolean" },
      },
    });
  } catch {
    return help();
  }
  const { values, positionals } = parsed;
  if (values.help) {
    io.print(usage);
    return 0;
  }

  const [command] = positionals;
  const token = io.env["CLOUDFLARE_API_TOKEN"];
  const accountId = values.account ?? io.env["CLOUDFLARE_ACCOUNT_ID"];
  const { database: databaseId, out, dump, tokens = false } = values;
  // Set once the path is known to be private.
  let reportPath: string | null = null;
  const report = (body: object) => {
    if (reportPath) writePrivate(reportPath, JSON.stringify(body, null, 2));
  };

  try {
    if (command === "read" && token && accountId && databaseId && out) {
      reportPath = `${privatePath(out)}.report.json`;
      return await read({ token, accountId, databaseId, out, tokens }, io);
    }
    if (command === "rehearse" && dump) {
      const path = privatePath(dump);
      reportPath = `${path}.report.json`;
      return await rehearse(path, report, io);
    }
    return help();
  } catch (error) {
    // An error from a library can quote a row, so only our own rule names are printed.
    const known = error instanceof MigrationError ? error : null;
    const rule = known?.rule ?? "unexpected";
    io.print(`error ${rule}${known && printableRow.has(rule) ? ` ${known.row}` : ""}`);
    report({
      error: rule,
      row: known?.row,
      detail: known?.detail ?? String((error as Error)?.stack ?? error),
    });
    return 1;
  }
}

if (import.meta.main) {
  // Miniflare writes the local database itself.
  process.umask(0o077);
  process.exitCode = await main(process.argv.slice(2), {
    env: process.env,
    print: (text) => console.log(text),
  });
}
