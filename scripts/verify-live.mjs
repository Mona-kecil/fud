import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";

const stagingOrigin = process.env.FUD_STAGING_ORIGIN ?? "https://preview.fud.monosodiums.com";
const requireGemini = process.argv.includes("--require-gemini");
const skipD1 = process.argv.includes("--skip-d1");

const LEGACY_TABLES = [
  "chatTurns",
  "askAccess",
  "merchantNames",
  "merchantTypes",
  "merchantAccess",
  "receiptAttempts",
  "aiUsage",
  "apiMetrics",
  "backgroundMetrics",
];

function wranglerBin() {
  return path.resolve("node_modules/.bin/wrangler");
}

function readWranglerAuth() {
  const tokenFromEnv = process.env.CLOUDFLARE_API_TOKEN?.trim();
  const accountFromEnv = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (tokenFromEnv && accountFromEnv) return { token: tokenFromEnv, accountId: accountFromEnv };

  const cfgPath = path.join(os.homedir(), ".config/.wrangler/config/default.toml");
  const token =
    tokenFromEnv ??
    (fs.existsSync(cfgPath)
      ? fs.readFileSync(cfgPath, "utf8").match(/^\s*oauth_token\s*=\s*"([^"]+)"/m)?.[1]
      : undefined);

  let accountId = accountFromEnv;
  if (!accountId && token) {
    const out = execFileSync(wranglerBin(), ["whoami"], { encoding: "utf8" });
    accountId = out.match(/\b([0-9a-f]{32})\b/)?.[1];
  }
  if (!token || !accountId) {
    throw new Error(
      "Missing Cloudflare auth. Log in with `wrangler login` or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.",
    );
  }
  return { token, accountId };
}

function d1Query(sql) {
  const raw = execFileSync(
    wranglerBin(),
    [
      "d1",
      "execute",
      "fud-staging",
      "--config",
      "wrangler.jsonc",
      "--env",
      "staging",
      "--remote",
      "--json",
      "--command",
      sql,
    ],
    { encoding: "utf8" },
  );
  const parsed = JSON.parse(raw);
  return parsed[0]?.results ?? [];
}

function samplePdfBytes() {
  const content =
    "BT /F1 18 Tf 50 720 Td (KOPI KENANGAN SUDIRMAN) Tj 0 -28 Td (Tanggal: 15 Desember 2026) Tj 0 -28 Td (1x Es Kopi Susu Rp 24.000) Tj 0 -28 Td (1x Roti Coklat Rp 14.000) Tj 0 -28 Td (TOTAL QRIS: Rp 38.000) Tj ET";
  const objs = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 400 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj\n",
    "4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
    `5 0 obj << /Length ${Buffer.byteLength(content)} >> stream\n${content}\nendstream endobj\n`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += obj;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(pdf));
}

async function loadAiModule() {
  const bundle = await build({
    entryPoints: ["worker/ai-extract.ts"],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
  });
  const encoded = Buffer.from(bundle.outputFiles[0].text).toString("base64");
  return import(`data:text/javascript;base64,${encoded}`);
}

async function checkStagingHttp() {
  const expected = [
    ["/", 200],
    ["/demo", 404],
    ["/operations", 404],
    ["/api/fud/home", 401],
  ];
  for (const [route, status] of expected) {
    const res = await fetch(`${stagingOrigin}${route}`, { redirect: "manual" });
    assert.equal(res.status, status, `${route} expected HTTP ${status}, got ${res.status}`);
  }
  console.log(`PASS staging HTTP (${stagingOrigin}): /, /demo, /operations, /api/fud/home`);
}

