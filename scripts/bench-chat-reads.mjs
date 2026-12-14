import { applyMigrations } from "./local-schema.mjs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { cpus, loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { Miniflare } from "miniflare";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const TODAY = "2026-10-24";
const MONTH = "2026-10";
const NOW_MS = Date.parse("2026-10-24T13:30:00Z");
const OWNER_A = "bench-owner-a";
const OWNER_B = "bench-owner-b";
const WARMUP_RUNS = 1;
const MEASURED_RUNS = 5;

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { median, min: sorted[0], max: sorted[sorted.length - 1] };
}

async function loadModules() {
  const dir = await mkdtemp(join(tmpdir(), "fud-chat-bench-"));
  const entry = join(dir, "entry.ts");
  const out = join(dir, "bundle.mjs");
  await writeFile(
    entry,
    `
    export { askAgent } from ${JSON.stringify(join(ROOT, "worker/agent.ts"))};
    export { setAskAccess } from ${JSON.stringify(join(ROOT, "worker/ask-access.ts"))};
    export { agentConfig } from ${JSON.stringify(join(ROOT, "worker/sumopod.ts"))};
    export { runQuery } from ${JSON.stringify(join(ROOT, "worker/query.ts"))};
    export { meter } from ${JSON.stringify(join(ROOT, "worker/metrics.ts"))};
    export { readHome } from ${JSON.stringify(join(ROOT, "worker/home.ts"))};
    export { Ledger } from ${JSON.stringify(join(ROOT, "worker/ledger.ts"))};
    export { payeeKey } from ${JSON.stringify(join(ROOT, "domain/payee.ts"))};
    `,
  );
  await build({
    entryPoints: [entry],
    outfile: out,
    bundle: true,
    format: "esm",
    platform: "node",
    external: ["web-push"],
  });
  const mod = await import(pathToFileURL(out).href);
  return { mod, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

const GROUPS = [
  "food",
  "groceries",
  "transport",
  "shopping",
  "bills",
  "subscriptions",
  "health",
  "entertainment",
  "personal",
  "travel",
  "gifts",
  "other",
];

function buildMerchantCatalog() {
  const own = ["OWN VAULT 01", "OWN VAULT 02", "OWN SAVINGS 03", "OWN POCKET 04"];
  const saved = [];
  for (let i = 0; i < 399; i++) {
    const group = GROUPS[i % GROUPS.length];
    const prefix = group === "food" ? "KOPI BENCH" : `MERCHANT ${group.toUpperCase()}`;
    saved.push([`${prefix} ${String(i + 1).padStart(3, "0")}`, group]);
  }
  const keywordAuto = [
    "WARUNG SOTO 01",
    "WARUNG SOTO 02",
    "WARUNG NASI 03",
    "WARUNG BAKSO 04",
    "CAFE SENJA 05",
    "KOPI MALAM 06",
    "BAKERY PAGI 07",
    "RESTO LAUT 08",
    "INDOMARET CABANG 09",
    "ALFAMART CABANG 10",
    "ALFAMIDI CABANG 11",
    "SUPERINDO CABANG 12",
    "LAWSON CABANG 13",
    "GRAB TRIP 14",
    "GOJEK TRIP 15",
    "SHELL SPBU 16",
    "PERTAMINA SPBU 17",
    "PARKIR GEDUNG 18",
    "TOKOPEDIA ORDER 19",
    "UNIQLO OUTLET 20",
    "APOTEK SEHAT 21",
    "KLINIK UTAMA 22",
    "TRAVELOKA BOOKING 23",
    "PLN LISTRIK 24",
    "TELKOMSEL DATA 25",
    "NETFLIX BILLING 26",
    "SPOTIFY BILLING 27",
    "GYM FITNESS 28",
    "CINEMA XXI 29",
    "BPJS IURAN 30",
  ];
  const ungrouped = Array.from(
    { length: 33 },
    (_, i) => `TOKO BEBAS ${String(i + 1).padStart(2, "0")}`,
  );
  return {
    own,
    saved,
    keywordAuto,
    ungrouped,
    allNames: [...own, ...saved.map(([name]) => name), ...keywordAuto, ...ungrouped],
  };
}

async function seedOwner(db, userId, txCount, catalog, rng, payeeKey) {
  const startMs = Date.parse("2025-09-01T00:00:00+07:00");
  const endMs = Date.parse("2026-10-24T23:59:59+07:00");
  const span = endMs - startMs;

  const emailId = `${userId}-email-0`;
  await db
    .prepare(
      `INSERT INTO inboundEmails (userId,_id,_creationTime,gmailMessageId,mailbox,"from",subject,receivedAt,parse)
       VALUES (?,?,0,?,?,?,?,?,'{"status":"unrecognized"}')`,
    )
    .bind(userId, emailId, `${userId}-msg-0`, `${userId}@example.invalid`, "bank@example.invalid", "Receipt", startMs)
    .run();

  const payeeRows = [
    ...catalog.own.map((name) => [payeeKey(name), "own"]),
    ...catalog.saved.map(([name, group]) => [payeeKey(name), group]),
  ];
  for (let i = 0; i < payeeRows.length; i += 80) {
    await db.batch(
      payeeRows.slice(i, i + 80).map(([name, group]) =>
        db
          .prepare('INSERT INTO payees (userId, name, "group", ownerConfirmed) VALUES (?, ?, ?, 1)')
          .bind(userId, name, group),
      ),
    );
  }

  // Ensure every merchant appears at least once so distinctPayees matches production (~466).
  const statements = [];
  for (let i = 0; i < txCount; i++) {
    const name =
      i < catalog.allNames.length
        ? catalog.allNames[i]
        : catalog.allNames[Math.floor(rng() * catalog.allNames.length)];
    const key = payeeKey(name);
    // Keep last 8 transactions on TODAY so "today" and "this_week" are always non-empty.
    const occurredAt =
      i >= txCount - 8
        ? Date.parse("2026-10-24T08:00:00+07:00") + (i - (txCount - 8)) * 3600_000
        : startMs + Math.floor(rng() * span);
    const roll = rng();
    const isUsd = roll < 0.01;
    const isIncoming = !isUsd && roll >= 0.01 && roll < 0.05;
    const isRefund = !isUsd && !isIncoming && roll >= 0.05 && roll < 0.08;
    const direction = isIncoming || isRefund ? "credit" : "debit";
    const receivedMoney = isIncoming ? 1 : 0;
    const currency = isUsd ? "USD" : "IDR";
    const amountMinor = isUsd
      ? (10 + Math.floor(rng() * 50)) * 100
      : (15_000 + Math.floor(rng() * 485_000)) * 100;
    statements.push(
      db
        .prepare(
          `INSERT INTO transactions
           (userId,_id,_creationTime,emailId,amountMinor,currency,direction,counterparty,payeeKey,occurredAt,parserId,receivedMoney)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .bind(
          userId,
          `${userId}-tx-${i}`,
          occurredAt,
          emailId,
          amountMinor,
          currency,
          direction,
          name,
          key,
          occurredAt,
          "bca",
          receivedMoney,
        ),
    );
  }
  for (let i = 0; i < statements.length; i += 80) {
    await db.batch(statements.slice(i, i + 80));
  }
}

const TURNS = [
  {
    name: "t1_month_overview",
    rounds: [
      [
        { measures: ["spent"], filter: { period: "2026-10" } },
        {
          measures: ["spent", "count"],
          dimensions: ["category"],
          filter: { period: "2026-10" },
          compare: "previous_period_to_date",
        },
      ],
      [
        {
          measures: ["count", "spent"],
          dimensions: ["transaction"],
          filter: { period: "2026-10" },
          orderBy: { by: "amount", dir: "desc" },
          limit: 5,
        },
      ],
    ],
  },
  {
    name: "t2_yearly_trends",
    rounds: [
      [
        { measures: ["spent", "count"], dimensions: ["month"], filter: { period: "last_12_months" } },
        {
          measures: ["spent"],
          dimensions: ["category"],
          filter: { period: "last_365_days" },
          compare: "previous_period",
        },
      ],
    ],
  },
  {
    name: "t3_median_and_weekday",
    rounds: [
      [
        { measures: ["spent", "median"], dimensions: ["day"], filter: { period: "last_3_months" } },
        {
          measures: ["spent", "avg_spent"],
          dimensions: ["weekday"],
          filter: { period: "last_30_days" },
          compare: "previous_period",
        },
      ],
    ],
  },
  {
    name: "t4_category_drilldown",
    rounds: [
      [
        {
          measures: ["spent", "count"],
          dimensions: ["merchant"],
          filter: { period: "last_365_days", category: "Makan & minum" },
          limit: 20,
        },
        {
          measures: ["count", "spent"],
          dimensions: ["transaction"],
          filter: { period: "last_365_days", category: "Makan & minum" },
          limit: 20,
        },
      ],
    ],
  },
  {
    name: "t5_merchant_and_incoming",
    rounds: [
      [
        {
          measures: ["spent", "count", "avg_spent"],
          filter: { period: "last_365_days", merchant: "kopi" },
        },
        {
          measures: ["incoming", "count"],
          filter: { period: "2026-10", direction: "incoming" },
        },
      ],
    ],
  },
  {
    name: "t6_heavy_multiround",
    rounds: [
      [
        { measures: ["spent"], dimensions: ["month"], filter: { period: "last_12_months" } },
        {
          measures: ["spent", "count"],
          dimensions: ["category"],
          filter: { period: "last_12_months" },
        },
      ],
      [
        { measures: ["spent"], dimensions: ["day"], filter: { period: "this_week" } },
        {
          measures: ["spent", "count"],
          dimensions: ["hour"],
          filter: { period: "last_365_days", min_amount: 100000 },
        },
      ],
    ],
  },
];

async function runTurn(mod, rawDb, turn) {
  const { database, stats } = mod.meter(rawDb);
  const env = {
    DB: database,
    SUMOPOD_API_KEY: "bench-key",
    SUMOPOD_MODEL: "deepseek-bench",
    FUD_AGENT_OWNER_ID: OWNER_A,
    FUD_AI_DAILY_CALLS: "10000",
    FUD_AI_MONTHLY_CALLS: "100000",
  };
  const queue = [
    ...turn.rounds.map((specs, roundIndex) => ({
      finish_reason: "tool_calls",
      message: {
        content: null,
        tool_calls: specs.map((spec, specIndex) => ({
          id: `r${roundIndex}-c${specIndex}`,
          type: "function",
          function: { name: "query", arguments: JSON.stringify(spec) },
        })),
      },
    })),
    { finish_reason: "stop", message: { content: "Selesai." } },
  ];
  const toolOutputs = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init.body));
    const lastMessages = body.messages.filter((m) => m.role === "tool");
    if (lastMessages.length) {
      toolOutputs.length = 0;
      for (const m of lastMessages) toolOutputs.push(JSON.parse(m.content));
    }
    const next = queue.shift();
    return Response.json({ choices: [next], usage: { prompt_tokens: 10, completion_tokens: 5 } });
  };
  const start = performance.now();
  try {
    const result = await mod.askAgent(
      mod.agentConfig(env, OWNER_A),
      database,
      OWNER_A,
      { question: turn.name },
      NOW_MS,
    );
    const ms = performance.now() - start;
    const errors = toolOutputs.filter((out) => out && "error" in out).length;
    return { stats, ms, errors, toolOutputs, evidenceCount: result.evidence.length };
  } finally {
    globalThis.fetch = origFetch;
  }
}

async function runOnce(mod, rawDb) {
  // Easy contrast: single "today" query
  const contrastMeter = mod.meter(rawDb);
  const contrastStart = performance.now();
  const contrastOut = await mod.runQuery(contrastMeter.database, OWNER_A, TODAY, {
    measures: ["spent"],
    filter: { period: "today" },
  });
  const contrastMs = performance.now() - contrastStart;

  // Primary workload: 6 multi-round chat turns
  const perTurn = [];
  let chatRowsRead = 0;
  let chatQueries = 0;
  let chatMs = 0;
  let errors = "error" in contrastOut ? 1 : 0;
  let totalResultRows = "rows" in contrastOut ? contrastOut.rows.length : 0;
  const outputs = { contrast_today: contrastOut };

  for (const turn of TURNS) {
    const res = await runTurn(mod, rawDb, turn);
    chatRowsRead += res.stats.rowsRead;
    chatQueries += res.stats.queries;
    chatMs += res.ms;
    errors += res.errors;
    for (const out of res.toolOutputs) {
      if (out && Array.isArray(out.rows)) totalResultRows += out.rows.length;
    }
    outputs[turn.name] = res.toolOutputs;
    perTurn.push({
      name: turn.name,
      rowsRead: res.stats.rowsRead,
      queries: res.stats.queries,
      ms: Number(res.ms.toFixed(2)),
    });
  }

  // Secondary endpoints
  const homeMeter = mod.meter(rawDb);
  const homeData = await mod.readHome(homeMeter.database, OWNER_A, TODAY);
  const dashMeter = mod.meter(rawDb);
  const dashData = await new mod.Ledger(dashMeter.database, OWNER_A).dashboard(MONTH, TODAY);
  const histMeter = mod.meter(rawDb);
  const histData = await new mod.Ledger(histMeter.database, OWNER_A).history(TODAY);

  outputs.secondary = {
    homeSpent: homeData.spentMinor,
    homeTxCount: homeData.transactions.length,
    dashSpent: dashData.data.totalMinor,
    histCount: histData.length,
  };

  return {
    contrastTodayRowsRead: contrastMeter.stats.rowsRead,
    contrastTodayQueries: contrastMeter.stats.queries,
    contrastTodayMs: contrastMs,
    chatRowsRead,
    chatQueries,
    chatMs,
    homeRowsRead: homeMeter.stats.rowsRead,
    dashRowsRead: dashMeter.stats.rowsRead,
    histRowsRead: histMeter.stats.rowsRead,
    errors,
    totalResultRows,
    perTurn,
    outputs,
  };
}

function firstDiff(actual, expected, path = "$") {
  if (Object.is(actual, expected)) return null;
  if (typeof actual !== typeof expected || actual === null || expected === null) {
    return `${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
  }
  if (Array.isArray(actual) !== Array.isArray(expected)) {
    return `${path}: array mismatch`;
  }
  if (Array.isArray(actual)) {
    if (actual.length !== expected.length) {
      return `${path}.length: expected ${expected.length}, got ${actual.length}`;
    }
    for (let i = 0; i < actual.length; i++) {
      const diff = firstDiff(actual[i], expected[i], `${path}[${i}]`);
      if (diff) return diff;
    }
    return null;
  }
  if (typeof actual === "object") {
    const aKeys = Object.keys(actual).sort();
    const eKeys = Object.keys(expected).sort();
    if (JSON.stringify(aKeys) !== JSON.stringify(eKeys)) {
      return `${path}: keys expected ${JSON.stringify(eKeys)}, got ${JSON.stringify(aKeys)}`;
    }
    for (const key of eKeys) {
      const diff = firstDiff(actual[key], expected[key], `${path}.${key}`);
      if (diff) return diff;
    }
    return null;
  }
  return `${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
}

async function main() {
  const args = process.argv.slice(2);
  const writeGoldenIdx = args.indexOf("--write-golden");
  const checkGoldenIdx = args.indexOf("--check-golden");
  const writeGoldenPath = writeGoldenIdx >= 0 ? args[writeGoldenIdx + 1] : null;
  const checkGoldenPath = checkGoldenIdx >= 0 ? args[checkGoldenIdx + 1] : null;

  const { mod, cleanup } = await loadModules();
  const runtime = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response()}}",
    d1Databases: ["DB"],
  });
  try {
    const rawDb = await runtime.getD1Database("DB");
    await applyMigrations(rawDb);
    const catalog = buildMerchantCatalog();
    const rng = mulberry32(20261215);
    await seedOwner(rawDb, OWNER_A, 2800, catalog, rng, mod.payeeKey);
    await seedOwner(rawDb, OWNER_B, 400, catalog, rng, mod.payeeKey);
    await mod.setAskAccess(
      { DB: rawDb, SUMOPOD_API_KEY: "bench-key", SUMOPOD_MODEL: "deepseek-bench", FUD_AGENT_OWNER_ID: OWNER_A },
      OWNER_A,
      { generation: 0, mode: "supervised" },
    );

    const counts = await rawDb
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM transactions WHERE userId=?) AS txA,
          (SELECT COUNT(DISTINCT payeeKey) FROM transactions WHERE userId=?) AS distinctPayeesA,
          (SELECT COUNT(*) FROM payees WHERE userId=?) AS payeesA,
          (SELECT COUNT(*) FROM transactions WHERE userId=?) AS txB`,
      )
      .bind(OWNER_A, OWNER_A, OWNER_A, OWNER_B)
      .first();

    for (let i = 0; i < WARMUP_RUNS; i++) await runOnce(mod, rawDb);

    const runs = [];
    for (let i = 0; i < MEASURED_RUNS; i++) runs.push(await runOnce(mod, rawDb));

    const latestOutputs = JSON.parse(JSON.stringify(runs.at(-1).outputs));
    if (writeGoldenPath) {
      await writeFile(writeGoldenPath, JSON.stringify(latestOutputs, null, 2));
    }
    let goldenDiff = null;
    if (checkGoldenPath) {
      const expected = JSON.parse(await readFile(checkGoldenPath, "utf8"));
      goldenDiff = firstDiff(latestOutputs, expected);
    }

    const totalErrors = runs.reduce((sum, r) => sum + r.errors, 0);
    const report = {
      machine: { cores: cpus().length, loadavg: loadavg().map((n) => Number(n.toFixed(2))) },
      dataset: counts,
      runs: MEASURED_RUNS,
      errors: totalErrors,
      goldenMatch: goldenDiff === null,
      ...(goldenDiff ? { goldenDiff } : {}),
      workDone: {
        turnsPerRun: TURNS.length,
        queryCallsPerRun: TURNS.reduce((n, t) => n + t.rounds.flat().length, 0),
        resultRowsPerRun: runs[0].totalResultRows,
      },
      contrastToday: {
        rowsRead: summarize(runs.map((r) => r.contrastTodayRowsRead)),
        queries: runs[0].contrastTodayQueries,
        ms: summarize(runs.map((r) => Number(r.contrastTodayMs.toFixed(2)))),
      },
      chatWorkload: {
        rowsRead: summarize(runs.map((r) => r.chatRowsRead)),
        queries: summarize(runs.map((r) => r.chatQueries)),
        ms: summarize(runs.map((r) => Number(r.chatMs.toFixed(2)))),
        perTurn: runs[0].perTurn,
      },
      secondary: {
        homeRowsRead: summarize(runs.map((r) => r.homeRowsRead)),
        dashboardRowsRead: summarize(runs.map((r) => r.dashRowsRead)),
        historyRowsRead: summarize(runs.map((r) => r.histRowsRead)),
      },
    };
    console.log(JSON.stringify(report, null, 2));
    if (totalErrors > 0 || goldenDiff !== null) process.exitCode = 1;
  } finally {
    await runtime.dispose();
    await cleanup();
  }
}

await main();
