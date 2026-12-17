import { prisma } from "../../../lib/prisma.js";
import { officialDonationTransactionWhere } from "../../member/member-donation.rules.js";
function transactionPeriodWhere(range) {
    return {
        reconciliationExcludedAt: null,
        statementUpload: { is: { status: { not: "WITHDRAWN" } } },
        transactionDate: {
            gte: range.periodStart,
            lt: range.periodEnd
        }
    };
}
function statementPeriodWhere(range) {
    return {
        status: { not: "WITHDRAWN" },
        AND: [
            { periodFrom: { lt: range.periodEnd } },
            { periodTo: { gte: range.periodStart } }
        ]
    };
}
export async function loadDashboardPeriodSummary(range) {
    const transactionWhere = transactionPeriodWhere(range);
    const statementWhere = statementPeriodWhere(range);
    const [totalStatements, totalTransactions, incoming, outgoing, completeTransactions, transactionStatusGroups, statementStatusGroups, rawTransactions] = await Promise.all([
        prisma.bankStatementUpload.count({ where: statementWhere }),
        prisma.bankTransaction.count({ where: transactionWhere }),
        prisma.bankTransaction.aggregate({
            where: { AND: [transactionWhere, { originalAmount: { gt: 0 } }] },
            _sum: { originalAmount: true },
            _count: { _all: true }
        }),
        prisma.bankTransaction.aggregate({
            where: { AND: [transactionWhere, { originalAmount: { lt: 0 } }] },
            _sum: { originalAmount: true },
            _count: { _all: true }
        }),
        prisma.bankTransaction.count({
            where: { AND: [transactionWhere, { status: "FINALIZED" }] }
        }),
        prisma.bankTransaction.groupBy({
            by: ["status"],
            where: transactionWhere,
            _count: { _all: true }
        }),
        prisma.bankStatementUpload.groupBy({
            by: ["status"],
            where: statementWhere,
            _count: { _all: true }
        }),
        prisma.bankTransaction.findMany({
            where: { AND: [transactionWhere, { status: "RAW" }] },
            select: {
                transactionType: true,
                originalAmount: true,
                eventCodeId: true,
                eventCodeChildId: true,
                eventCampaignId: true,
                eventCode: { select: { eventType: true } },
                eventCodeChild: { select: { id: true, activeFlag: true, eventCodeId: true } }
            }
        })
    ]);
    const rawChildParentIds = [...new Set(rawTransactions.map((transaction) => transaction.eventCodeId).filter((value) => Boolean(value)))];
    const rawChildren = rawChildParentIds.length
        ? await prisma.eventCodeChild.findMany({
            where: { eventCodeId: { in: rawChildParentIds } },
            select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true }
        })
        : [];
    return {
        totalStatements,
        totalTransactions,
        incomingAmount: incoming._sum.originalAmount,
        incomingTransactions: incoming._count._all,
        outgoingAmount: outgoing._sum.originalAmount,
        outgoingTransactions: outgoing._count._all,
        completeTransactions,
        transactionStatusGroups,
        statementStatusGroups,
        rawTransactions,
        rawChildren
    };
}
export async function loadDashboardTrendMonth(range) {
    const where = transactionPeriodWhere(range);
    const [totalTransactions, incoming, outgoing] = await Promise.all([
        prisma.bankTransaction.count({ where }),
        prisma.bankTransaction.aggregate({
            where: { AND: [where, { originalAmount: { gt: 0 } }] },
            _sum: { originalAmount: true }
        }),
        prisma.bankTransaction.aggregate({
            where: { AND: [where, { originalAmount: { lt: 0 } }] },
            _sum: { originalAmount: true }
        })
    ]);
    return {
        totalTransactions,
        incomingAmount: incoming._sum.originalAmount,
        outgoingAmount: outgoing._sum.originalAmount
    };
}
export async function loadTopFinalEvents(range) {
    const groups = await prisma.bankTransaction.groupBy({
        by: ["eventCodeId"],
        where: {
            AND: [
                transactionPeriodWhere(range),
                officialDonationTransactionWhere()
            ]
        },
        _count: { _all: true },
        _sum: { originalAmount: true },
        orderBy: { _sum: { originalAmount: "desc" } }
    });
    const childGroups = await prisma.bankTransaction.groupBy({
        by: ["eventCodeChildId"],
        where: {
            AND: [
                transactionPeriodWhere(range),
                officialDonationTransactionWhere(),
                { eventCodeChildId: { not: null } }
            ]
        },
        _count: { _all: true },
        _sum: { originalAmount: true },
        orderBy: { _sum: { originalAmount: "desc" } }
    });
    const ids = groups
        .map((group) => group.eventCodeId)
        .filter((value) => Boolean(value));
    const childIds = childGroups
        .map((group) => group.eventCodeChildId)
        .filter((value) => Boolean(value));
    const [eventCodes, children] = await Promise.all([
        ids.length
            ? prisma.eventCode.findMany({
                where: { id: { in: ids } },
                select: { id: true, code: true, eventName: true, category: true }
            })
            : Promise.resolve([]),
        childIds.length
            ? prisma.eventCodeChild.findMany({
                where: { id: { in: childIds } },
                select: { id: true, eventCodeId: true, childCode: true, childName: true }
            })
            : Promise.resolve([])
    ]);
    return { groups, childGroups, eventCodes, children };
}
export async function loadDashboardItemSales(range) {
    const where = {
        bankTransaction: { is: transactionPeriodWhere(range) }
    };
    const [statusGroups, confirmed, items] = await Promise.all([
        prisma.itemSalePurchase.groupBy({ by: ["status"], where, _count: { _all: true }, _sum: { quantity: true, totalAmount: true } }),
        prisma.itemSalePurchase.aggregate({ where: { AND: [where, { status: "CONFIRMED" }] }, _count: { _all: true }, _sum: { quantity: true, totalAmount: true } }),
        prisma.itemSalePurchase.groupBy({ by: ["eventCodeChildId"], where: { AND: [where, { status: "CONFIRMED" }] }, _count: { _all: true }, _sum: { quantity: true, totalAmount: true }, orderBy: { _sum: { totalAmount: "desc" } }, take: 10 })
    ]);
    const childIds = items.map(item => item.eventCodeChildId);
    const children = childIds.length ? await prisma.eventCodeChild.findMany({ where: { id: { in: childIds } }, select: { id: true, childCode: true, childName: true, itemSaleConfig: { select: { stockOnHand: true } } } }) : [];
    return { statusGroups, confirmed, items, children };
}
export async function loadDashboardRecentActivityCandidates() {
    const [statementUploads, approvalHistory, transactionHistory] = await Promise.all([
        prisma.bankStatementUpload.findMany({
            where: { status: { not: "WITHDRAWN" } },
            select: {
                id: true,
                fileName: true,
                periodFrom: true,
                periodTo: true,
                uploadedAt: true,
                bankAccount: { select: { bankCode: true, accountNo: true } },
                uploadedBy: { select: { fullName: true } }
            },
            orderBy: [{ uploadedAt: "desc" }, { id: "desc" }],
            take: 8
        }),
        prisma.reconciliationApprovalHistory.findMany({
            where: { action: { in: ["SUBMITTED", "APPROVED", "REJECTED"] } },
            select: {
                id: true,
                action: true,
                actionAt: true,
                remark: true,
                actionBy: { select: { fullName: true } },
                approval: {
                    select: {
                        statementUpload: {
                            select: {
                                id: true,
                                fileName: true,
                                periodFrom: true,
                                periodTo: true,
                                bankAccount: { select: { bankCode: true, accountNo: true } }
                            }
                        }
                    }
                }
            },
            orderBy: [{ actionAt: "desc" }, { id: "desc" }],
            take: 10
        }),
        prisma.bankTransactionHistory.findMany({
            where: {
                fieldName: { in: ["event_code_id", "remark"] },
                transaction: { is: { statementUpload: { is: { status: { not: "WITHDRAWN" } } } } }
            },
            select: {
                id: true,
                fieldName: true,
                changedAt: true,
                remark: true,
                changedBy: { select: { fullName: true } },
                transaction: {
                    select: {
                        id: true,
                        referenceNo: true,
                        description: true,
                        statementUpload: {
                            select: {
                                id: true,
                                periodFrom: true,
                                periodTo: true,
                                bankAccount: { select: { bankCode: true, accountNo: true } }
                            }
                        }
                    }
                }
            },
            orderBy: [{ changedAt: "desc" }, { id: "desc" }],
            take: 8
        })
    ]);
    return { statementUploads, approvalHistory, transactionHistory };
}
export function loadDashboardViewer(userId) {
    return prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, fullName: true, email: true }
    });
}
const officialMemberDonationWhere = (range) => ({
    AND: [
        officialDonationTransactionWhere(),
        { transactionDate: { gte: range.periodStart, lt: range.periodEnd } }
    ]
});
const registrationFollowUpTransactionWhere = (range) => ({
    // MemberIdentity is created and attached only by the shared eligible-incoming
    // discovery flow. Query its persisted relation; never reconstruct ownership
    // from sender text, status, or a guessed Final Event on the Dashboard.
    transactionDate: { gte: range.periodStart, lt: range.periodEnd }
});
export async function loadDashboardMemberRecords(range) {
    const followUpTransactionWhere = registrationFollowUpTransactionWhere(range);
    const [donationGroups, childDonationGroups, unverifiedIdentityCount, followUpIdentities] = await Promise.all([
        prisma.bankTransaction.groupBy({
            by: ["memberIdentityId", "eventCodeId"],
            where: officialMemberDonationWhere(range),
            _count: { _all: true },
            _sum: { originalAmount: true }
        }),
        prisma.bankTransaction.groupBy({
            by: ["memberIdentityId", "eventCodeChildId"],
            where: { AND: [officialMemberDonationWhere(range), { eventCodeChildId: { not: null } }] },
            _count: { _all: true },
            _sum: { originalAmount: true }
        }),
        prisma.memberIdentity.count({
            where: {
                verificationStatus: "UNVERIFIED",
                memberId: null,
                transactions: { some: followUpTransactionWhere }
            }
        }),
        prisma.memberIdentity.findMany({
            where: {
                verificationStatus: "UNVERIFIED",
                memberId: null,
                transactions: { some: followUpTransactionWhere }
            },
            select: { id: true, accountName: true, firstSeenAt: true, lastSeenAt: true, verificationStatus: true, memberId: true },
            orderBy: [{ lastSeenAt: "desc" }, { id: "asc" }],
            take: 5
        })
    ]);
    const identityIds = donationGroups.flatMap(group => group.memberIdentityId ? [group.memberIdentityId] : []);
    const eventCodeIds = donationGroups.flatMap(group => group.eventCodeId ? [group.eventCodeId] : []);
    const childIds = childDonationGroups.flatMap(group => group.eventCodeChildId ? [group.eventCodeChildId] : []);
    const followUpIds = followUpIdentities.map(identity => identity.id);
    const [identities, eventCodes, children, followUpTransactionGroups] = await Promise.all([
        identityIds.length ? prisma.memberIdentity.findMany({
            where: { id: { in: identityIds } },
            select: {
                id: true,
                verificationStatus: true,
                member: { select: { id: true, memberCode: true, memberName: true, activeFlag: true } }
            }
        }) : Promise.resolve([]),
        eventCodeIds.length ? prisma.eventCode.findMany({
            where: { id: { in: eventCodeIds } },
            select: { id: true, code: true, eventName: true, category: true }
        }) : Promise.resolve([]),
        childIds.length ? prisma.eventCodeChild.findMany({
            where: { id: { in: childIds } },
            select: { id: true, eventCodeId: true, childCode: true, childName: true }
        }) : Promise.resolve([]),
        followUpIds.length ? prisma.bankTransaction.groupBy({
            by: ["memberIdentityId"],
            where: { AND: [followUpTransactionWhere, { memberIdentityId: { in: followUpIds } }] },
            _count: { _all: true }
        }) : Promise.resolve([])
    ]);
    return { donationGroups, childDonationGroups, identities, eventCodes, children, unverifiedIdentityCount, followUpIdentities, followUpTransactionGroups };
}
