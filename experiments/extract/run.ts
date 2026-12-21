import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { pairByBestAgreement, type Item, type Pair, type Scored } from "./compare";
import { jakartaDate } from "./dates";
import { fixtures, type Fixture } from "./fixtures";
import { callGemini, type GeminiCall } from "./gemini";
import { ground, printedInText, type Grounding } from "./ground";
import { htmlToText } from "./html-to-text";
import { OWNERS } from "./owners";
import { priceOn, pricingCheckedOn, pricingSource } from "./pricing";
import { DEFAULT_MODEL, emailPrompt, PROMPT_VERSION, roles, type RawItem } from "./prompt";
import { redact, redactSender } from "./redact";
import { normalizeName, resolveItem, type Resolved } from "./resolve";
import { splitFixtures, type Half } from "./split";
import { expectedFor, type Expected } from "./v1";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string, fallback: string) => {
  const at = args.lastIndexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : fallback;
};
const halfChoices = ["tune", "test", "all"] as const;
const halfOption = option("half", "tune");
if (!(halfChoices as readonly string[]).includes(halfOption)) throw new Error(`--half must be one of ${halfChoices.join(", ")}; got ${halfOption}`);
const MODELS = option("models", `${DEFAULT_MODEL},gemini-3.5-flash`).split(",");
const HALF = halfOption as Half | "all";
const RUN_DATE = new Date().toISOString().slice(0, 10);
const RUNS = Number(option("runs", "2"));
const CONCURRENCY = Number(option("concurrency", "4"));
const ONLY = option("only", "");
const ownersOption = option("owners", process.env.OWNER_NAMES ?? "");
const owners = ownersOption ? ownersOption.split(",") : OWNERS;
const out = new URL("./out/", import.meta.url);
mkdirSync(out, { recursive: true });

const halves = splitFixtures(fixtures.map((f) => f.name));
writeFileSync(new URL("split.json", out), JSON.stringify(Object.fromEntries(halves), null, 1));

const jakartaIso = (ms: number) => `${new Date(ms + 7 * 3_600_000).toISOString().slice(0, 19)}+07:00`;

type Prepared = {
  fixture: Fixture;
  half: Half;
  expected: Expected;
  text: string;
  redacted: string;
  masks: ReturnType<typeof redact>["masks"];
  prompt: string;
};

function prepare(fixture: Fixture): Prepared {
  const { email } = fixture;
  const text = email.html ? htmlToText(email.html) : (email.text ?? "");
  const redaction = redact(text);
  const prompt = emailPrompt(
    { from: redactSender(email.from), subject: redact(email.subject).text, receivedAtIso: jakartaIso(email.receivedAt) },
    redaction.text,
  );
  return { fixture, half: halves.get(fixture.name)!, expected: expectedFor(fixture), text, redacted: redaction.text, masks: redaction.masks, prompt };
}

const prepared = fixtures
  .filter((f) => f.name.includes(ONLY))
  .map(prepare)
  .filter((p) => HALF === "all" || p.half === HALF);

if (flag("dry")) {
  const count = (h: Half) => prepared.filter((p) => p.half === h).length;
  console.log(`prompt ${PROMPT_VERSION}; owners ${JSON.stringify(owners)}; split tune ${count("tune")} test ${count("test")}`);
  for (const p of prepared) {
    if (p.fixture.name === option("show", "")) console.log(p.prompt);
    console.log(`${p.half} ${p.fixture.name.padEnd(34)} chars ${String(p.redacted.length).padStart(5)} masks ${p.masks.map((m) => m.kind).join(",") || "-"}`);
  }
  process.exit(0);
}

type Saved = GeminiCall & { promptHash: string };

async function run(model: string, p: Prepared, n: number): Promise<Saved> {
  const promptHash = createHash("sha256").update(p.prompt).digest("hex").slice(0, 12);
  const dir = new URL(`calls/${PROMPT_VERSION}-${model}/`, out);
  mkdirSync(dir, { recursive: true });
  const file = new URL(`${p.fixture.name}.${n}.json`, dir);
  if (!flag("fresh") && existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, "utf8")) as Saved;
    if (saved.promptHash === promptHash) return saved;
  }
  const saved = { ...(await callGemini(p.prompt, model)), promptHash };
  writeFileSync(file, JSON.stringify(saved, null, 1));
  return saved;
}

