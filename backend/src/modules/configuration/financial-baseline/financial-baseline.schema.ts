import { z } from "zod";
const amount = z.string().regex(/^\d{1,17}(?:\.\d{1,2})?$/);
const signedAmount = z.string().regex(/^-?\d{1,17}(?:\.\d{1,2})?$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, "Invalid calendar date");
export const baselineCreateSchema = z.object({
  supersedesId: z.string().uuid().optional(),
  unassignedExpensePolicy: z.enum(["UNALLOCATED", "UNRESOLVED"]).default("UNRESOLVED"),
  effectiveDate: date, currencyCode: z.literal("IDR"),
  timeBasedWallet: amount, campaignWallet: amount, itemSaleWallet: amount,
  unallocated: amount, unresolved: signedAmount,
  evidenceReference: z.string().trim().min(1).max(1000),
  remark: z.string().trim().min(1).max(1000), idempotencyKey: z.string().uuid()
}).strict();
export const baselineDecisionSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]), reason: z.string().trim().min(1).max(1000)
}).strict();
export type BaselineCreate = z.infer<typeof baselineCreateSchema>;
export type BaselineDecision = z.infer<typeof baselineDecisionSchema>;
