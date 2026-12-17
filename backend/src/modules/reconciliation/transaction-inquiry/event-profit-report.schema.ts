import { z } from "zod";
import { isValidPeriodDate } from "../../../lib/period.js";

const date = z.string().refine(isValidPeriodDate, "Use a valid YYYY-MM-DD date.");
export const eventProfitQuerySchema = z.object({
  periodMode: z.enum(["MONTH", "YEAR", "CUSTOM", "ALL_TIME"]).default("MONTH"),
  month: z.string().regex(/^(19\d{2}|20\d{2}|[3-9]\d{3})-(0[1-9]|1[0-2])$/).optional(),
  year: z.string().regex(/^(19\d{2}|20\d{2}|[3-9]\d{3})$/).refine(value => Number(value) <= 9998).optional(),
  from: date.optional(),
  to: date.optional(),
  eventCodeId: z.string().uuid().optional()
}).superRefine((value, context) => {
  if (value.periodMode === "CUSTOM" && (!value.from || !value.to || value.from > value.to)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["from"], message: "Choose a valid custom date range." });
  }
});

export type EventProfitQuery = z.infer<typeof eventProfitQuerySchema>;
