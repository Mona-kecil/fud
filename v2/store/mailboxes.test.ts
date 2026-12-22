import { mailboxesContract } from "./mailboxes-contract.ts";
import { makeMemory } from "./memory.ts";

mailboxesContract("memory", async () => makeMemory());
