import { defineParams } from "@sveltejs/kit/params";
import { z } from "zod";

export const params = defineParams({
  screen: z.enum(["trends", "payee", "emails", "settings"]),
});
