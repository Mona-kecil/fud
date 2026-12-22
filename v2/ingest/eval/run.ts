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
import { gate, judge, type Entry } from "./score.ts";

/**
 * Fixtures gemini-3.8-flash gets right, Grab receipts included: in each half, step 0's score on
 * V1's fixtures (21 tune, 22 test) plus every Grab receipt of that half (5 and 4). Tune also
 * holds the 6 made-up fixtures.
 */
const BASELINE: Record<Half, number> = { tune: 32, test: 26 };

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
  const entries = extraction.items.map((item): Entry & { item: ExtractedItem } => {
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

  const verdict = judge(fixture, expectedFor(fixture), entries, redacted.text, OWNER_NAMES);
  const pending = [...new Set(entries.flatMap((entry) => entry.failed))];
  const picked = entries.map(({ item }) =>
    item.suggestedCategoryId ? `${item.suggestedCategoryId}${item.categorySure ? "" : "?"}` : "-",
  );
  const { name, half } = fixture;
  return { name, half, fixture, ...verdict, pending, picked, count: entries.length };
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

const failures = gate(results, BASELINE, halves);
const report = [`${GEMINI_MODEL}, prompt ${PROMPT_VERSION}`];
for (const half of halves) {
  const rows = results.filter((result) => result.half === half);
  const grab = rows.filter((result) => result.fixture.group === "grab");
  report.push(
    "",
    `== ${half}: ${rows.filter((result) => result.matched).length} of ${rows.length} match ` +
      `(baseline ${BASELINE[half]}); Grab ${grab.filter((result) => result.matched).length} of ` +
      `${grab.length}; wrong amounts, directions or counts: ` +
      `${rows.filter((result) => result.wrong.length).length}`,
    "fixture | result | items | category (? = unsure) | pending on | differences",
    ...rows.map((result) =>
      [
        result.name,
        result.wrong.length ? "WRONG" : result.matched ? "match" : "miss",
        result.count,
        result.picked.join(" ") || "-",
        result.pending.join(" ") || "-",
        [...result.wrong, ...result.notes].join("; ") || "-",
      ].join(" | "),
    ),
  );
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
