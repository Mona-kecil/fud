import { applyMigrations, migrations } from "./local-schema.mjs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { cpus, loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { Miniflare } from "miniflare";

/** @typedef {import("@cloudflare/workers-types").D1Database} DB */
/** @typedef {typeof import("../domain/payee").payeeKey} Key */
/** @typedef {import("../worker/home").HomeData} Home */
/** @typedef {Awaited<ReturnType<import("../worker/ledger").Ledger["dashboard"]>>} Dashboard */
/** @typedef {typeof import("../app/daily").journalFor} Journal */
/** @typedef {typeof import("../domain/spendingRules").needsTransferCheck} Transfer */
/** @typedef {typeof import("../worker/home") & Pick<typeof import("../worker/ledger"),"Ledger"> & Pick<typeof import("../worker/metrics"),"meter"> & {journalFor:Journal,needsTransferCheck:Transfer,payeeKey:Key,homeResponse:typeof import("../worker/home-response").homeResponse}} Modules */
const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const TODAY = "2026-10-20";
const MONTH = "2026-10";
const USER_ID = "bench-owner";
const MAILBOX = "bench-owner@example.invalid";
const SCALES = process.argv.slice(2).length
  ? process.argv.slice(2).map((arg) => Number(arg))
  : [1_000, 10_000, 100_000];
const MEASURED_RUNS = 7;
const WARMUP_RUNS = 2;

/** @param {number} seed */
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @param {number[]} values */
function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    median,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    min: sorted[0],
    max: sorted[sorted.length - 1],
  };
}

/** @param {number} value */
function fmtMs(value) {
  return `${value.toFixed(2)} ms`;
}

/** @param {number} value */
function fmtBytes(value) {
  return value >= 1024 ? `${(value / 1024).toFixed(1)} KiB (${value} B)` : `${value} B`;
}

