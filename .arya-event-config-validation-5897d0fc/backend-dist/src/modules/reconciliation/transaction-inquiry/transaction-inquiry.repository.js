import { Prisma } from "@prisma/client";
import { prisma } from "../../../lib/prisma.js";
const eventCodeSelect = {
    id: true,
    code: true,
    eventName: true,
    activeFlag: true,
    eventType: true,
    timeRule: { select: { unitAmount: true, durationMonths: true, activeFlag: true } }
};
const bankAccountSelect = {
    id: true,
    bankCode: true,
    bankName: true,
    accountNo: true,
    accountName: true,
    currencyCode: true,
    activeFlag: true
};
const transactionListSelect = {
    id: true,
    transactionDate: true,
    transactionType: true,
    referenceNo: true,
    senderName: true,
    operatorSenderName: true,
    description: true,
    originalAmount: true,
    suffixCode: true,
    baseAmount: true,
    status: true,
    remark: true,
    sourceType: true,
    correctionReason: true,
    manualAddedAt: true,
    reconciliationExcludedAt: true,
    reconciliationExclusionReason: true,
    suggestedEventCode: { select: eventCodeSelect },
    eventCode: { select: eventCodeSelect },
    eventCodeChild: { select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true } },
    eventCampaign: { select: { id: true, campaignName: true, activeFlag: true, eventCodeId: true } },
    itemSalePurchase: { select: { id: true, quantity: true, unitPriceSnapshot: true, totalAmount: true, paymentAmountSnapshot: true, walletAppliedAmount: true, status: true, resolutionReason: true, confirmedAt: true, reversedAt: true } },
    memberIdentity: {
        select: {
            id: true,
            accountName: true,
            verificationStatus: true,
            member: {
                select: { id: true, memberCode: true, memberName: true, initialName: true, activeFlag: true }
            }
        }
    },
    statementUpload: {
        select: {
            id: true,
            fileName: true,
            periodFrom: true,
            periodTo: true,
            bankAccount: { select: bankAccountSelect }
        }
    }
};
export function buildTransactionInquiryWhere(filter) {
    const search = filter.search.trim();
    const conditions = [
        { transactionDate: { gte: filter.periodStart, lt: filter.periodEnd } },
        // Transaction Inquiry represents the current official reconciliation view.
        // Excluded rows remain in the database/audit trail but no longer contribute
        // to normal inquiry totals or generated reports after approval.
        { reconciliationExcludedAt: null },
        { statementUpload: { is: { status: { not: "WITHDRAWN" } } } }
    ];
    if (filter.status !== "ALL")
        conditions.push({ status: filter.status });
    if (filter.bankAccountId)
        conditions.push({ statementUpload: { is: { bankAccountId: filter.bankAccountId } } });
    if (filter.finalEventId)
        conditions.push({ eventCodeId: filter.finalEventId });
    if (filter.eventCodeChildId)
        conditions.push({ eventCodeChildId: filter.eventCodeChildId });
    if (filter.eventCampaignId)
        conditions.push({ eventCampaignId: filter.eventCampaignId });
    if (filter.memberId)
        conditions.push({ memberIdentity: { is: { memberId: filter.memberId } } });
    if (filter.memberLinkStatus === "LINKED") {
        conditions.push({ memberIdentity: { is: { member: { isNot: null } } } });
    }
    else if (filter.memberLinkStatus === "UNLINKED") {
        conditions.push({ OR: [{ memberIdentityId: null }, { memberIdentity: { is: { memberId: null } } }] });
    }
    if (search) {
        conditions.push({
            OR: [
                { description: { contains: search } },
                { referenceNo: { contains: search } },
                { senderName: { contains: search } },
                { operatorSenderName: { contains: search } },
                { transactionType: { contains: search } },
                { statementUpload: { is: { fileName: { contains: search } } } },
                { statementUpload: { is: { bankAccount: { is: { accountNo: { contains: search } } } } } },
                { statementUpload: { is: { bankAccount: { is: { accountName: { contains: search } } } } } }
            ]
        });
    }
    return { AND: conditions };
}
export async function loadTransactionInquiryWorkspaceRecords(input) {
    const where = buildTransactionInquiryWhere(input.filter);
    const total = await prisma.bankTransaction.count({ where });
    const totalPages = Math.max(1, Math.ceil(total / input.pageSize));
    const page = Math.min(input.page, totalPages);
    const skip = (page - 1) * input.pageSize;
    const historicalEventWhere = {
        OR: [
            { activeFlag: true },
            ...(input.filter.finalEventId ? [{ id: input.filter.finalEventId }] : []),
            {
                transactions: {
                    some: {
                        transactionDate: { gte: input.filter.periodStart, lt: input.filter.periodEnd },
                        reconciliationExcludedAt: null
                    }
                }
            }
        ]
    };
    const [transactions, totalCredit, totalDebit, completeTransactions, bankAccounts, eventOptions, eventCodeChildOptions, campaignOptions] = await Promise.all([
        prisma.bankTransaction.findMany({
            where,
            select: transactionListSelect,
            orderBy: [{ transactionDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
            skip,
            take: input.pageSize
        }),
        prisma.bankTransaction.groupBy({
            by: ["statementUploadId"],
            where: { AND: [where, { originalAmount: { gt: 0 } }] },
            _sum: { originalAmount: true },
            _count: { _all: true }
        }),
        prisma.bankTransaction.groupBy({
            by: ["statementUploadId"],
            where: { AND: [where, { originalAmount: { lt: 0 } }] },
            _sum: { originalAmount: true },
            _count: { _all: true }
        }),
        prisma.bankTransaction.count({ where: { AND: [where, { status: "FINALIZED" }] } }),
        prisma.bankAccount.findMany({
            select: bankAccountSelect,
            orderBy: [{ bankCode: "asc" }, { accountNo: "asc" }]
        }),
        prisma.eventCode.findMany({
            where: historicalEventWhere,
            select: eventCodeSelect,
            orderBy: [{ activeFlag: "desc" }, { code: "asc" }, { eventName: "asc" }]
        }),
        prisma.eventCodeChild.findMany({
            where: { OR: [
                    { activeFlag: true },
                    ...(input.filter.eventCodeChildId ? [{ id: input.filter.eventCodeChildId }] : []),
                    { transactions: { some: { transactionDate: { gte: input.filter.periodStart, lt: input.filter.periodEnd }, reconciliationExcludedAt: null } } }
                ] },
            select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true },
            orderBy: [{ activeFlag: "desc" }, { childCode: "asc" }, { childName: "asc" }]
        }),
        prisma.eventCampaign.findMany({
            where: { OR: [
                    { activeFlag: true },
                    ...(input.filter.eventCampaignId ? [{ id: input.filter.eventCampaignId }] : []),
                    { transactions: { some: { reconciliationExcludedAt: null } } }
                ] },
            select: { id: true, campaignName: true, eventCodeId: true, activeFlag: true },
            orderBy: [{ activeFlag: "desc" }, { campaignName: "asc" }]
        })
    ]);
    const statementIds = [...new Set([...totalCredit, ...totalDebit].map(row => row.statementUploadId))];
    const statementCurrencies = await prisma.bankStatementUpload.findMany({
        where: { id: { in: statementIds } },
        select: { id: true, bankAccount: { select: { currencyCode: true } } }
    });
    const currencyByStatement = new Map(statementCurrencies.map(row => [row.id, row.bankAccount.currencyCode]));
    const grouped = new Map();
    for (const row of statementCurrencies) {
        const currencyCode = row.bankAccount.currencyCode;
        grouped.set(currencyCode, { currencyCode, credit: new Prisma.Decimal(0), debit: new Prisma.Decimal(0) });
    }
    for (const row of totalCredit) {
        const group = grouped.get(currencyByStatement.get(row.statementUploadId));
        group.credit = group.credit.plus(row._sum.originalAmount ?? 0);
    }
    for (const row of totalDebit) {
        const group = grouped.get(currencyByStatement.get(row.statementUploadId));
        group.debit = group.debit.minus(row._sum.originalAmount ?? 0);
    }
    const currencyTotals = [...grouped.values()].sort((a, b) => a.currencyCode.localeCompare(b.currencyCode));
    const single = currencyTotals.length === 1 ? currencyTotals[0] : null;
    return {
        transactions,
        total,
        page,
        currencyTotals: currencyTotals.map(row => ({ currencyCode: row.currencyCode, credit: row.credit.toFixed(2), debit: row.debit.toFixed(2) })),
        totalCredit: single?.credit ?? null,
        totalDebit: single?.debit.negated() ?? null,
        incomingTransactions: totalCredit.reduce((count, row) => count + row._count._all, 0),
        outgoingTransactions: totalDebit.reduce((count, row) => count + row._count._all, 0),
        completeTransactions,
        bankAccounts,
        eventOptions,
        eventCodeChildOptions,
        campaignOptions
    };
}
export async function loadTransactionInquiryDetailRecord(transactionId) {
    return prisma.bankTransaction.findUnique({
        where: { id: transactionId },
        include: {
            suggestedEventCode: { select: eventCodeSelect },
            eventCode: { select: eventCodeSelect },
            eventCodeChild: { select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true } },
            eventCampaign: { select: { id: true, campaignName: true, eventCodeId: true, activeFlag: true } },
            itemSalePurchase: {
                include: {
                    inventoryMovements: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: { createdBy: { select: { id: true, fullName: true } } } },
                    confirmedBy: { select: { id: true, fullName: true } },
                    reversedBy: { select: { id: true, fullName: true } }
                }
            },
            itemSaleFund: {
                include: {
                    entries: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: { createdBy: { select: { id: true, fullName: true } } } },
                    allocations: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: {
                            purchase: { select: { id: true, status: true, quantity: true, totalAmount: true } },
                            createdBy: { select: { id: true, fullName: true } }, reversedBy: { select: { id: true, fullName: true } }
                        } }
                }
            },
            memberEventCoverages: { where: { coverageStatus: "ACTIVE", coverageSource: "TRANSACTION" }, select: { subscription: { select: { id: true, memberId: true, referenceNo: true, displayName: true } }, coverageFrom: true, coverageTo: true, unitAmountSnapshot: true, grantedUnits: true, durationMonthsSnapshot: true }, take: 1 },
            memberEventBalanceLedger: { where: { entryType: "PAYMENT" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                select: { entryStatus: true, amountDelta: true, unitAmountSnapshot: true, durationMonthsSnapshot: true,
                    subscription: { select: { id: true, memberId: true, eventCodeId: true, referenceNo: true, displayName: true } } } },
            manualAddedBy: { select: { id: true, fullName: true } },
            reconciliationExcludedBy: { select: { id: true, fullName: true } },
            memberIdentity: {
                select: {
                    id: true,
                    accountName: true,
                    verificationStatus: true,
                    member: { select: { id: true, memberCode: true, memberName: true, initialName: true, activeFlag: true } }
                }
            },
            statementUpload: {
                include: {
                    bankAccount: { select: bankAccountSelect },
                    uploadedBy: { select: { id: true, fullName: true } },
                    executedBy: { select: { id: true, fullName: true } },
                    finalizedBy: { select: { id: true, fullName: true } },
                    approval: {
                        select: {
                            id: true,
                            status: true,
                            submittedAt: true,
                            decidedAt: true
                        }
                    }
                }
            },
            history: {
                include: {
                    changedBy: { select: { id: true, fullName: true } }
                },
                orderBy: [{ changedAt: "desc" }, { id: "desc" }]
            }
        }
    });
}
export async function loadTimeBasedCarryAfterPayment(subscriptionId, transactionDate, bankTransactionId) {
    const result = await prisma.memberEventBalanceLedger.aggregate({
        where: { subscriptionId, entryStatus: "ACTIVE", OR: [
                { effectiveDate: { lt: transactionDate } },
                { effectiveDate: transactionDate, bankTransactionId: { lte: bankTransactionId } }
            ] },
        _sum: { amountDelta: true }
    });
    return result._sum.amountDelta;
}
export async function loadTransactionInquiryReportRecords(input) {
    const where = buildTransactionInquiryWhere(input.filter);
    const [count, transactions, userBankAccounts] = await Promise.all([
        prisma.bankTransaction.count({ where }),
        prisma.bankTransaction.findMany({
            where,
            select: transactionListSelect,
            orderBy: [{ transactionDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
            take: input.limit + 1
        }),
        input.filter.bankAccountId
            ? prisma.bankAccount.findMany({ where: { id: input.filter.bankAccountId }, select: bankAccountSelect })
            : prisma.bankAccount.findMany({
                where: { statements: { some: { transactions: { some: {
                                    transactionDate: { gte: input.filter.periodStart, lt: input.filter.periodEnd },
                                    reconciliationExcludedAt: null
                                } } } } },
                select: bankAccountSelect,
                orderBy: [{ bankCode: "asc" }, { accountNo: "asc" }]
            })
    ]);
    return { count, transactions, bankAccounts: userBankAccounts };
}
export async function loadReportGeneratedBy(userId) {
    return prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, fullName: true, email: true }
    });
}
export async function loadEventCodeLabels(ids) {
    if (ids.length === 0)
        return [];
    return prisma.eventCode.findMany({
        where: { id: { in: ids } },
        select: eventCodeSelect
    });
}
export function loadTransactionInquiryEventOption(eventCodeId) {
    return prisma.eventCode.findUnique({ where: { id: eventCodeId }, select: eventCodeSelect });
}
export function loadTransactionInquiryCampaignOption(eventCampaignId) {
    return prisma.eventCampaign.findUnique({ where: { id: eventCampaignId }, select: { id: true, campaignName: true } });
}
export function loadTransactionInquiryChildOption(eventCodeChildId) {
    return prisma.eventCodeChild.findUnique({ where: { id: eventCodeChildId }, select: { id: true, childCode: true, childName: true } });
}
export function loadChildLabels(ids) {
    return ids.length ? prisma.eventCodeChild.findMany({ where: { id: { in: ids } }, select: { id: true, childCode: true, childName: true } }) : Promise.resolve([]);
}
export function loadCampaignLabels(ids) {
    return ids.length ? prisma.eventCampaign.findMany({ where: { id: { in: ids } }, select: { id: true, campaignName: true } }) : Promise.resolve([]);
}
const memberOptionSelect = {
    id: true,
    memberCode: true,
    memberName: true,
    initialName: true,
    activeFlag: true
};
export function loadTransactionInquiryMemberOptions(search, limit) {
    const term = search.trim();
    return prisma.member.findMany({
        where: term ? {
            OR: [
                { memberCode: { contains: term } },
                { memberName: { contains: term } },
                { initialName: { contains: term } }
            ]
        } : undefined,
        select: memberOptionSelect,
        orderBy: [{ activeFlag: "desc" }, { memberCode: "asc" }],
        take: limit
    });
}
export function loadTransactionInquiryMemberOption(memberId) {
    return prisma.member.findUnique({ where: { id: memberId }, select: memberOptionSelect });
}