async function pool<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await work(items[index]);
      }
    }),
  );
  return results;
}

function validRaw(value: unknown): { items: RawItem[]; invalid: number } {
  if (!Array.isArray(value)) return { items: [], invalid: 1 };
  const items: RawItem[] = [];
  let invalid = 0;
  for (const raw of value as RawItem[]) {
    const ok =
      raw &&
      typeof raw.amountText === "string" &&
      (raw.direction === "in" || raw.direction === "out") &&
      Array.isArray(raw.parties) &&
      raw.parties.every((party) => typeof party?.text === "string" && roles.includes(party.role));
    if (ok) items.push(raw);
    else invalid += 1;
  }
  return { items, invalid };
}

type Entry = { raw: RawItem; resolved?: Resolved; error?: string; grounding: Grounding };
type RunResult = { call: Saved; entries: Entry[]; invalid: number; scored: Scored; conventions: string[]; real: Real };

function conventionOf(p: Prepared, pair: Pair, field: "counterparty" | "date"): string | null {
  const group = p.fixture.group;
  if (field === "date") return group === "apple" ? "apple: V1 dates the forwarded header, Gemini may take the receipt date" : null;
  const v1 = pair.expected.counterparty;
  if (normalizeName(v1) === "" ) return null;
  if (owners.some((o) => normalizeName(o) === normalizeName(v1))) return `V1 names the Owner (${v1})`;
  if (!printedInText(p.redacted, v1)) return `V1 invents "${v1}", the email never prints it`;
  return null;
}

type Real = { verdict: "exact" | "fuzzy" | "partial" | "count"; wrong: string[] };

function realVerdict(p: Prepared, scored: Scored): { real: Real; conventions: string[] } {
  const conventions: string[] = [];
  const wrong = new Set<string>();
  let fuzzy = false;
  for (const pair of scored.pairs) {
    const f = pair.fields;
    if (!f.amount) wrong.add("amount");
    if (!f.direction) wrong.add("direction");
    if (!f.date) {
      const c = conventionOf(p, pair, "date");
      if (c) conventions.push(c);
      else wrong.add("date");
    }
    if (f.counterparty === "miss") {
      const c = conventionOf(p, pair, "counterparty");
      if (c) conventions.push(c);
      else wrong.add("counterparty");
    } else if (f.counterparty === "fuzzy") fuzzy = true;
    if (f.reference === "mismatch") wrong.add("reference");
  }
  const countOk = !scored.v1Only.length && !scored.geminiOnly.length;
  const verdict = !countOk ? "count" : wrong.size ? "partial" : fuzzy ? "fuzzy" : "exact";
  return { real: { verdict, wrong: [...wrong] }, conventions };
}

function scoreRun(p: Prepared, call: Saved): RunResult {
  const { items: rawItems, invalid } = validRaw(call.items);
  const entries: Entry[] = rawItems.map((raw) => {
    try {
      const resolved = resolveItem(raw, { receivedAt: p.fixture.email.receivedAt, owners });
      return { raw, resolved, grounding: ground(raw, resolved.party.text, p.redacted) };
    } catch (error) {
      return { raw, error: (error as Error).message, grounding: ground(raw, null, p.redacted) };
    }
  });
  const got = entries
    .filter((e) => e.resolved)
    .map((e) => ({
      item: {
        amountMinor: e.resolved!.amountMinor,
        currency: e.resolved!.currency,
        direction: e.resolved!.direction,
        counterparty: e.resolved!.counterparty,
        occurredAt: e.resolved!.occurredAt,
        reference: e.resolved!.reference ?? undefined,
        bankTransfer: e.resolved!.bankTransfer,
        idr: e.resolved!.idr ?? undefined,
      } satisfies Item,
      grounding: e.grounding,
    }));
  const scored = pairByBestAgreement(p.expected.items, got);
  const { real, conventions } = realVerdict(p, scored);
  return { call, entries, invalid, scored, real, conventions };
}

