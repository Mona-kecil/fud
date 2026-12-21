import { storeContract } from "./contract.ts";
import { makeMemory } from "./memory.ts";

storeContract("memory", async () => makeMemory());
