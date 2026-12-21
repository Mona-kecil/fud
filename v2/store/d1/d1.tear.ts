import { storeModel } from "../store-model.ts";
import { openD1 } from "./harness.ts";

// One workerd for the whole run. Each trial takes fresh Owner ids, so none sees another's rows.
let database: ReturnType<typeof openD1> | undefined;

export default storeModel("store-d1", async () => (await (database ??= openD1())).harness);
