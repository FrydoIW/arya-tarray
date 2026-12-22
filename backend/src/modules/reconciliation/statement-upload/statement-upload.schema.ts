import { z } from "zod";

export const workspaceQuerySchema = z.object({
  statementId: z.string().uuid().optional()
});

export const uploadStatementBodySchema = z.object({
  bankAccountId: z.string().uuid()
});

export const transactionParamsSchema = z.object({
  statementId: z.string().uuid(),
  transactionId: z.string().uuid()
});

export const updateFinalEventSchema = z.object({
  eventCodeId: z.string().uuid().nullable(),
  eventCodeChildId: z.string().uuid().nullable().optional().default(null),
  eventCampaignId: z.string().uuid().nullable().optional().default(null),
  itemSaleQuantity: z.number().int().positive().max(1_000_000_000).nullable().optional(),
  remark: z.string().trim().max(1000).optional()
});

export const updateSenderNameSchema = z.object({
  senderName: z.string().trim().min(1).max(255).nullable(),
  reason: z.string().trim().min(3).max(1000)
}).strict();

export const updateDraftDonorSchema = z.object({ memberId: z.string().uuid().nullable() }).strict();
export const donorSearchSchema = z.object({ search: z.string().trim().max(150).default("") });

export const statementParamsSchema = z.object({
  statementId: z.string().uuid()
});

export const duplicateParamsSchema = statementParamsSchema.extend({
  duplicateId: z.string().uuid()
});

export const resolveDuplicateSchema = z.object({
  decision: z.enum(["DISTINCT", "DUPLICATE"]),
  reason: z.string().trim().min(3, "A duplicate decision reason of at least 3 characters is required").max(1000)
}).strict();

export const withdrawStatementSchema = z.object({
  reason: z.string().trim().min(1, "Withdrawal reason is required").max(1000)
});

export type UpdateFinalEventInput = z.infer<typeof updateFinalEventSchema>;
export type UpdateSenderNameInput = z.infer<typeof updateSenderNameSchema>;
export type WithdrawStatementInput = z.infer<typeof withdrawStatementSchema>;
