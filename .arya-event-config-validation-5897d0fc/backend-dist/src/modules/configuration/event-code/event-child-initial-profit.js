import { Prisma } from "@prisma/client";
import { z } from "zod";
import { HttpError } from "../../../lib/http.js";
import { isValidPeriodDate } from "../../../lib/period.js";
import { prisma } from "../../../lib/prisma.js";
import { lockEventCodeRows } from "./event-opening-balance.js";
export const childInitialProfitSchema = z.object({
    initialAccumulatedProfit: z.string().trim().regex(/^-?\d{1,17}(?:\.\d{1,2})?$/).nullable(),
    lastProfitCalculationDate: z.string().refine(isValidPeriodDate).nullable(),
    initialProfitRemark: z.string().trim().max(1000).nullable()
}).refine(value => (value.initialAccumulatedProfit == null) === (value.lastProfitCalculationDate == null), "Initial profit and calculation date must be supplied together.")
    .refine(value => Boolean(value.initialProfitRemark), "An audit remark is required.");
export async function updateChildInitialProfit(childId, input, userId) {
    return prisma.$transaction(async (tx) => {
        const target = await tx.eventCodeChild.findUnique({ where: { id: childId }, select: { eventCodeId: true } });
        if (!target)
            throw new HttpError(404, "Child not found");
        await lockEventCodeRows(tx, [target.eventCodeId]);
        const child = await tx.eventCodeChild.findUnique({ where: { id: childId } });
        if (!child || child.standaloneItem)
            throw new HttpError(404, "Child not found");
        const amount = input.initialAccumulatedProfit == null ? null : new Prisma.Decimal(input.initialAccumulatedProfit);
        const date = input.lastProfitCalculationDate ? new Date(`${input.lastProfitCalculationDate}T00:00:00.000Z`) : null;
        const beforeDate = child.lastProfitCalculationDate?.getTime() ?? null;
        if ((amount?.toFixed(2) ?? null) === (child.initialAccumulatedProfit?.toFixed(2) ?? null)
            && (date?.getTime() ?? null) === beforeDate && input.initialProfitRemark === child.initialProfitRemark)
            return;
        if (!amount && !child.initialAccumulatedProfit)
            throw new HttpError(400, "No initial profit is configured for this child.");
        for (const cutoff of [child.lastProfitCalculationDate, date]) {
            if (!cutoff)
                continue;
            const movement = await tx.bankTransaction.findFirst({ where: { eventCodeChildId: child.id, status: "FINALIZED",
                    reconciliationExcludedAt: null, transactionDate: { gte: cutoff }, statementUpload: { status: { not: "WITHDRAWN" } } },
                select: { id: true } });
            const transfer = await tx.memberEventCarryTransfer.findFirst({ where: { effectiveDate: { gte: cutoff }, OR: [
                        { sourceSubscription: { is: { eventCodeChildId: child.id } } },
                        { destinationSubscription: { is: { eventCodeChildId: child.id } } }
                    ] }, select: { id: true } });
            if (movement || transfer)
                throw new HttpError(409, "Initial profit is locked by finalized movement on or after its cutoff.");
        }
        await tx.eventCodeChild.update({ where: { id: childId }, data: {
                initialAccumulatedProfit: amount, lastProfitCalculationDate: date, initialProfitRemark: input.initialProfitRemark, updatedById: userId
            } });
        await tx.eventChildInitialProfitHistory.create({ data: {
                eventCodeChildId: childId, beforeProfit: child.initialAccumulatedProfit, afterProfit: amount,
                beforeDate: child.lastProfitCalculationDate, afterDate: date, beforeRemark: child.initialProfitRemark,
                afterRemark: input.initialProfitRemark, changedById: userId
            } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
export async function getChildInitialProfitHistory(childId, page) {
    const child = await prisma.eventCodeChild.findFirst({ where: { id: childId, standaloneItem: false }, select: { id: true } });
    if (!child)
        throw new HttpError(404, "Child not found");
    const where = { eventCodeChildId: childId };
    const [records, total] = await Promise.all([
        prisma.eventChildInitialProfitHistory.findMany({ where, orderBy: [{ changedAt: "desc" }, { id: "desc" }],
            skip: (page - 1) * 50, take: 50, include: { changedBy: { select: { id: true, fullName: true } } } }),
        prisma.eventChildInitialProfitHistory.count({ where })
    ]);
    const items = records.map(row => ({ ...row, beforeProfit: row.beforeProfit?.toFixed(2) ?? null,
        afterProfit: row.afterProfit?.toFixed(2) ?? null, beforeDate: row.beforeDate?.toISOString().slice(0, 10) ?? null,
        afterDate: row.afterDate?.toISOString().slice(0, 10) ?? null }));
    return { items, total, page, pageSize: 50 };
}
