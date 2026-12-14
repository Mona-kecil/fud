import { spendingPolicy } from "./spendingPolicy";
import { z } from "zod";
import { askModes } from "./ask";
import { groups } from "./groups";

export const groupId = z.enum(groups.map(({ id }) => id));
export const aiGrant = z.object({
  consentId: z.string(),
  clientId: z.string(),
  access: z.enum(["read", "write", "revoked"]),
  allowRules: z
    .union([z.boolean(), z.literal(0), z.literal(1)])
    .optional()
    .transform(Boolean),
  generation: z.number().int(),
  createdAt: z.number().int(),
});
export type AiGrant = z.infer<typeof aiGrant>;

const groupChange = z.strictObject({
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

export const aiSettings = z.object({
  ask: z
    .object({
      mode: z.enum(askModes),
      available: z.boolean(),
      generation: z.int().nonnegative(),
    })
    .optional(),
  merchants: z
    .object({ enabled: z.boolean(), available: z.boolean(), generation: z.int().nonnegative() })
    .optional(),
  grants: z.array(aiGrant),
  policy: z.object({ revision: z.int().nonnegative(), rules: spendingPolicy }).optional(),
  policyHistory: z
    .array(
      z.object({
        revision: z.int().positive(),
        consentId: z.string().nullable(),
        action: z.enum(["set", "reset", "undo"]),
        createdAt: z.int(),
        rules: spendingPolicy,
        previous: spendingPolicy,
      }),
    )
    .default([]),
  batches: z.array(groupBatch),
  mcpUrl: z.string().url().nullable(),
});
export type AiSettings = z.infer<typeof aiSettings>;
