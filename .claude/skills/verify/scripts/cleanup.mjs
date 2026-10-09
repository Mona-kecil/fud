#!/usr/bin/env node
import { cleanup, main } from "../lib/runtime.mjs";

await main(async () => {
  const result = await cleanup(process.argv[2]);
  console.log(
    `CLEANED: ${result.targets.map((p) => p.pid).join(", ")}; ports ${result.ports.map((p) => p.port).join(", ")}; scratch removed; port 3000 untouched.`,
  );
  console.log(`EVIDENCE ${result.evidence}`);
  for (const port of result.ports.filter((p) => p.foreign))
    console.log(
      `FOREIGN listener on ${port.port}: ${port.listeners.map((p) => p.pid).join(", ")}; not signaled.`,
    );
  for (const file of result.files) console.log(`${file.file}: ${file.bytes} bytes`);
});
