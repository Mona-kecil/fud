import { z } from "zod";
import { groups } from "./groups";

export const groupId = z.enum(groups.map(({ id }) => id));
export const aiGrant = z.object({
  consentId: z.string(),
  clientId: z.string(),
  access: z.enum(["read", "write", "revoked"]),
  generation: z.number().int(),
  createdAt: z.number().int(),
});
export type AiGrant = z.infer<typeof aiGrant>;

export const groupChange = z.strictObject({
  payeeKey: z.string().trim().min(1).max(200),
  from: groupId.nullable(),
  to: groupId.nullable(),
});
export const groupChanges = z.array(groupChange).min(1).max(50);
export type GroupChange = z.infer<typeof groupChange>;

export const groupBatch = z.object({
  id: z.string(),
  consentId: z.string().nullable(),
  expectedVersion: z.number().int(),
  changes: groupChanges,
  status: z.enum(["pending", "applying", "applied"]),
  createdAt: z.number().int(),
  expiresAt: z.number().int(),
  appliedVersion: z.number().int().nullable(),
});
export type GroupBatch = z.infer<typeof groupBatch>;

export const aiSettings = z.object({
  grants: z.array(aiGrant),
  batches: z.array(groupBatch),
  mcpUrl: z.string().url().nullable(),
});
export type AiSettings = z.infer<typeof aiSettings>;
