import { prisma } from "../../../lib/prisma.js";
import { HttpError } from "../../../lib/http.js";
import { Prisma } from "@prisma/client";
import { finalizedEventMovementExists, lockEventCodeRows } from "./event-opening-balance.js";
const updatedByInclude = {
    children: { where: { standaloneItem: false }, select: { id: true, initialAccumulatedProfit: true, lastProfitCalculationDate: true } },
    updatedBy: {
        select: {
            id: true,
            fullName: true
        }
    },
    openingBalanceHistory: { orderBy: { changedAt: "desc" }, take: 1,
        include: { changedBy: { select: { id: true, fullName: true } } } },
    initialProfitHistory: { orderBy: { changedAt: "desc" }, take: 1,
        include: { changedBy: { select: { id: true, fullName: true } } } }
};
export function listEventCodes(search) {
    return prisma.eventCode.findMany({
        where: search
            ? {
                OR: [
                    { code: { contains: search } },
                    { eventName: { contains: search } },
                    { category: { contains: search } },
                    { description: { contains: search } }
                ]
            }
            : undefined,
        include: updatedByInclude,
        orderBy: [{ activeFlag: "desc" }, { code: "asc" }]
    });
}
export async function listEventOpeningBalanceHistory(eventCodeId, page) {
    const event = await prisma.eventCode.findUnique({ where: { id: eventCodeId }, select: { id: true } });
    if (!event)
        throw new HttpError(404, "Event Code not found");
    const [items, total] = await Promise.all([
        prisma.eventOpeningBalanceHistory.findMany({ where: { eventCodeId }, orderBy: [{ changedAt: "desc" }, { id: "desc" }],
            skip: (page - 1) * 50, take: 50, include: { changedBy: { select: { id: true, fullName: true } } } }),
        prisma.eventOpeningBalanceHistory.count({ where: { eventCodeId } })
    ]);
    return { items, total, page, pageSize: 50 };
}
export async function listEventInitialProfitHistory(eventCodeId, page) {
    const event = await prisma.eventCode.findUnique({ where: { id: eventCodeId }, select: { id: true } });
    if (!event)
        throw new HttpError(404, "Event Code not found");
    const [items, total] = await Promise.all([
        prisma.eventInitialProfitHistory.findMany({ where: { eventCodeId }, orderBy: [{ changedAt: "desc" }, { id: "desc" }],
            skip: (page - 1) * 50, take: 50, include: { changedBy: { select: { id: true, fullName: true } } } }),
        prisma.eventInitialProfitHistory.count({ where: { eventCodeId } })
    ]);
    return { items, total, page, pageSize: 50 };
}
export function findEventCodeUsage(ids) {
    if (ids.length === 0)
        return Promise.resolve([]);
    return prisma.eventCode.findMany({
        where: { id: { in: ids } },
        select: {
            id: true,
            code: true,
            _count: {
                select: {
                    suggestedTransactions: true,
                    transactions: true,
                    campaigns: true,
                    memberSubscriptions: true,
                    itemSalePurchases: true,
                    openingBalanceHistory: true,
                    initialProfitHistory: true
                }
            },
            timeRule: { select: { eventCodeId: true } },
            openingBalance: true,
            initialAccumulatedProfit: true,
            children: { select: { itemSaleConfig: { select: { eventCodeChildId: true } } } }
        }
    });
}
export async function applyEventCodeChangesAtomic(data) {
    return prisma.$transaction(async (tx) => {
        await lockEventCodeRows(tx, data.updates.filter(item => item.input.openingBalanceChanged || item.input.initialProfitChanged).map(item => item.id));
        const requestedTypes = new Map(data.updates.map((item) => [item.id, item.input.eventType]));
        const currentTypes = await tx.eventCode.findMany({
            where: { id: { in: [...requestedTypes.keys()] } },
            select: { id: true, eventType: true, code: true, timeRule: { select: { eventCodeId: true } },
                children: { select: { itemSaleConfig: { select: { eventCodeChildId: true } } } },
                _count: { select: { transactions: true, memberSubscriptions: true, itemSalePurchases: true } } }
        });
        for (const current of currentTypes) {
            const nextType = requestedTypes.get(current.id);
            if (current.eventType !== "TIME_BASED" && nextType === "TIME_BASED" && current._count.transactions > 0) {
                throw new HttpError(409, `Event Code ${current.code} with transaction history cannot become TIME_BASED. Create a new Event Code instead.`);
            }
            if (current.eventType === "TIME_BASED" && nextType !== "TIME_BASED" && (current._count.transactions > 0 || current._count.memberSubscriptions > 0 || current.timeRule)) {
                throw new HttpError(409, `TIME_BASED Event Code ${current.code} with a Time Rule, transaction or subscription history must remain TIME_BASED. Deactivate it instead.`);
            }
            if (current.eventType !== "ITEM_SALE" && nextType === "ITEM_SALE" && current._count.transactions > 0) {
                throw new HttpError(409, `Event Code ${current.code} with transaction history cannot become ITEM_SALE. Create a new Event Code instead.`);
            }
            if (current.eventType === "ITEM_SALE" && nextType !== "ITEM_SALE" && (current._count.transactions > 0 || current._count.itemSalePurchases > 0 || current.children.some(child => child.itemSaleConfig))) {
                throw new HttpError(409, `ITEM_SALE Event Code ${current.code} with item configuration, purchase or transaction history must remain ITEM_SALE. Deactivate it instead.`);
            }
        }
        const nonCampaignIds = data.updates.filter((item) => item.input.eventType !== "CAMPAIGN").map((item) => item.id);
        if (nonCampaignIds.length) {
            const used = await tx.eventCode.findFirst({ where: { id: { in: nonCampaignIds }, campaigns: { some: {} } }, select: { code: true } });
            if (used)
                throw new HttpError(409, `Event Code ${used.code} has Campaign history. Deactivate it instead.`);
        }
        const nonTimeBasedIds = data.updates.filter((item) => item.input.eventType !== "TIME_BASED").map((item) => item.id);
        if (nonTimeBasedIds.length) {
            const used = await tx.eventCode.findFirst({ where: { id: { in: nonTimeBasedIds }, OR: [{ memberSubscriptions: { some: {} } }, { timeRule: { isNot: null } }] }, select: { code: true } });
            if (used)
                throw new HttpError(409, `Event Code ${used.code} has a Time Rule or Time-Based subscription history. Deactivate it instead.`);
        }
        if (data.deletes.length > 0) {
            await tx.eventCode.deleteMany({
                where: { id: { in: data.deletes } }
            });
        }
        for (const update of data.updates) {
            if (update.input.initialProfitChanged) {
                if (update.input.initialAccumulatedProfit != null && await tx.eventCodeChild.count({
                    where: { eventCodeId: update.id, standaloneItem: false }
                }))
                    throw new HttpError(409, "Configure initial profit on the Event Code Children.");
                const current = await tx.eventCode.findUniqueOrThrow({ where: { id: update.id },
                    select: { initialAccumulatedProfit: true, lastProfitCalculationDate: true, initialProfitRemark: true } });
                if ((current.initialAccumulatedProfit?.toFixed(2) ?? null) !== update.input.beforeInitialProfit
                    || current.lastProfitCalculationDate?.toISOString().slice(0, 10) !== update.input.beforeInitialProfitDate?.toISOString().slice(0, 10)
                    || current.initialProfitRemark !== update.input.beforeInitialProfitRemark) {
                    throw new HttpError(409, "Initial profit changed while this Event Code was being edited. Reload and review it.");
                }
                for (const date of [current.lastProfitCalculationDate, update.input.lastProfitCalculationDate]) {
                    if (date && await finalizedEventMovementExists(tx, update.id, date)) {
                        throw new HttpError(409, "Initial profit cannot change after finalized event movement exists on or after its cutoff.");
                    }
                }
            }
            if (update.input.openingBalanceChanged) {
                const current = await tx.eventCode.findUniqueOrThrow({ where: { id: update.id },
                    select: { openingBalance: true, openingBalanceDate: true, openingBalanceRemark: true, openingBalanceLockedAt: true } });
                const currentDate = current.openingBalanceDate?.toISOString().slice(0, 10) ?? null;
                const beforeDate = update.input.beforeOpeningBalanceDate?.toISOString().slice(0, 10) ?? null;
                if ((current.openingBalance?.toFixed(2) ?? null) !== update.input.beforeOpeningBalance || currentDate !== beforeDate
                    || current.openingBalanceRemark !== update.input.beforeOpeningBalanceRemark) {
                    throw new HttpError(409, "Opening Balance changed while this Event Code was being edited. Reload and review it.");
                }
                if (current.openingBalanceLockedAt)
                    throw new HttpError(409, "Opening Balance is locked for this Event Code.");
                for (const date of [current.openingBalanceDate, update.input.openingBalanceDate]) {
                    if (date && await finalizedEventMovementExists(tx, update.id, date)) {
                        throw new HttpError(409, "Opening Balance cannot change because finalized event transactions exist on or after its date.");
                    }
                }
            }
            await tx.eventCode.update({
                where: { id: update.id },
                data: {
                    code: update.input.code,
                    eventName: update.input.eventName,
                    category: update.input.category,
                    eventType: update.input.eventType,
                    description: update.input.description,
                    activeFlag: update.input.activeFlag,
                    ...(update.input.openingBalanceChanged ? {
                        openingBalance: update.input.openingBalance,
                        openingBalanceDate: update.input.openingBalanceDate,
                        openingBalanceRemark: update.input.openingBalanceRemark
                    } : {}),
                    ...(update.input.initialProfitChanged ? {
                        initialAccumulatedProfit: update.input.initialAccumulatedProfit,
                        lastProfitCalculationDate: update.input.lastProfitCalculationDate,
                        initialProfitRemark: update.input.initialProfitRemark
                    } : {}),
                    updatedById: data.userId
                }
            });
            await tx.eventCodeChild.updateMany({
                where: { eventCodeId: update.id, standaloneItem: true },
                data: { childCode: update.input.code, childName: update.input.eventName }
            });
            if (update.input.openingBalanceChanged)
                await tx.eventOpeningBalanceHistory.create({ data: {
                        eventCodeId: update.id,
                        beforeBalance: update.input.beforeOpeningBalance,
                        afterBalance: update.input.openingBalance,
                        beforeDate: update.input.beforeOpeningBalanceDate,
                        afterDate: update.input.openingBalanceDate,
                        beforeRemark: update.input.beforeOpeningBalanceRemark,
                        afterRemark: update.input.openingBalanceRemark,
                        changedById: data.userId
                    } });
            if (update.input.initialProfitChanged)
                await tx.eventInitialProfitHistory.create({ data: {
                        eventCodeId: update.id,
                        beforeProfit: update.input.beforeInitialProfit,
                        afterProfit: update.input.initialAccumulatedProfit,
                        beforeDate: update.input.beforeInitialProfitDate,
                        afterDate: update.input.lastProfitCalculationDate,
                        beforeRemark: update.input.beforeInitialProfitRemark,
                        afterRemark: update.input.initialProfitRemark,
                        changedById: data.userId
                    } });
        }
        for (const create of data.creates) {
            const created = await tx.eventCode.create({
                data: {
                    code: create.code,
                    eventName: create.eventName,
                    category: create.category,
                    eventType: create.eventType,
                    description: create.description,
                    activeFlag: create.activeFlag,
                    openingBalance: create.openingBalance,
                    openingBalanceDate: create.openingBalanceDate,
                    openingBalanceRemark: create.openingBalanceRemark,
                    initialAccumulatedProfit: create.initialAccumulatedProfit,
                    lastProfitCalculationDate: create.lastProfitCalculationDate,
                    initialProfitRemark: create.initialProfitRemark,
                    createdById: data.userId,
                    updatedById: data.userId
                }
            });
            if (create.openingBalance != null)
                await tx.eventOpeningBalanceHistory.create({ data: {
                        eventCodeId: created.id, afterBalance: create.openingBalance, afterDate: create.openingBalanceDate,
                        afterRemark: create.openingBalanceRemark, changedById: data.userId
                    } });
            if (create.initialAccumulatedProfit != null)
                await tx.eventInitialProfitHistory.create({ data: {
                        eventCodeId: created.id, afterProfit: create.initialAccumulatedProfit,
                        afterDate: create.lastProfitCalculationDate, afterRemark: create.initialProfitRemark, changedById: data.userId
                    } });
        }
        return tx.eventCode.findMany({
            include: updatedByInclude,
            orderBy: [{ activeFlag: "desc" }, { code: "asc" }]
        });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