function checkStagingD1() {
  const objects = d1Query(
    "SELECT type, name FROM sqlite_master WHERE type IN ('table','trigger') ORDER BY type, name",
  );
  const tables = new Set(objects.filter((r) => r.type === "table").map((r) => r.name));
  const triggers = new Set(objects.filter((r) => r.type === "trigger").map((r) => r.name));

  for (const gone of LEGACY_TABLES) {
    assert.ok(!tables.has(gone), `Legacy table ${gone} should be dropped`);
  }
  assert.ok(tables.has("ingestionSources"), "ingestionSources table missing");
  assert.ok(triggers.has("home_tx_insert"), "home_tx_insert trigger missing");
  assert.ok(triggers.has("home_source_before_delete"), "home_source_before_delete trigger missing");

  const [{ bad_provenance }] = d1Query(
    "SELECT COUNT(*) AS bad_provenance FROM transactions WHERE (emailId IS NULL AND sourceId IS NULL) OR (emailId IS NOT NULL AND sourceId IS NOT NULL)",
  );
  assert.equal(bad_provenance, 0, "Transactions must satisfy emailId XOR sourceId");

  const [{ daily_tx, total_tx }] = d1Query(
    "SELECT COALESCE((SELECT SUM(txCount) FROM ownerDailySpending), 0) AS daily_tx, (SELECT COUNT(*) FROM transactions) AS total_tx",
  );
  assert.equal(daily_tx, total_tx, `Daily rollup (${daily_tx}) != transactions (${total_tx})`);
  console.log(`PASS staging D1: ${total_tx} transactions, 0 bad provenance, 9 legacy tables gone`);
}

async function checkLiveClef(aiMod) {
  const { token, accountId } = readWranglerAuth();
  const liveAi = {
    async run(model, input) {
      const res = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify(input),
        },
      );
      if (!res.ok) throw new Error(`Workers AI HTTP ${res.status}`);
      return res.json();
    },
  };

  const cases = [
    ["KLINIK GIGI SEHAT", 35_000_000, "health"],
    ["WARUNG SATE PAK BUDI", 4_500_000, "food"],
    ["PT MAJU JAYA ABADI", 15_000_000, null],
  ];
  for (const [counterparty, amountMinor, expectedGroup] of cases) {
    const out = await aiMod.suggestGroupWithClef({ AI: liveAi }, counterparty, {
      amountMinor,
      currency: "IDR",
    });
    assert.equal(
      out?.groupId ?? null,
      expectedGroup,
      `Clef ${counterparty}: expected ${expectedGroup}, got ${JSON.stringify(out)}`,
    );
  }
  console.log("PASS live Workers AI (@cf/cloudflare/clef-flash): 3/3 merchants matched");
}

function readGeminiKey() {
  if (process.env.GEMINI_API_KEY?.trim()) return process.env.GEMINI_API_KEY.trim();
  const keyFile = process.env.GEMINI_API_KEY_FILE?.trim();
  if (keyFile && fs.existsSync(keyFile)) return fs.readFileSync(keyFile, "utf8").trim();
  return null;
}

async function checkLiveGemini(aiMod) {
  const key = readGeminiKey();
  if (!key) {
    if (requireGemini) {
      throw new Error("GEMINI_API_KEY (or GEMINI_API_KEY_FILE) is required with --require-gemini.");
    }
    console.log("SKIP live Gemini: set GEMINI_API_KEY or GEMINI_API_KEY_FILE to verify");
    return;
  }

  const t0 = Date.now();
  const pdfResult = await aiMod.extractWithGemini(
    { GEMINI_API_KEY: key },
    { bytes: samplePdfBytes(), mimeType: "application/pdf", kind: "receipt_image" },
    { jakartaToday: "2026-12-16" },
  );
  assert.equal(pdfResult.amountMinor, 3_800_000);
  assert.equal(pdfResult.currency, "IDR");
  assert.equal(pdfResult.direction, "debit");
  assert.equal(pdfResult.occurredDate, "2026-12-15");
  assert.equal(pdfResult.suggestedGroupId, "food");
  assert.match(pdfResult.counterparty, /kopi kenangan/i);
  console.log(`PASS live Gemini PDF (${Date.now() - t0} ms): ${pdfResult.counterparty}`);
}

const aiMod = await loadAiModule();
await checkStagingHttp();
if (!skipD1) checkStagingD1();
await checkLiveClef(aiMod);
await checkLiveGemini(aiMod);
console.log("Live verification complete.");
