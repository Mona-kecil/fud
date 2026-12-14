import { z } from "zod";

const percent = z.int().min(0).max(200);
const rupiah = z.int().min(0).max(1_000_000_000_000);
export const spendingPolicy = z
  .strictObject({
    usualPercent: percent,
    usualIdr: rupiah,
    abovePercent: percent,
    aboveIdr: rupiah,
    alertPercent: percent,
    alertIdr: rupiah,
  })
  .refine(
    (r) =>
      r.usualPercent < r.abovePercent &&
      r.usualIdr < r.aboveIdr &&
      r.abovePercent <= r.alertPercent &&
      r.aboveIdr <= r.alertIdr,
    "Each usual tolerance must be below its warning threshold, and each alert threshold at least as high as its warning.",
  );
export type SpendingPolicy = z.infer<typeof spendingPolicy>;

export const defaultPolicy: SpendingPolicy = {
  usualPercent: 3,
  usualIdr: 1000,
  abovePercent: 10,
  aboveIdr: 50_000,
  alertPercent: 50,
  alertIdr: 250_000,
};
