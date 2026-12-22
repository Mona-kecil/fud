import { ingestModel } from "./ingest-model.ts";
import { makeMemory } from "./memory.ts";

export default ingestModel("ingest-memory", async () => makeMemory());
