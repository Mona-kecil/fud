import { syncModel } from "../sync-model.ts";
import { openD1 } from "./harness.ts";

// One workerd for the whole run. Each trial takes a fresh Owner, so none sees another's rows.
let database: ReturnType<typeof openD1> | undefined;

export default syncModel("sync-d1", async () => (await (database ??= openD1())).harness);
