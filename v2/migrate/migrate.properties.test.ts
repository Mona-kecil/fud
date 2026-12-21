import { property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect } from "vitest";
import { checkMigration } from "./check.ts";
import { record } from "./generate.ts";
import { useWorlds } from "./properties.ts";
import { snapshot, writePlans } from "./write.ts";

const { held, migrated } = useWorlds();

propTest(
  "any V1 record migrates with no difference, and a second run changes nothing",
  { profile: "d1", maxRuns: 20, timeout: 900_000 },
  property(record, async (spec, cx) => {
    const { dump, plans } = await migrated(spec);
    expect(await checkMigration(dump, held.worlds.v2)).toEqual([]);
    const first = await snapshot(held.worlds.v2);
    expect(await writePlans(held.worlds.v2, plans)).toEqual({ written: plans.length, refused: [] });
    expect(await snapshot(held.worlds.v2)).toEqual(first);

    const rows = plans.flatMap((plan) => plan.transactions);
    if (rows.some((row) => row.deletedAt !== null)) cx.collect("deleted");
    if (rows.some((row) => row.status === "pending")) cx.collect("pending");
    if (rows.some((row) => row.categoryOverrideId === "income")) cx.collect("income");
    if (plans.some((plan) => plan.changes.some((change) => change.actor.kind === "system")))
      cx.collect("closing change");
    if (plans.some((plan) => plan.dismissals.length)) cx.collect("dismissal");
    if (plans.length === 2) cx.collect("two Owners");
  })
    .cover("deleted", 10)
    .cover("pending", 10)
    // Tear runs extra cases, each a second or more, until it is sure of a floor. This label is the
    // rarest, so its floor sits far below its share.
    .cover("income", 1)
    .cover("closing change", 5)
    .cover("dismissal", 5)
    .cover("two Owners", 10),
);

