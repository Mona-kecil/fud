// pnpm eval: every V1 fixture through extract, resolve and ground on the real model.
// Only made-up fixtures reach Gemini. Answers are cached by the hash of the whole request.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { Effect, Schedule } from "effect";
import { groups } from "../../../domain/groups";
import { groupLabels } from "../../../domain/reportText";
import { ground } from "../../core/ground.ts";
import type { Category, ExtractedItem } from "../../core/model.ts";
import { isUnresolvable, resolveItem } from "../../core/resolve.ts";
import { Ai, type AiError } from "../../core/services.ts";
import { extract } from "../extract.ts";
import { geminiAi, GEMINI_MODEL, type GeminiFetch } from "../gemini.ts";
import { PROMPT_VERSION } from "../prompt.ts";
import { evalSet, expectedFor, OWNER_NAMES, type Half } from "./fixtures.ts";
import { differences, sameMoney, type Got } from "./score.ts";

/**
 * Fixtures that match V1, Grab receipts aside, for gemini-3.8-flash in step 0:
 * experiments/extract/out/report-copy-2-753982c4-all.txt (untracked), prompt copy-2-753982c4,
 * both runs of each half.
 */
const BASELINE: Record<Half, number> = { tune: 21, test: 22 };

/** USD per 1M tokens, standard tier, through 2026-12-31. Output includes thinking. */
const PRICE = { input: 0.75, output: 3.75 };

const { values: options } = parseArgs({
  options: { half: { type: "string" }, fresh: { type: "boolean", default: false } },
});
const halves: Half[] =
  options.half === "tune" || options.half === "test" ? [options.half] : ["tune", "test"];
if (options.half !== undefined && halves.length !== 1) throw new Error("--half is tune or test");

const out = new URL("./out/", import.meta.url);
mkdirSync(new URL("calls/", out), { recursive: true });

const spent = { calls: 0, input: 0, output: 0 };

const cachedFetch: GeminiFetch = async (url, init) => {
  const hash = createHash("sha256").update(`${url}\n${init.body}`).digest("hex").slice(0, 24);
  const file = new URL(`calls/${hash}.json`, out);
  if (!options.fresh && existsSync(file)) return new Response(readFileSync(file, "utf8"));
  const response = await fetch(url, init);
  if (!response.ok) return response;
  const body = await response.text();
  writeFileSync(file, body);
  const usage = (JSON.parse(body) as { usageMetadata?: Record<string, number> }).usageMetadata ?? {};
  spent.calls += 1;
  spent.input += usage["promptTokenCount"] ?? 0;
  spent.output += (usage["candidatesTokenCount"] ?? 0) + (usage["thoughtsTokenCount"] ?? 0);
  return new Response(body);
};

// Without a key, cached answers still replay and a new call fails as a bad key would.
const ai = geminiAi({ fetch: cachedFetch, apiKey: process.env["GEMINI_API_KEY"] ?? "" });

/** What a migrated Owner has: V1's groups and an income category. */
const categories: Category[] = [
  ...groups.map(({ id }) => ({
    id: id as string,
    label: groupLabels[id],
    kind: id === "own" ? ("internal" as const) : ("spending" as const),
  })),
  { id: "income", label: "Pemasukan", kind: "income" as const },
].map((category) => ({
  ...category,
  taxKind: null,
  inRepeatingPayments: true,
  archivedAt: null,
}));

type Entry = { item: ExtractedItem; got: Got | null; unresolved: string | null; failed: string[] };

