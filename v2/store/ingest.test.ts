import { ingestContract } from "./ingest-contract.ts";
import { makeMemory } from "./memory.ts";

ingestContract("memory", async () => makeMemory());