async function loadModules() {
  const dir = await mkdtemp(join(tmpdir(), "fud-bench-"));
  const entry = join(dir, "entry.ts");
  const out = join(dir, "bundle.mjs");
  await writeFile(
    entry,
    `
    export { homeResponse } from ${JSON.stringify(join(ROOT, "worker/home-response.ts"))};
    export { meter } from ${JSON.stringify(join(ROOT, "worker/metrics.ts"))};
    export { homeQueries, readHome, readRevision, reconcileHome } from ${JSON.stringify(join(ROOT, "worker/home.ts"))};
    export { Ledger } from ${JSON.stringify(join(ROOT, "worker/ledger.ts"))};
    export { journalFor } from ${JSON.stringify(join(ROOT, "app/daily.ts"))};
    export { needsTransferCheck } from ${JSON.stringify(join(ROOT, "domain/spendingRules.ts"))};
    export { payeeKey } from ${JSON.stringify(join(ROOT, "domain/payee.ts"))};
    `,
  );
  await build({
    entryPoints: [entry],
    outfile: out,
    bundle: true,
    format: "esm",
    platform: "node",
  });
  const mod = await import(pathToFileURL(out).href);
  return { mod, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/** @param {Key} payeeKey */
export function buildFictionalMerchants(payeeKey) {
  const ownNames = ["Own Vault 01", "Own Vault 02", "Own Savings 03", "Own Pocket 04"];
  const savedFood = Array.from({ length: 10 }, (_, i) => `Kopi Fiksi ${i + 1}`);
  const savedBills = Array.from({ length: 6 }, (_, i) => `Utility Fiksi ${i + 1}`);
  const savedPeople = Array.from({ length: 4 }, (_, i) => `Saved Friend ${i + 1}`);
  const autoKeyword = [
    "INDOMARET FIKSI 01",
    "ALFAMART FIKSI 02",
    "TOKOPEDIA FIKSI 03",
    "STARBUCKS FIKSI 04",
    "SHELL FIKSI 05",
    "NETFLIX FIKSI 06",
    "APOTEK FIKSI 07",
    "CINEMA FIKSI 08",
  ];
  const ungrouped = Array.from({ length: 28 }, (_, i) => `Merchant Contoh ${i + 1}`);
  const savedPayees = [
    ...ownNames.map((n) => [payeeKey(n), "own"]),
    ...savedFood.map((n) => [payeeKey(n), "food"]),
    ...savedBills.map((n) => [payeeKey(n), "bills"]),
    ...savedPeople.map((n) => [payeeKey(n), "people"]),
  ];
  return { ownNames, savedFood, savedBills, savedPeople, autoKeyword, ungrouped, savedPayees };
}

/** @param {DB} db @param {number} count @param {Key} payeeKey */
async function seedDataset(db, count, payeeKey) {
  const rng = mulberry32(20261214 ^ count);
  const { ownNames, savedFood, savedBills, savedPeople, autoKeyword, ungrouped, savedPayees } =
    buildFictionalMerchants(payeeKey);
  const regularMerchants = [...savedFood, ...savedBills, ...autoKeyword, ...ungrouped];

  const endMs = Date.parse(`${TODAY}T23:59:00+07:00`);
  const spanDays = 730; // 24 months
  const startMs = endMs - spanDays * 86_400_000;

  await db.batch([
    db
      .prepare(
        `INSERT INTO gmailConnections (userId, id, emailAddress, sources, days, consentFrom, tokens, syncedThrough, lastImportedAt)
         VALUES (?, 'bench-conn', ?, '["bca"]', 730, ?, 'v1.bench.tok', ?, ?)`,
      )
      .bind(USER_ID, MAILBOX, startMs, endMs, endMs),
    db
      .prepare("INSERT INTO ownerPreferences (userId, groups) VALUES (?, ?)")
      .bind(USER_ID, JSON.stringify(["food", "groceries", "bills", "transport"])),
    ...savedPayees.map(([name, group]) =>
      db
        .prepare('INSERT INTO payees (userId, name, "group") VALUES (?, ?, ?)')
        .bind(USER_ID, name, group),
    ),
  ]);

  // Multi-row SQL inserts keep 100k fictional seeding fast and deterministic.
  const CHUNK = 250;
  /** @param {string} s */
  const sqlEsc = (s) => `'${s.replaceAll("'", "''")}'`;

  const rows = [];
  for (let i = 0; i < count; i++) {
    const r = rng();
    // Reserve the last row for a deterministic unassigned transfer on day 5 (outside top 3 active days)
    if (i === count - 1) {
      const occurredAt = Date.parse("2026-10-05T15:30:00+07:00");
      rows.push({
        id: `tx-${i}`,
        emailId: `em-${i}`,
        occurredAt,
        amountMinor: 42_500_000,
        currency: "IDR",
        direction: "debit",
        counterparty: "Penerima Fiksi Khusus",
        key: payeeKey("Penerima Fiksi Khusus"),
        parserId: "bca",
        bankTransfer: 1,
        receivedMoney: 0,
      });
      continue;
    }

    const occurredAt = Math.floor(startMs + rng() * (endMs - startMs));
    let amountMinor = (Math.floor(rng() * 120) + 10) * 100_000;
    let currency = "IDR";
    let direction = "debit";
    let counterparty = regularMerchants[Math.floor(rng() * regularMerchants.length)];
    let parserId = "bca";
    let bankTransfer = 0;
    let receivedMoney = 0;

    if (r < 0.04) {
      direction = "credit";
      amountMinor = (Math.floor(rng() * 40) + 5) * 100_000;
    } else if (r < 0.09) {
      direction = "credit";
      amountMinor = (Math.floor(rng() * 200) + 50) * 100_000;
      if (r < 0.065) {
        receivedMoney = 1;
        counterparty = "Transfer Masuk Fiksi";
      } else {
        parserId = "bca-cash";
        counterparty = "Setor Tunai Fiksi";
      }
    } else if (r < 0.14) {
      counterparty = ownNames[Math.floor(rng() * ownNames.length)];
      amountMinor = (Math.floor(rng() * 300) + 50) * 100_000;
    } else if (r < 0.17) {
      currency = rng() < 0.5 ? "USD" : "SGD";
      amountMinor = (Math.floor(rng() * 50) + 5) * 100;
    } else if (r < 0.2) {
      bankTransfer = 1;
      amountMinor = (Math.floor(rng() * 400) + 30) * 100_000;
      // Mix of saved-group and auto-group transfers so transfer check must filter properly
      counterparty =
        rng() < 0.5
          ? savedPeople[Math.floor(rng() * savedPeople.length)]
          : autoKeyword[Math.floor(rng() * autoKeyword.length)];
    }

    rows.push({
      id: `tx-${i}`,
      emailId: `em-${i}`,
      occurredAt,
      amountMinor,
      currency,
      direction,
      counterparty,
      key: payeeKey(counterparty),
      parserId,
      bankTransfer,
      receivedMoney,
    });
  }

  for (let offset = 0; offset < rows.length; offset += CHUNK) {
    const slice = rows.slice(offset, offset + CHUNK);
    const emailValues = slice
      .map(
        (row) =>
          `(${sqlEsc(USER_ID)},${sqlEsc(row.emailId)},${row.occurredAt},${sqlEsc(row.emailId)},${sqlEsc(MAILBOX)},'bca@bca.co.id','Internet Transaction Journal',${row.occurredAt},${sqlEsc(JSON.stringify({ status: "parsed", transactionId: row.id }))})`,
      )
      .join(",");
    const txValues = slice
      .map(
        (row) =>
          `(${sqlEsc(USER_ID)},${sqlEsc(row.id)},${row.occurredAt},${sqlEsc(row.emailId)},${row.amountMinor},${sqlEsc(row.currency)},${sqlEsc(row.direction)},${sqlEsc(row.counterparty)},${sqlEsc(row.key)},${row.occurredAt},${sqlEsc(row.parserId)},NULL,${row.bankTransfer},${row.receivedMoney})`,
      )
      .join(",");
    await db.batch([
      db.prepare(
        `INSERT INTO inboundEmails (userId, _id, _creationTime, gmailMessageId, mailbox, "from", subject, receivedAt, parse) VALUES ${emailValues}`,
      ),
      db.prepare(
        `INSERT INTO transactions (userId, _id, _creationTime, emailId, amountMinor, currency, direction, counterparty, payeeKey, occurredAt, parserId, reference, bankTransfer, receivedMoney) VALUES ${txValues}`,
      ),
    ]);
  }
}

/** @param {Home} home @param {Dashboard} dash @param {Journal} journalFor @param {Transfer} needsTransferCheck */
function assertParity(home, dash, journalFor, needsTransferCheck) {
  const journal = journalFor(dash.data.transactions, TODAY);
  const expectedDays = journal.days.map((day) => ({
    date: day.date,
    spentMinor: day.amountMinor === 0 ? 0 : day.amountMinor,
    count: day.transactions.length,
  }));
  const expectedTxIds = journal.days.flatMap((day, i) =>
    day.transactions.slice(0, i === 0 ? 6 : 3).map((tx) => tx._id),
  );
  const expectedTransfer =
    dash.data.transactions.find((row) => needsTransferCheck(row, dash.data.rules)) ?? null;

  if (home.spentMinor !== (dash.data.spentMinor === 0 ? 0 : dash.data.spentMinor))
    throw new Error(`spentMinor mismatch: ${home.spentMinor} vs ${dash.data.spentMinor}`);
  if (home.usualSpentMinor !== (dash.data.usualSpentMinor ?? null))
    throw new Error(
      `usualSpentMinor mismatch: ${home.usualSpentMinor} vs ${dash.data.usualSpentMinor}`,
    );
  if (JSON.stringify(home.days) !== JSON.stringify(expectedDays))
    throw new Error(
      `days mismatch: ${JSON.stringify(home.days)} vs ${JSON.stringify(expectedDays)}`,
    );
  if (JSON.stringify(home.transactions.map((t) => t._id)) !== JSON.stringify(expectedTxIds))
    throw new Error("visible transaction IDs mismatch");
  if ((home.transfer?._id ?? null) !== (expectedTransfer?._id ?? null))
    throw new Error(`transfer mismatch: ${home.transfer?._id} vs ${expectedTransfer?._id}`);
  if (home.failedToday !== dash.failedToday) throw new Error("failedToday mismatch");
  if (home.onboarded !== dash.preferences.onboarded) throw new Error("onboarded mismatch");
}

/** @param {number} scale @param {Modules} mod */
async function runScale(scale, mod) {
  const runtime = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('ok')}}",
    compatibilityDate: "2026-07-30",
    d1Databases: ["DB"],
  });
  try {
    const db = await runtime.getD1Database("DB");
    await applyMigrations(
      db,
      migrations.filter((file) => file < "0008"),
    );

    const seedStart = performance.now();
    await seedDataset(db, scale, mod.payeeKey);
    const seedMs = performance.now() - seedStart;

    const backfillStart = performance.now();
    await applyMigrations(
      db,
      migrations.filter((file) => file >= "0008"),
    );
    const backfillMs = performance.now() - backfillStart;

    const ledger = new mod.Ledger(db, USER_ID);

    // Warmup both sides equally
    for (let i = 0; i < WARMUP_RUNS; i++) {
      const dash = await ledger.dashboard(MONTH, TODAY);
      const home = await mod.readHome(db, USER_ID, TODAY);
      assertParity(home, dash, mod.journalFor, mod.needsTransferCheck);
      await mod.readRevision(db, USER_ID);
    }

    // Alternating measured runs
    const dashTimes = [];
    const homeTimes = [];
    const revTimes = [];
    let errors = 0;
    let lastDash = null;
    let lastHome = null;

    for (let i = 0; i < MEASURED_RUNS; i++) {
      try {
        const d0 = performance.now();
        lastDash = await ledger.dashboard(MONTH, TODAY);
        dashTimes.push(performance.now() - d0);

        const h0 = performance.now();
        lastHome = await mod.readHome(db, USER_ID, TODAY);
        homeTimes.push(performance.now() - h0);

        const r0 = performance.now();
        const rev = await mod.readRevision(db, USER_ID);
        revTimes.push(performance.now() - r0);

        if (rev !== lastHome.revision) throw new Error("revision mismatch");
        assertParity(lastHome, lastDash, mod.journalFor, mod.needsTransferCheck);
      } catch (err) {
        errors++;
        throw err;
      }
    }

    // Wire payload sizes (raw JSON and gzip level 6)
    const dashJson = Buffer.from(JSON.stringify(lastDash));
    const apiEnv = /** @type {import("../worker/env").Env} */ ({
      DB: db,
      VAPID_PUBLIC_KEY: "B" + "abcdefghi".repeat(9),
    });
    const wire = await mod.homeResponse(apiEnv, USER_ID, TODAY, null);
    if (!("revision" in wire)) throw new Error("Missing revision");
    const homeJson = Buffer.from(JSON.stringify(wire));
    const unchanged = await mod.homeResponse(apiEnv, USER_ID, TODAY, wire.revision);
    if (!("unchanged" in unchanged)) throw new Error("Conditional read failed");
    const sizes = [],
      times = [];
    for (let i = 0; i < 40; i++) {
      const sampleDate = new Date(Date.parse(TODAY) - i * 86400000).toISOString().slice(0, 10);
      const start = performance.now();
      const json = JSON.stringify(await mod.homeResponse(apiEnv, USER_ID, sampleDate, null));
      times.push(performance.now() - start);
      sizes.push(gzipSync(json).byteLength);
    }
    console.log(
      `Home response across 40 dates · local p95 ${fmtMs(stats(times).p95)} · gzip p95 ${fmtBytes(stats(sizes).p95)} · unchanged ${Buffer.byteLength(JSON.stringify(unchanged))} B`,
    );
    const dashGzip = gzipSync(dashJson, { level: 6 }).byteLength;
    const homeGzip = gzipSync(homeJson, { level: 6 }).byteLength;

    // Untimed D1 rows_read / query count pass
    const dashMeter = mod.meter(db);
    await new mod.Ledger(dashMeter.database, USER_ID).dashboard(MONTH, TODAY);
    const dashIo = dashMeter.stats;

    const homeMeter = mod.meter(db);
    await mod.readHome(homeMeter.database, USER_ID, TODAY);
    const homeIo = homeMeter.stats;

    const revMeter = mod.meter(db);
    await mod.readRevision(revMeter.database, USER_ID);
    const revIo = revMeter.stats;

    // Trigger write latency (insert 1 tx + toggle own payee on/off)
    const insertTimes = [];
    for (let i = 0; i < 5; i++) {
      const ts = Date.parse(`${TODAY}T23:55:0${i}+07:00`);
      const id = `bench-live-${i}`;
      const t0 = performance.now();
      await db.batch([
        db
          .prepare(
            `INSERT INTO inboundEmails (userId, _id, _creationTime, gmailMessageId, mailbox, "from", subject, receivedAt, parse)
             VALUES (?, ?, ?, ?, ?, 'bca@bca.co.id', 'Internet Transaction Journal', ?, ?)`,
          )
          .bind(
            USER_ID,
            `em-${id}`,
            ts,
            `gm-${id}`,
            MAILBOX,
            ts,
            JSON.stringify({ status: "parsed", transactionId: id }),
          ),
        db
          .prepare(
            `INSERT INTO transactions (userId, _id, _creationTime, emailId, amountMinor, currency, direction, counterparty, payeeKey, occurredAt, parserId, reference, bankTransfer, receivedMoney)
             VALUES (?, ?, ?, ?, 150000, 'IDR', 'debit', 'Kopi Fiksi 1', 'KOPI FIKSI 1', ?, 'bca', NULL, 0, 0)`,
          )
          .bind(USER_ID, id, ts, `em-${id}`, ts),
      ]);
      insertTimes.push(performance.now() - t0);
    }

    const ownToggleStart = performance.now();
    await ledger.setPayeeGroup({ counterparty: "Kopi Fiksi 1", group: "own" });
    const ownToggleMs = performance.now() - ownToggleStart;

    const reconcileStart = performance.now();
    const reconciled = await mod.reconcileHome(db, USER_ID);
    const reconcileMs = performance.now() - reconcileStart;

    // Query plans (only need once, capture on every scale to confirm stability)
    /** @param {string} sql @param {...(number|string)} params */
    const plan = async (sql, ...params) =>
      (
        await db
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .bind(...params)
          .all()
      ).results.map((r) => String(r.detail));
    const plans = {
      ...Object.fromEntries(
        await Promise.all(
          mod
            .homeQueries(USER_ID, TODAY)
            .map(async ([sql, ...params], i) => [
              "homeQuery" + (i + 1),
              await plan(sql, ...params),
            ]),
        ),
      ),
      baselineDashboardTx: await plan(
        "SELECT _id FROM transactions WHERE userId = ?1 AND occurredAt >= ?2 AND occurredAt < ?3 ORDER BY occurredAt",
        USER_ID,
        Date.parse("2025-11-01T00:00:00+07:00"),
        Date.parse(`${TODAY}T00:00:00+07:00`) + 86_400_000,
      ),
    };

    const dashStat = stats(dashTimes);
    const homeStat = stats(homeTimes);
    const revStat = stats(revTimes);
    const insStat = stats(insertTimes);

    console.log(`\n=== Scale: ${scale.toLocaleString()} fictional transactions (24 months) ===`);
    console.log(
      `Seed: ${fmtMs(seedMs)} | Home and subsequent migrations: ${fmtMs(backfillMs)} | Errors: ${errors}`,
    );
    console.log(
      `Baseline Ledger.dashboard: median ${fmtMs(dashStat.median)} (range ${fmtMs(dashStat.min)}..${fmtMs(dashStat.max)}) | rows_read=${dashIo.rowsRead} queries=${dashIo.queries} | JSON ${fmtBytes(dashJson.byteLength)} | gzip ${fmtBytes(dashGzip)}`,
    );
    console.log(
      `Projected readHome:        median ${fmtMs(homeStat.median)} (range ${fmtMs(homeStat.min)}..${fmtMs(homeStat.max)}) | rows_read=${homeIo.rowsRead} queries=${homeIo.queries} | JSON ${fmtBytes(homeJson.byteLength)} | gzip ${fmtBytes(homeGzip)}`,
    );
    console.log(
      `readRevision:              median ${fmtMs(revStat.median)} (range ${fmtMs(revStat.min)}..${fmtMs(revStat.max)}) | rows_read=${revIo.rowsRead} queries=${revIo.queries}`,
    );
    console.log(
      `Speedup: ${(dashStat.median / homeStat.median).toFixed(1)}x latency | ${(dashIo.rowsRead / Math.max(1, homeIo.rowsRead)).toFixed(1)}x fewer rows_read | ${(dashGzip / homeGzip).toFixed(1)}x smaller gzip`,
    );
    console.log(
      `Live trigger writes: tx insert median ${fmtMs(insStat.median)} | own payee toggle ${fmtMs(ownToggleMs)} | reconcileHome (${reconciled.days} days) ${fmtMs(reconcileMs)}`,
    );
    return plans;
  } finally {
    await runtime.dispose();
  }
}

async function main() {
  const { mod, cleanup } = await loadModules();
  try {
    console.log(
      `Fud Home projection benchmark | Node ${process.version} | CPUs=${cpus().length} | loadavg=${loadavg()
        .map((n) => n.toFixed(2))
        .join(",")} | runs=${MEASURED_RUNS} (+${WARMUP_RUNS} warmup)`,
    );
    let lastPlans = null;
    for (const scale of SCALES) {
      lastPlans = await runScale(scale, mod);
    }
    console.log("\n=== EXPLAIN QUERY PLAN (at max scale) ===");
    for (const [name, lines] of Object.entries(lastPlans ?? {})) {
      console.log(`- ${name}:`);
      for (const line of lines) console.log(`    ${line}`);
    }
  } finally {
    await cleanup();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
