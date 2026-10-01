import { v, type Infer } from "convex/values";

export const emailPayload = v.object({
  gmailMessageId: v.string(),
  from: v.string(),
  subject: v.string(),
  receivedAt: v.number(),
  text: v.optional(v.string()),
  html: v.optional(v.string()),
});

export type EmailPayload = Infer<typeof emailPayload>;

export function isEmailPayload(value: unknown): value is EmailPayload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  const keys = ["gmailMessageId", "from", "subject", "receivedAt", "text", "html"];
  return (
    Object.keys(data).every((key) => keys.includes(key)) &&
    typeof data.from === "string" &&
    data.from.trim().length > 0 &&
    typeof data.subject === "string" &&
    typeof data.gmailMessageId === "string" &&
    data.gmailMessageId.trim().length > 0 &&
    typeof data.receivedAt === "number" &&
    Number.isSafeInteger(data.receivedAt) &&
    data.receivedAt >= 0 &&
    data.receivedAt <= 8.64e15 &&
    (data.text === undefined || typeof data.text === "string") &&
    (data.html === undefined || typeof data.html === "string")
  );
}
