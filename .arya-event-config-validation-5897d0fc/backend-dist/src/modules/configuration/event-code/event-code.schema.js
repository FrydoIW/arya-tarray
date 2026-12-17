import { z } from "zod";
import { EVENT_TYPES } from "./event-type.js";
import { isValidPeriodDate } from "../../../lib/period.js";
const code = z.string().trim().regex(/^\d{3}$/, "Code harus terdiri dari tepat 3 digit");
const eventName = z.string().trim().min(1, "Event name wajib diisi").max(150);
const category = z
    .union([z.string().trim().max(50), z.null()])
    .optional()
    .transform((value) => value || null);
export const eventCodeExecuteValueSchema = z.object({
    code,
    eventName,
    category,
    eventType: z.enum(EVENT_TYPES).default("STANDARD"),
    description: z.string().trim().max(500).nullable(),
    openingBalance: z.string().trim().regex(/^-?\d{1,17}(?:\.\d{1,2})?$/, "Opening Balance must have at most 17 integer and 2 decimal digits.").nullable().optional(),
    openingBalanceDate: z.string().refine(isValidPeriodDate, "Opening Balance Date must be a valid YYYY-MM-DD date.").nullable().optional(),
    openingBalanceRemark: z.string().trim().max(1000).nullable().optional(),
    initialAccumulatedProfit: z.string().trim().regex(/^-?\d{1,17}(?:\.\d{1,2})?$/, "Initial Accumulated Profit must have at most 17 integer and 2 decimal digits.").nullable().optional(),
    lastProfitCalculationDate: z.string().refine(isValidPeriodDate, "Last Profit Calculation Date must be a valid YYYY-MM-DD date.").nullable().optional(),
    initialProfitRemark: z.string().trim().max(1000).nullable().optional(),
    activeFlag: z.boolean()
});
export const eventCodeExecuteSchema = z
    .object({
    creates: z.array(eventCodeExecuteValueSchema).default([]),
    updates: z.array(z.object({
        id: z.string().trim().min(1),
        input: eventCodeExecuteValueSchema
    })).default([]),
    deletes: z.array(z.string().trim().min(1)).default([])
})
    .refine((value) => value.creates.length > 0 || value.updates.length > 0 || value.deletes.length > 0, { message: "Tidak ada perubahan untuk dieksekusi" });
export const eventCodeListSchema = z.object({
    search: z.string().trim().optional()
});
export const eventCodeBulkPreviewBodySchema = z.object({
    stagedCodes: z.preprocess((value) => {
        if (value === undefined || value === "")
            return [];
        if (typeof value !== "string")
            return value;
        try {
            return JSON.parse(value);
        }
        catch {
            return value;
        }
    }, z.array(code).max(1000))
});