const signature = (r: RunResult) =>
  JSON.stringify([
    r.entries
      .map((e) =>
        e.resolved
          ? [e.resolved.amountMinor, e.resolved.currency, jakartaDate(e.resolved.occurredAt), e.resolved.direction, e.resolved.counterparty, e.resolved.reference]
          : ["unresolved", e.error],
      )
      .sort(),
  ]);

const fmt = (i: Item) =>
  `${i.amountMinor} ${i.currency} ${i.direction} ${jakartaDate(i.occurredAt)} "${i.counterparty}"${i.reference ? ` ref=${i.reference}` : ""}`;
const gnd = (g: Grounding) => (g.passed ? "posted" : `pending: ${g.failed.join("+")}`);
const money = (n: number) => `$${n.toFixed(6)}`;

type ModelResults = { model: string; rows: { p: Prepared; runs: RunResult[] }[] };

async function evaluate(model: string): Promise<ModelResults> {
  const jobs = prepared.flatMap((p) => Array.from({ length: RUNS }, (_, i) => ({ p, n: i + 1 })));
  const calls = await pool(jobs, CONCURRENCY, async ({ p, n }) => {
    try {
      return { p, call: await run(model, p, n) };
    } catch (error) {
      console.error(`${model} ${p.fixture.name} run ${n}: ${(error as Error).message}`);
      return { p, call: undefined };
    }
  });
  return {
    model,
    rows: prepared.map((p) => ({
      p,
      runs: calls.filter((c) => c.p === p && c.call).map((c) => scoreRun(p, c.call as Saved)),
    })),
  };
}

const arithmeticCases = ["bca-qris", "bca-en-qris-foreign-1", "bca-en-bank-transfer-1", "bca-en-bank-transfer-2", "bca-en-bank-transfer-3", "bca-id-bank-transfer-2", "bca-id-bank-transfer-3"];

const bankItems = new Set(
  fixtures
    .filter((f) => f.group === "bca" || f.group === "klikbca")
    .flatMap((f) => expectedFor(f).items.map((i) => `${i.amountMinor}:${i.currency}:${jakartaDate(i.occurredAt)}`)),
);

type Reported = { result: ModelResults; half: Half | "all"; rows: ModelResults["rows"]; headline: ModelResults["rows"]; grabRows: ModelResults["rows"]; all: { p: Prepared; run: RunResult; n: number }[] };

function reportedRows(result: ModelResults, half: Half | "all"): Reported {
  const rows = result.rows.filter((r) => (half === "all" || r.p.half === half) && r.runs.length);
  const headline = rows.filter((r) => r.p.fixture.group !== "grab");
  const grabRows = rows.filter((r) => r.p.fixture.group === "grab");
  const all = headline.flatMap((x) => x.runs.map((run, i) => ({ p: x.p, run, n: i + 1 })));
  return { result, half, rows, headline, grabRows, all };
}

function halfHeading({ result, half, rows, headline, grabRows }: Reported): string[] {
  return [`== ${result.model}, prompt ${PROMPT_VERSION}, ${half} half: ${rows.length} fixtures (${headline.length} counted, ${grabRows.length} Grab reported apart), ${RUNS} runs`];
}

function verdictsPerRun({ headline }: Reported): string[] {
  const lines: string[] = [];
  for (let r = 0; r < RUNS; r++) {
    const have = headline.filter((x) => x.runs[r]);
    const n = (v: string) => have.filter((x) => x.runs[r].real.verdict === v).length;
    const fields: Record<string, number> = {};
    for (const x of have) if (x.runs[r].real.verdict === "partial") for (const f of x.runs[r].real.wrong) fields[f] = (fields[f] ?? 0) + 1;
    const strictExact = have.filter((x) => x.runs[r].scored.verdict === "exact").length;
    lines.push(`run ${r + 1}: exact ${n("exact")}, exact with fuzzy counterparty ${n("fuzzy")}, partial ${n("partial")} ${JSON.stringify(fields)}, wrong item count ${n("count")}. Strict exact before conventions: ${strictExact}.`);
  }
  return lines;
}

