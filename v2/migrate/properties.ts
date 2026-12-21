// Shared setup for the property files. Each runs its own D1, so Vitest runs them side by side.
import { registerProfile } from "@anomaly/tear/pbt";
import { afterAll, beforeAll } from "vitest";
import { recordWorld } from "./generate.ts";
import { planDump } from "./plan.ts";
import { bindingQuery, readRaw } from "./read.ts";
import { ASOF, openWorlds, type Worlds } from "./testing.ts";
import { decodeDump } from "./v1.ts";
import { writePlans } from "./write.ts";

// Each case makes real D1 round trips, so the default time limits are too tight.
registerProfile("d1", { totalGenerationTimeoutMs: null, slowCaseMs: null }, "pr");

export function useWorlds() {
  const held = {} as { worlds: Worlds };
  beforeAll(async () => {
    held.worlds = await openWorlds();
  });
  afterAll(() => held.worlds.dispose());

  return {
    held,
    async migrated(spec: Parameters<typeof recordWorld>[0]) {
      const { worlds } = held;
      await worlds.clearV1();
      await worlds.clearV2();
      await worlds.seed(recordWorld(spec));
      const dump = decodeDump(
        await readRaw(bindingQuery(worlds.v1), { tokens: true, asOf: ASOF }),
      );
      const plans = planDump(dump);
      await writePlans(worlds.v2, plans);
      return { dump, plans };
    },
  };
}
