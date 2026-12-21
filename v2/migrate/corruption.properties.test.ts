import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect } from "vitest";
import { checkMigration } from "./check.ts";
import { record } from "./generate.ts";
import { useWorlds } from "./properties.ts";

const { held, migrated } = useWorlds();

const corruption = gen.constantFrom(
  "amount",
  "direction",
  "category",
  "date by a millisecond",
  "date by a month",
  "deletion",
  "missing transaction",
  "missing source",
);

propTest(
  "one corrupted V2 row makes the check fail",
  { profile: "d1", maxRuns: 25, timeout: 900_000 },
  property(record, corruption, gen.int({ min: 0, max: 20 }), async (spec, kind, pick, cx) => {
    const { dump, plans } = await migrated(spec);
    const rows = plans.flatMap(({ ownerId, transactions, sources }) =>
      (kind === "missing source" ? sources : transactions).map(({ id }) => ({ ownerId, id })),
    );
    cx.assume(rows.length > 0);
    const { ownerId, id } = rows[pick % rows.length]!;
    const sql = (statement: string) => held.worlds.v2.prepare(statement).bind(ownerId, id).run();
    const at = "WHERE ownerId = ?1 AND id = ?2";
    const update = (set: string) => sql(`UPDATE transactions SET ${set} ${at}`);

    switch (kind) {
      case "amount":
        await update("amount = amount + 1");
        break;
      case "direction":
        await update("direction = CASE direction WHEN 'in' THEN 'out' ELSE 'in' END");
        break;
      case "category":
        // No generated record uses Travel, so this always moves the row.
        await update("categoryOverrideId = 'travel'");
        break;
      case "date by a millisecond":
        await update("occurredAt = occurredAt + 1");
        break;
      case "date by a month":
        await update("occurredAt = occurredAt - 2592000000");
        break;
      case "deletion":
        await update("deletedAt = CASE WHEN deletedAt IS NULL THEN 1 ELSE NULL END");
        break;
      case "missing transaction":
        await sql(`DELETE FROM transactions ${at}`);
        break;
      case "missing source":
        await sql(`DELETE FROM sources ${at}`);
        break;
    }

    const expected = {
      amount: "transaction.amount",
      direction: "transaction.direction",
      category: "transaction.category",
      "date by a millisecond": "transaction.date",
      "date by a month": "transaction.date",
      deletion: "transaction.deletion",
      "missing transaction": "transaction.missing",
      "missing source": "source.missing",
    }[kind];
    const found = await checkMigration(dump, held.worlds.v2);
    expect(found.map(({ rule }) => rule)).toContain(expected);
    cx.collect(kind);
  }),
);