function postingRisks({ all }: Reported): string[] {
  const lines: string[] = [];
  const wrongAmount = all.filter(({ run }) => run.scored.pairs.some((pair) => !pair.fields.amount));
  const dangerous = wrongAmount.filter(({ run }) => run.scored.pairs.some((pair) => !pair.fields.amount && pair.grounding.passed));
  lines.push(`wrong amounts: ${wrongAmount.length} fixture-runs. Passed grounding (would post): ${dangerous.length}${dangerous.length ? ` (${dangerous.map(({ p, n }) => `${p.fixture.name} r${n}`).join(", ")})` : ""}.`);
  const phantom = all.filter(({ run }) => run.scored.geminiOnly.some((e) => e.grounding.passed));
  lines.push(`items where V1 expects none or fewer, grounding passes: ${phantom.length} fixture-runs${phantom.length ? ` (${[...new Set(phantom.map(({ p }) => p.fixture.name))].join(", ")})` : ""}.`);
  const matched = all.filter(({ run }) => run.real.verdict === "exact" || run.real.verdict === "fuzzy");
  const stuck = matched.filter(({ run }) => run.scored.pairs.some((pair) => !pair.grounding.passed));
  lines.push(`${matched.length} of ${all.length} fixture-runs match V1; ${matched.length - stuck.length} of those post, ${stuck.length} sit pending on grounding${stuck.length ? ` (${[...new Set(stuck.map(({ p }) => p.fixture.name))].join(", ")}; fields ${[...new Set(stuck.flatMap(({ run }) => run.scored.pairs.flatMap((pair) => pair.grounding.failed)))].join(", ")})` : ""}.`);
  return lines;
}

function resolutionAndCounterpartyCounts({ all }: Reported): string[] {
  const lines: string[] = [];
  const unresolved = all.filter(({ run }) => run.entries.some((e) => e.error) || run.invalid || run.call.error);
  lines.push(`items code could not resolve, or schema-invalid answers: ${unresolved.length} fixture-runs${unresolved.length ? ` (${unresolved.map(({ p, run }) => `${p.fixture.name}: ${run.entries.find((e) => e.error)?.error ?? run.call.error ?? "invalid"}`).slice(0, 8).join("; ")})` : ""}.`);
  const dateFromReceipt = all.filter(({ run }) => run.entries.some((e) => e.resolved?.dateFromReceipt));
  lines.push(`no date written, receive time used: ${dateFromReceipt.length} fixture-runs.`);
  const cp = { exact: 0, fuzzy: 0, miss: 0 };
  for (const { run } of all) for (const pair of run.scored.pairs) cp[pair.fields.counterparty]++;
  lines.push(`counterparty on paired items, all runs: ${JSON.stringify(cp)}`);
  return lines;
}

function nonMatchingFixtures({ headline }: Reported): string[] {
  const lines = [
    "Non-matching fixtures (run 1; [r2 x] marks a different verdict in run 2). V1 conventions are listed in their own section.",
    "fixture | field | expected | got | grounding",
  ];
  for (const { p, runs } of headline) {
    const run = runs[0];
    if (!run || run.real.verdict === "exact") continue;
    const tag = runs[1] && runs[1].real.verdict !== run.real.verdict ? ` [r2 ${runs[1].real.verdict}]` : "";
    const name = `${p.fixture.name}${tag}`;
    for (const pair of run.scored.pairs) {
      const f = pair.fields;
      const g = gnd(pair.grounding);
      if (!f.amount) lines.push(`${name} | amount | ${pair.expected.amountMinor} ${pair.expected.currency} | ${pair.got.amountMinor} ${pair.got.currency} | ${g}`);
      if (!f.direction) lines.push(`${name} | direction | ${pair.expected.direction} | ${pair.got.direction} | ${g}`);
      if (!f.date && !conventionOf(p, pair, "date")) lines.push(`${name} | date | ${jakartaDate(pair.expected.occurredAt)} | ${jakartaDate(pair.got.occurredAt)} | ${g}`);
      if (f.counterparty === "miss" && !conventionOf(p, pair, "counterparty")) lines.push(`${name} | counterparty | "${pair.expected.counterparty}" | "${pair.got.counterparty}" | ${g}`);
      if (f.counterparty === "fuzzy") lines.push(`${name} | counterparty (fuzzy, passes) | "${pair.expected.counterparty}" | "${pair.got.counterparty}" | ${g}`);
      if (f.reference === "mismatch") lines.push(`${name} | reference | ${pair.expected.reference} | ${pair.got.reference ?? "null"} | ${g}`);
    }
    for (const e of run.scored.geminiOnly) lines.push(`${name} | item count | ${p.expected.items.length} item(s) (${p.expected.status}) | extra: ${fmt(e.item)} | ${gnd(e.grounding)}`);
    for (const m of run.scored.v1Only) lines.push(`${name} | item count | ${fmt(m)} | none returned | -`);
    for (const e of run.entries) if (e.error) lines.push(`${name} | unresolved | - | ${e.error} (${e.raw.amountText}) | ${gnd(e.grounding)}`);
  }
  return lines;
}

