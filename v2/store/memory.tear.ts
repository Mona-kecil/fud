import { makeMemory } from "./memory.ts";
import { storeModel } from "./store-model.ts";

export default storeModel("store-memory", async () => makeMemory());
