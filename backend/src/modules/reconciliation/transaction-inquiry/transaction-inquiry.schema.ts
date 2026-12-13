import { z } from "zod";
import { isValidPeriodDate } from "../../../lib/period.js";

const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Month must use YYYY-MM format");
const dateSchema = z.string().refine(isValidPeriodDate, "Date must use YYYY-MM-DD format");
const statusSchema = z.enum(["ALL", "RAW", "CHECK", "FINALIZED"]);
const memberLinkStatusSchema = z.enum(["ALL", "LINKED", "UNLINKED"]);
const optionalUuidSchema = z.string().uuid().optional();
const periodModeSchema = z.enum(["MONTH", "DAY"]);

function validatePeriod(value: { periodMode?: "MONTH" | "DAY"; month?: string; date?: string }, context: z.RefinementCtx) {
  if (value.periodMode === "DAY" && !value.date) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["date"], message: "Date is required when periodMode is DAY" });
  }
  if (value.periodMode === "MONTH" && !value.month) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["month"], message: "Month is required when periodMode is MONTH" });
  }
  if (!value.periodMode && value.date) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["periodMode"], message: "periodMode is required when date is supplied" });
  }
}

function queryBoolean(defaultValue: boolean) {
  return z.preprocess((value) => {
    if (value === undefined) return defaultValue;
    if (typeof value === "boolean") return value;
    if (typeof value === "string") return value.toLowerCase() !== "false";
    return value;
  }, z.boolean());
}

export const transactionInquiryWorkspaceQuerySchema = z.object({
  periodMode: periodModeSchema.optional(),
  month: monthSchema.optional(),
  date: dateSchema.optional(),
  search: z.string().trim().max(150).optional().default(""),
  status: statusSchema.optional().default("FINALIZED"),
  bankAccountId: optionalUuidSchema,
  finalEventId: optionalUuidSchema,
  eventCodeChildId: optionalUuidSchema,
  eventCampaignId: optionalUuidSchema,
  memberId: optionalUuidSchema,
  memberLinkStatus: memberLinkStatusSchema.optional().default("ALL"),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(25)
}).superRefine(validatePeriod);

export const transactionInquiryReportQuerySchema = z.object({
  periodMode: periodModeSchema.optional(),
  month: monthSchema.optional(),
  date: dateSchema.optional(),
  search: z.string().trim().max(150).optional().default(""),
  status: statusSchema.optional().default("FINALIZED"),
  bankAccountId: optionalUuidSchema,
  finalEventId: optionalUuidSchema,
  eventCodeChildId: optionalUuidSchema,
  eventCampaignId: optionalUuidSchema,
  memberId: optionalUuidSchema,
  memberLinkStatus: memberLinkStatusSchema.optional().default("ALL"),
  includeFinancialSummary: queryBoolean(true),
  includeClassificationSummary: queryBoolean(true),
  includeTransactionDetail: queryBoolean(true)
}).superRefine((value, context) => {
  validatePeriod(value, context);
  if (!value.includeFinancialSummary && !value.includeClassificationSummary && !value.includeTransactionDetail) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["includeFinancialSummary"],
      message: "At least one report section must be selected"
    });
  }
});

export const financialIntegrityQuerySchema = z.object({
  periodMode: periodModeSchema.optional(),
  month: monthSchema.optional(),
  date: dateSchema.optional(),
  bankAccountId: optionalUuidSchema,
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(25),
  transferPage: z.coerce.number().int().min(1).optional().default(1)
}).superRefine(validatePeriod);
export type FinancialIntegrityQuery = Omit<z.infer<typeof financialIntegrityQuerySchema>, "transferPage"> & { transferPage?: number };

export const transactionInquiryParamsSchema = z.object({
  transactionId: z.string().uuid()
});

export const transactionInquiryMemberOptionsQuerySchema = z.object({
  search: z.string().trim().max(100).optional().default(""),
  limit: z.coerce.number().int().min(1).max(50).optional().default(20)
});

export type TransactionInquiryWorkspaceQuery = z.infer<typeof transactionInquiryWorkspaceQuerySchema>;
export type TransactionInquiryReportQuery = z.infer<typeof transactionInquiryReportQuerySchema>;
export type TransactionInquiryMemberOptionsQuery = z.infer<typeof transactionInquiryMemberOptionsQuerySchema>;