function v1Conventions({ rows }: Reported): string[] {
  const lines = ["V1 conventions (not errors)"];
  const conv: Record<string, string[]> = {};
  for (const { p, runs } of rows) {
    if (p.fixture.group === "grab") continue;
    runs[0]?.conventions.forEach((c) => (conv[c.replace(/"[^"]*"|\([^)]*\)/g, "…")] ??= []).push(`${p.fixture.name}`));
  }
  for (const [kind, names] of Object.entries(conv)) lines.push(`${kind}: ${names.length} fixtures (${names.join(", ")})`);
  return lines;
}

function grabReceipts({ grabRows }: Reported): string[] {
  const lines = [`Grab receipts (V1: zero transactions, trip kept in grabReceipts): ${grabRows.length} fixtures, items returned in run 1: ${grabRows.filter((r) => r.runs[0]?.entries.length).length}.`];
  for (const { p, runs } of grabRows) {
    const g = p.expected.grab;
    const first = runs[0]?.entries[0];
    if (!first) {
      lines.push(`  ${p.fixture.name}: no item`);
      continue;
    }
    const matchesReceipt = g && first.resolved?.amountMinor === g.amountMinor;
    const note = first.raw.note ?? "";
    lines.push(`  ${p.fixture.name}: ${first.resolved ? `${first.resolved.amountMinor} ${first.resolved.currency} "${first.resolved.counterparty}"` : first.error} | ${gnd(first.grounding)}${g ? ` | amount ${matchesReceipt ? "= V1 receipt" : "differs"}; note has from: ${normalizeName(note).includes(normalizeName(g.from).split(",")[0])}, to: ${normalizeName(note).includes(normalizeName(g.to).split(",")[0])}` : ""}`);
  }
  return lines;
}

function receiptsThatWouldPost({ rows }: Reported): string[] {
  const receipts = rows.filter((r) => ["grab", "apple", "receipt"].includes(r.p.fixture.group));
  const posting = receipts.flatMap(({ p, runs }) => (runs[0]?.entries ?? []).filter((e) => e.resolved && e.grounding.passed).map((e) => ({ p, e })));
  const crossed = posting.filter(({ e }) => bankItems.has(`${e.resolved!.amountMinor}:${e.resolved!.currency}:${jakartaDate(e.resolved!.occurredAt)}`));
  return [`merchant and Grab receipts that would post (run 1): ${posting.length} items from ${receipts.length} fixtures (${posting.filter(({ p }) => p.fixture.group === "grab").length} Grab). Each could duplicate a bank email for the same charge. Same amount and Jakarta date as a bank fixture item in this set: ${crossed.length}.`];
}

function firstContractArithmeticCases({ result }: Reported): string[] {
  const lines = ["Cases that failed under the first contract (model computed the amount):"];
  for (const name of arithmeticCases) {
    const row = result.rows.find((r) => r.p.fixture.name === name);
    if (!row) continue;
    const cells = row.runs.map((run, i) => {
      const pair = run.scored.pairs[0];
      return pair ? `r${i + 1} ${pair.fields.amount ? "ok" : `WRONG ${pair.got.amountMinor} ${pair.got.currency}`} ${gnd(pair.grounding)}` : `r${i + 1} no item`;
    });
    lines.push(`  ${name} [${row.p.half}] V1 ${row.p.expected.items[0]?.amountMinor}: ${cells.join("; ")}`);
  }
  return lines;
}

function runToRunDifferences({ rows }: Reported): string[] {
  const flips = rows.filter(({ runs }) => runs.length > 1 && signature(runs[0]) !== signature(runs[1]));
  const verdictFlips = rows.filter(({ runs }) => runs.length > 1 && runs[0].real.verdict !== runs[1].real.verdict);
  const lines = [`run-to-run: ${flips.length} of ${rows.length} fixtures differ in amount, date, direction, counterparty, reference or resolution; ${verdictFlips.length} change verdict.`];
  for (const { p, runs } of flips) {
    lines.push(`  ${p.fixture.name}`);
    runs.forEach((run, i) => lines.push(`    run ${i + 1}: ${run.entries.map((e) => (e.resolved ? fmt({ amountMinor: e.resolved.amountMinor, currency: e.resolved.currency, direction: e.resolved.direction, occurredAt: e.resolved.occurredAt, counterparty: e.resolved.counterparty, reference: e.resolved.reference ?? undefined, bankTransfer: false }) : `unresolved ${e.error}`)).join(" ; ") || "no items"}`));
  }
  return lines;
}

function tokensLatencyAndCost({ result, rows }: Reported): string[] {
  const lines: string[] = [];
  const calls = rows.flatMap((r) => r.runs.map((x) => x.call));
  const stat = (values: number[]) => ({ avg: values.reduce((a, b) => a + b, 0) / (values.length || 1), max: Math.max(0, ...values) });
  const tin = stat(calls.map((c) => c.usage.prompt));
  const tout = stat(calls.map((c) => c.usage.output));
  const tth = stat(calls.map((c) => c.usage.thoughts));
  const lat = stat(calls.map((c) => c.latencyMs));
  lines.push(`calls ${calls.length}. input tokens avg ${tin.avg.toFixed(0)} max ${tin.max}; output avg ${tout.avg.toFixed(0)} max ${tout.max}; thinking avg ${tth.avg.toFixed(0)} max ${tth.max}. latency ms avg ${lat.avg.toFixed(0)} max ${lat.max.toFixed(0)} (cached runs keep their first timing). Retried: ${calls.filter((c) => c.attempts > 1).length}.`);
  const price = priceOn(result.model, RUN_DATE);
  if (price) lines.push(`price per 1M tokens: input $${price.input}, output $${price.output} (${pricingSource}, checked ${pricingCheckedOn}). Cost per email: avg ${money((tin.avg * price.input + (tout.avg + tth.avg) * price.output) / 1e6)}, worst ${money((tin.max * price.input + (tout.max + tth.max) * price.output) / 1e6)}.`);
  else lines.push(`price for ${result.model}: unconfirmed`);
  return lines;
}

function report(result: ModelResults, half: Half | "all"): string[] {
  const reported = reportedRows(result, half);
  return [
    ...halfHeading(reported),
    ...verdictsPerRun(reported),
    ...postingRisks(reported),
    ...resolutionAndCounterpartyCounts(reported),
    "",
    ...nonMatchingFixtures(reported),
    "",
    ...v1Conventions(reported),
    ...grabReceipts(reported),
    ...receiptsThatWouldPost(reported),
    "",
    ...firstContractArithmeticCases(reported),
    "",
    ...runToRunDifferences(reported),
    "",
    ...tokensLatencyAndCost(reported),
  ];
}

console.log(`prompt ${PROMPT_VERSION}, models ${MODELS.join(", ")}, half ${HALF}, ${prepared.length} fixtures x ${RUNS} runs, owners ${JSON.stringify(owners)}`);
const all: string[] = [];
for (const model of MODELS) {
  const result = await evaluate(model);
  const sections = HALF === "all" ? (["test", "tune"] as const) : ([HALF] as const);
  for (const half of sections) all.push(...report(result, half), "", "");
  writeFileSync(
    new URL(`results-${PROMPT_VERSION}-${model}.json`, out),
    JSON.stringify(
      result.rows.map(({ p, runs }) => ({
        name: p.fixture.name,
        half: p.half,
        expected: p.expected,
        runs: runs.map((r) => ({ verdict: r.real, conventions: r.conventions, entries: r.entries, usage: r.call.usage, latencyMs: r.call.latencyMs })),
      })),
      null,
      1,
    ),
  );
}
const text = all.join("\n");
console.log(text);
writeFileSync(new URL(`report-${PROMPT_VERSION}-${HALF}.txt`, out), text);
