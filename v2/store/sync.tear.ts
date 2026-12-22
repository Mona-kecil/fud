import { makeMemory } from "./memory.ts";
import { syncModel } from "./sync-model.ts";

export default syncModel("sync-memory", async () => makeMemory());