async function evaluate(fixture: (typeof evalSet)[number]) {
  const { receivedAt } = fixture.email;
  const { extraction, redacted } = await Effect.runPromise(
    extract(fixture.email, categories).pipe(
      Effect.retry({
        times: 4,
        schedule: Schedule.exponential("2 seconds"),
        while: (error: AiError) => error._tag === "AiUnavailable",
      }),
      Effect.provideService(Ai, ai),
    ),
  );
  const entries = extraction.items.map((item): Entry => {
    const resolved = resolveItem(item, { ownerNames: OWNER_NAMES, receivedAt, zone: "WIB" });
    const unresolved = isUnresolvable(resolved) ? `${resolved.reason} "${resolved.text}"` : null;
    const grounding = ground(item, isUnresolvable(resolved) ? null : resolved.party.text, redacted);
    return {
      item,
      got: isUnresolvable(resolved) ? null : { item: resolved, grounding },
      unresolved,
      failed: [...grounding.failed],
    };
  });

  const expected = expectedFor(fixture);
  const resolved = entries.flatMap((entry) => entry.got ?? []);
  const notes: string[] = [];
  /** Money that would post and is not what happened. */
  const wrongPosted: string[] = [];
  const posts = (got: Got) => got.grounding.passed;

  const extra = [...resolved];
  for (const want of expected.items) {
    const best = extra
      .map((got) => ({
        got,
        wrong: differences(fixture, redacted.text, OWNER_NAMES, want, got),
      }))
      .sort((a, b) => a.wrong.length - b.wrong.length)[0];
    if (!best) {
      notes.push(`missing V1's ${want.amountMinor} ${want.currency} "${want.counterparty}"`);
      continue;
    }
    extra.splice(extra.indexOf(best.got), 1);
    notes.push(...best.wrong);
    if (!sameMoney(want, best.got) && posts(best.got)) wrongPosted.push("amount differs from V1");
  }

  if (fixture.group !== "grab") {
    for (const got of extra) {
      notes.push(`extra item ${got.item.money.amount} ${got.item.money.currency}`);
      if (posts(got)) wrongPosted.push("an item V1 does not have");
    }
  } else {
    // V2 posts Grab receipts, which V1 kept out. Where V1 read the receipt, its amount checks ours.
    for (const got of extra) {
      if (
        expected.grabAmountMinor === null ||
        got.item.money.amount === expected.grabAmountMinor
      )
        continue;
      notes.push(`Grab amount: V1 ${expected.grabAmountMinor}, got ${got.item.money.amount}`);
      if (posts(got)) wrongPosted.push("amount differs from V1's Grab receipt");
    }
    if (entries.length !== 1) notes.push(`${entries.length} items for one Grab receipt`);
  }
  for (const entry of entries) {
    if (entry.unresolved) notes.push(`unresolved ${entry.unresolved}`);
  }

  const matched = notes.length === 0;
  if (fixture.group === "grab" && expected.grabAmountMinor === null)
    notes.push("V1 read no receipt: amount unchecked");
  const pending = [...new Set(entries.flatMap((entry) => entry.failed))];
  const picked = entries.map(({ item }) =>
    item.suggestedCategoryId ? `${item.suggestedCategoryId}${item.categorySure ? "" : "?"}` : "-",
  );
  return { fixture, matched, notes, wrongPosted, pending, picked, count: entries.length };
}

const chosen = evalSet.filter((fixture) => halves.includes(fixture.half));
const results: Awaited<ReturnType<typeof evaluate>>[] = [];
const queue = [...chosen.entries()];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift())
      results[next[0]] = await evaluate(next[1]);
  }),
);

const failures: string[] = [];
const report = [`${GEMINI_MODEL}, prompt ${PROMPT_VERSION}`];
for (const half of halves) {
  const rows = results.filter((result) => result.fixture.half === half);
  const counted = rows.filter((result) => result.fixture.group !== "grab");
  const grab = rows.filter((result) => result.fixture.group === "grab");
  const matches = counted.filter((result) => result.matched).length;
  const wrong = rows.filter((result) => result.wrongPosted.length);
  report.push(
    "",
    `== ${half}: ${matches} of ${counted.length} match V1 (baseline ${BASELINE[half]}); ` +
      `Grab ${grab.filter((result) => result.matched).length} of ${grab.length}; ` +
      `wrong amounts that would post: ${wrong.length}`,
    "fixture | result | items | category (? = unsure) | pending on | differences",
    ...rows.map((result) =>
      [
        result.fixture.name,
        result.wrongPosted.length ? "WRONG" : result.matched ? "match" : "miss",
        result.count,
        result.picked.join(" ") || "-",
        result.pending.join(" ") || "-",
        result.notes.join("; ") || "-",
      ].join(" | "),
    ),
  );
  if (matches < BASELINE[half])
    failures.push(`${half}: ${matches} matches, baseline ${BASELINE[half]}`);
  for (const result of wrong)
    failures.push(`${result.fixture.name}: would post ${result.wrongPosted.join()}`);
}
report.push(
  "",
  `live calls ${spent.calls}, ${spent.input} input and ${spent.output} output tokens, about ` +
    `$${((spent.input * PRICE.input + spent.output * PRICE.output) / 1e6).toFixed(4)}`,
  failures.length ? `FAIL\n${failures.join("\n")}` : "PASS",
);
writeFileSync(new URL(`report-${halves.join("-")}.txt`, out), `${report.join("\n")}\n`);
console.log(report.join("\n"));
process.exitCode = failures.length ? 1 : 0;
