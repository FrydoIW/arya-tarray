import { businessDayUtcRange } from "../../../lib/business-time.js";
import { HttpError } from "../../../lib/http.js";
import { prisma } from "../../../lib/prisma.js";
import { Prisma } from "@prisma/client";
import { requireApprovalSnapshotMembership } from "./approval-snapshot.domain.js";
import { lockEventCodeRows, lockUsedEventOpeningBalances } from "../../configuration/event-code/event-opening-balance.js";
import { assertCorrectionApprovalCampaignValid, assertCorrectionChildCapacityValid, correctionItemRequiresClassification } from "../../reconciliation/correction-approval-campaign.js";
import { synchronizeTimeBasedTransaction } from "../../member/time-based/member-time-based.service.js";
import { synchronizeCampaignContribution } from "../../member/campaign/member-campaign-wallet.service.js";
import { assertCorrectionItemSaleValid, synchronizeItemSaleTransaction } from "../../item-sale/item-sale.service.js";
import { timeBasedHistoryInclude } from "../../member/time-based/time-based-preview.js";
const DECIDED_STATUSES = ["APPROVED", "REJECTED"];
const ALREADY_DECIDED_MESSAGE = "This approval request has already been decided. Reload the approval queue.";
const snapshotApproverSelect = {
    userId: true,
    user: {
        select: {
            id: true,
            fullName: true,
            email: true,
            status: true
        }
    }
};
const queueItemInclude = {
    statementUpload: {
        select: {
            id: true,
            periodFrom: true,
            periodTo: true,
            totalTransaction: true,
            totalCredit: true,
            totalDebit: true,
            status: true,
            bankAccount: {
                select: {
                    id: true,
                    bankCode: true,
                    bankName: true,
                    accountNo: true,
                    accountName: true,
                    currencyCode: true
                }
            },
            uploadedBy: {
                select: {
                    id: true,
                    fullName: true
                }
            }
        }
    },
    decidedBy: {
        select: {
            id: true,
            fullName: true
        }
    },
    approvers: {
        select: { userId: true }
    },
    correctionProposals: {
        select: {
            id: true,
            status: true,
            approvers: { select: { userId: true } }
        },
        orderBy: [{ proposedAt: "desc" }, { createdAt: "desc" }],
        take: 1
    }
};
function effectiveQueueApprovers(item) {
    return item.correctionProposals[0]?.approvers ?? item.approvers;
}
export async function loadSignApprovalWorkspace(userId) {
    const { start: today, end: tomorrow } = businessDayUtcRange();
    // A reconciliation approval row is reused for re-approval cycles. Use the OR
    // only as a DB-side candidate reduction, then evaluate the latest correction
    // snapshot in memory. This prevents an old snapshot from granting visibility
    // to the current pending cycle without scanning the entire approval table.
    const candidateScope = {
        OR: [
            { approvers: { some: { userId } } },
            { correctionProposals: { some: { approvers: { some: { userId } } } } }
        ]
    };
    const [candidateApprovals, pendingSnapshotRows] = await Promise.all([
        prisma.reconciliationApproval.findMany({
            where: candidateScope,
            include: queueItemInclude,
            orderBy: [{ submittedAt: "desc" }, { createdAt: "desc" }]
        }),
        prisma.reconciliationApproval.findMany({
            where: { status: "PENDING" },
            select: {
                approvers: { select: { userId: true } },
                correctionProposals: {
                    select: { approvers: { select: { userId: true } } },
                    orderBy: [{ proposedAt: "desc" }, { createdAt: "desc" }],
                    take: 1
                }
            }
        })
    ]);
    const approvals = candidateApprovals.filter((item) => effectiveQueueApprovers(item).some((assignment) => assignment.userId === userId));
    const approvalIds = approvals.map((item) => item.id);
    const pendingApproval = approvals.filter((item) => item.status === "PENDING").length;
    const legacyPendingApproval = pendingSnapshotRows.filter((item) => effectiveQueueApprovers(item).length === 0).length;
    const historyScope = approvalIds.length > 0 ? { approvalId: { in: approvalIds } } : { approvalId: { in: [] } };
    const [approvedToday, rejectedToday, totalDecided] = await Promise.all([
        prisma.reconciliationApprovalHistory.count({
            where: {
                ...historyScope,
                action: "APPROVED",
                actionAt: { gte: today, lt: tomorrow }
            }
        }),
        prisma.reconciliationApprovalHistory.count({
            where: {
                ...historyScope,
                action: "REJECTED",
                actionAt: { gte: today, lt: tomorrow }
            }
        }),
        prisma.reconciliationApprovalHistory.count({
            where: { ...historyScope, action: { in: [...DECIDED_STATUSES] } }
        })
    ]);
    return {
        eligible: true,
        summary: {
            pendingApproval,
            approvedToday,
            rejectedToday,
            totalDecided,
            legacyPendingApproval
        },
        approvals
    };
}
export async function loadSignApprovalDetail(approvalId, userId) {
    const approval = await prisma.reconciliationApproval.findUnique({
        where: { id: approvalId },
        include: {
            statementUpload: {
                include: {
                    bankAccount: {
                        select: {
                            id: true,
                            bankCode: true,
                            bankName: true,
                            accountNo: true,
                            accountName: true,
                            currencyCode: true
                        }
                    },
                    uploadedBy: {
                        select: {
                            id: true,
                            fullName: true
                        }
                    },
                    transactions: {
                        include: {
                            suggestedEventCode: {
                                select: {
                                    id: true,
                                    code: true,
                                    eventName: true
                                }
                            },
                            eventCode: {
                                select: {
                                    id: true,
                                    code: true,
                                    eventName: true,
                                    eventType: true,
                                    timeRule: { select: { unitAmount: true, durationMonths: true, activeFlag: true } }
                                }
                            },
                            eventCodeChild: { select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true, capacity: true, unitAmount: true, durationMonths: true } },
                            eventCampaign: { select: { id: true, campaignName: true } },
                            itemSalePurchase: { select: { id: true, quantity: true, unitPriceSnapshot: true, totalAmount: true, paymentAmountSnapshot: true, status: true, resolutionReason: true } },
                            ...timeBasedHistoryInclude
                        },
                        orderBy: [{ rowNo: "asc" }, { createdAt: "asc" }],
                        take: 10
                    },
                    _count: {
                        select: { transactions: true }
                    }
                }
            },
            submittedBy: {
                select: {
                    id: true,
                    fullName: true
                }
            },
            decidedBy: {
                select: {
                    id: true,
                    fullName: true
                }
            },
            history: {
                include: {
                    actionBy: {
                        select: {
                            id: true,
                            fullName: true
                        }
                    }
                },
                orderBy: [{ actionAt: "asc" }, { id: "asc" }]
            },
            approvers: {
                select: snapshotApproverSelect,
                orderBy: [{ createdAt: "asc" }, { id: "asc" }]
            },
            correctionProposals: {
                include: {
                    proposedBy: { select: { id: true, fullName: true } },
                    decidedBy: { select: { id: true, fullName: true } },
                    approvers: {
                        select: snapshotApproverSelect,
                        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
                    },
                    items: {
                        include: {
                            bankTransaction: {
                                select: {
                                    id: true,
                                    rowNo: true,
                                    transactionDate: true,
                                    referenceNo: true,
                                    description: true,
                                    originalAmount: true,
                                    sourceType: true,
                                    itemSalePurchase: { select: { quantity: true, unitPriceSnapshot: true, totalAmount: true, status: true } }
                                }
                            },
                            beforeEventCode: { select: { id: true, code: true, eventName: true, eventType: true } },
                            proposedEventCode: { select: { id: true, code: true, eventName: true, eventType: true } },
                            beforeEventCodeChild: { select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true } },
                            proposedEventCodeChild: { select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true } },
                            beforeEventCampaign: { select: { id: true, campaignName: true } },
                            proposedEventCampaign: { select: { id: true, campaignName: true } }
                        },
                        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
                    }
                },
                orderBy: [{ proposedAt: "desc" }, { createdAt: "desc" }],
                take: 1
            }
        }
    });
    if (!approval) {
        return {
            eligible: true,
            approval: null,
            checkedTransactions: 0,
            needsReviewTransactions: 0
        };
    }
    const correctionProposal = approval.correctionProposals[0] ?? null;
    const effectiveApprovers = correctionProposal?.approvers ?? approval.approvers;
    requireApprovalSnapshotMembership(effectiveApprovers, userId);
    const [checkedTransactions, needsReviewTransactions, approvedManualAdjustments, approvedExcludedBankTransactions] = await Promise.all([
        prisma.bankTransaction.count({
            where: {
                statementUploadId: approval.statementUploadId,
                status: "CHECK"
            }
        }),
        prisma.bankTransaction.count({
            where: {
                statementUploadId: approval.statementUploadId,
                status: { not: "CHECK" }
            }
        }),
        prisma.bankTransaction.findMany({
            where: {
                statementUploadId: approval.statementUploadId,
                status: "FINALIZED",
                sourceType: "MANUAL",
                reconciliationExcludedAt: null
            },
            select: { originalAmount: true }
        }),
        prisma.bankTransaction.findMany({
            where: {
                statementUploadId: approval.statementUploadId,
                status: "FINALIZED",
                sourceType: "BANK",
                reconciliationExcludedAt: { not: null }
            },
            select: { originalAmount: true }
        })
    ]);
    return {
        eligible: true,
        approval,
        correctionProposal,
        approvers: effectiveApprovers,
        checkedTransactions,
        needsReviewTransactions,
        approvedManualAdjustments,
        approvedExcludedBankTransactions
    };
}
export async function decideSignApprovalAtomic(input) {
    return prisma.$transaction(async (tx) => {
        const current = await tx.reconciliationApproval.findUnique({
            where: { id: input.approvalId },
            select: {
                id: true,
                status: true,
                submittedAt: true,
                submittedById: true,
                statementUploadId: true,
                statementUpload: {
                    select: { id: true, status: true }
                },
                approvers: { select: { userId: true } },
                correctionProposals: {
                    where: { status: "PENDING" },
                    select: {
                        id: true,
                        status: true,
                        proposedById: true,
                        approvers: { select: { userId: true } },
                        items: {
                            select: {
                                id: true,
                                action: true,
                                bankTransactionId: true,
                                beforeEventCodeId: true,
                                beforeEventCodeChildId: true,
                                beforeEventCampaignId: true,
                                proposedEventCodeId: true,
                                proposedEventCodeChildId: true,
                                proposedEventCampaignId: true,
                                beforeItemSaleQuantity: true,
                                proposedItemSaleQuantity: true,
                                beforeRemark: true,
                                proposedRemark: true,
                                correctionReason: true,
                                proposedExclusionCategory: true, beforeExcludedAt: true, beforeExclusionCategory: true,
                                manualTransactionDate: true,
                                manualTransactionType: true,
                                manualDescription: true,
                                manualOriginalAmount: true,
                                bankTransaction: {
                                    select: {
                                        id: true,
                                        eventCodeId: true,
                                        eventCodeChildId: true,
                                        eventCampaignId: true,
                                        remark: true,
                                        reconciliationExcludedAt: true, exclusionCategory: true,
                                        transactionDate: true,
                                        transactionType: true,
                                        originalAmount: true,
                                        baseAmount: true,
                                        itemSalePurchase: { select: { id: true, status: true, eventCodeChildId: true, quantity: true, unitPriceSnapshot: true, walletAppliedAmount: true } },
                                        memberIdentity: { select: { memberId: true, verificationStatus: true } }
                                    }
                                }
                            },
                            orderBy: [{ createdAt: "asc" }, { id: "asc" }]
                        }
                    },
                    orderBy: [{ proposedAt: "desc" }, { createdAt: "desc" }],
                    take: 1
                }
            }
        });
        if (!current)
            throw new HttpError(404, "Approval request not found");
        const correctionProposal = current.correctionProposals[0] ?? null;
        const requestMakerId = correctionProposal?.proposedById ?? current.submittedById;
        if (requestMakerId === input.userId) {
            throw new HttpError(403, "The request maker cannot approve or reject their own request.");
        }
        requireApprovalSnapshotMembership(correctionProposal?.approvers ?? current.approvers, input.userId);
        if (current.status !== "PENDING")
            throw new HttpError(409, ALREADY_DECIDED_MESSAGE);
        if (current.statementUpload.status !== "CHECK") {
            throw new HttpError(409, "This statement is no longer Pending Approval. Reload the approval queue.");
        }
        const unresolvedDuplicates = await tx.bankStatementUploadDuplicate.count({
            where: { matchType: "POSSIBLE", resolutionStatus: "PENDING_REVIEW",
                importedBankTransaction: { is: { statementUploadId: current.statementUploadId } } }
        });
        if (unresolvedDuplicates > 0) {
            throw new HttpError(409, `${unresolvedDuplicates} POSSIBLE duplicate${unresolvedDuplicates === 1 ? " requires" : "s require"} an admin decision before approval.`);
        }
        const eventIds = input.decision === "APPROVED" ? [
            ...(await tx.bankTransaction.findMany({ where: { statementUploadId: current.statementUploadId }, select: { eventCodeId: true } }))
                .map(row => row.eventCodeId).filter((id) => Boolean(id)),
            ...((correctionProposal?.items ?? []).flatMap(item => [item.beforeEventCodeId, item.proposedEventCodeId])
                .filter((id) => Boolean(id)))
        ] : [];
        if (eventIds.length)
            await lockEventCodeRows(tx, eventIds);
        const now = new Date();
        const updateResult = await tx.reconciliationApproval.updateMany({
            where: {
                id: input.approvalId,
                status: "PENDING"
            },
            data: {
                status: input.decision,
                decidedAt: now,
                decidedById: input.userId,
                remark: input.remark ?? null
            }
        });
        if (updateResult.count !== 1)
            throw new HttpError(409, ALREADY_DECIDED_MESSAGE);
        const itemSaleQuantities = new Map();
        if (correctionProposal) {
            if (input.decision === "APPROVED") {
                // A proposal only stages intent: the Event Code, its Child, or its Campaign may have
                // been reconfigured between Execute and Sign Approval. Revalidate the
                // values that are about to become official against the CURRENT persisted
                // configuration before the first BankTransaction mutation, so a stale
                // proposal aborts the whole decision transaction with no partial writes.
                await assertCorrectionApprovalCampaignValid(tx, correctionProposal.items);
                await assertCorrectionChildCapacityValid(tx, correctionProposal.items);
                await assertCorrectionItemSaleValid(tx, correctionProposal.items.filter(item => item.action === "EXCLUDED" || correctionItemRequiresClassification(item)));
                for (const item of correctionProposal.items) {
                    if (item.action === "MODIFIED") {
                        if (!item.bankTransaction || item.bankTransaction.eventCodeId !== item.beforeEventCodeId
                            || item.bankTransaction.eventCodeChildId !== item.beforeEventCodeChildId
                            || item.bankTransaction.eventCampaignId !== item.beforeEventCampaignId
                            || (item.bankTransaction.remark?.trim() || null) !== item.beforeRemark) {
                            throw new HttpError(409, "Official transaction data changed after this correction was proposed. No correction was applied.");
                        }
                        await tx.bankTransaction.update({
                            where: { id: item.bankTransaction.id },
                            data: {
                                eventCodeId: item.proposedEventCodeId,
                                eventCodeChildId: item.proposedEventCodeChildId,
                                eventCampaignId: item.proposedEventCampaignId,
                                remark: item.proposedRemark
                            }
                        });
                        itemSaleQuantities.set(item.bankTransaction.id, item.proposedItemSaleQuantity);
                        if (item.beforeEventCodeId !== item.proposedEventCodeId) {
                            await tx.bankTransactionHistory.create({ data: {
                                    bankTransactionId: item.bankTransaction.id,
                                    fieldName: "event_code_id",
                                    oldValue: item.beforeEventCodeId,
                                    newValue: item.proposedEventCodeId,
                                    remark: "Approved Edit Income correction",
                                    changedAt: now,
                                    changedById: input.userId
                                } });
                        }
                        if (item.beforeEventCodeChildId !== item.proposedEventCodeChildId) {
                            await tx.bankTransactionHistory.create({ data: {
                                    bankTransactionId: item.bankTransaction.id,
                                    fieldName: "event_code_child_id",
                                    oldValue: item.beforeEventCodeChildId,
                                    newValue: item.proposedEventCodeChildId,
                                    remark: "Approved Edit Income correction",
                                    changedAt: now,
                                    changedById: input.userId
                                } });
                        }
                        if (item.beforeEventCampaignId !== item.proposedEventCampaignId) {
                            await tx.bankTransactionHistory.create({ data: {
                                    bankTransactionId: item.bankTransaction.id,
                                    fieldName: "event_campaign_id",
                                    oldValue: item.beforeEventCampaignId,
                                    newValue: item.proposedEventCampaignId,
                                    remark: "Approved Edit Income correction",
                                    changedAt: now,
                                    changedById: input.userId
                                } });
                        }
                        if (item.beforeRemark !== item.proposedRemark) {
                            await tx.bankTransactionHistory.create({ data: {
                                    bankTransactionId: item.bankTransaction.id,
                                    fieldName: "remark",
                                    oldValue: item.beforeRemark,
                                    newValue: item.proposedRemark,
                                    remark: "Approved Edit Income correction",
                                    changedAt: now,
                                    changedById: input.userId
                                } });
                        }
                    }
                    else if (item.action === "EXCLUDED") {
                        if (!item.bankTransaction
                            || (item.bankTransaction.reconciliationExcludedAt?.getTime() ?? null) !== (item.beforeExcludedAt?.getTime() ?? null)
                            || (item.bankTransaction.exclusionCategory ?? null) !== (item.beforeExclusionCategory ?? null)) {
                            throw new HttpError(409, "An excluded transaction changed after this correction was proposed. No correction was applied.");
                        }
                        await tx.bankTransaction.update({
                            where: { id: item.bankTransaction.id },
                            data: item.beforeExcludedAt ? { exclusionCategory: item.proposedExclusionCategory ?? "UNRESOLVED" } : {
                                reconciliationExcludedAt: now,
                                reconciliationExcludedById: input.userId,
                                reconciliationExclusionReason: item.correctionReason,
                                exclusionCategory: item.proposedExclusionCategory ?? "UNRESOLVED"
                            }
                        });
                        await tx.bankTransactionHistory.create({ data: { bankTransactionId: item.bankTransaction.id,
                                fieldName: "exclusion_category", oldValue: item.beforeExclusionCategory, newValue: item.proposedExclusionCategory ?? "UNRESOLVED",
                                remark: item.correctionReason, changedAt: now, changedById: input.userId } });
                        itemSaleQuantities.set(item.bankTransaction.id, null);
                        if (!item.beforeExcludedAt)
                            await tx.bankTransactionHistory.create({ data: {
                                    bankTransactionId: item.bankTransaction.id,
                                    fieldName: "reconciliation_excluded_at",
                                    oldValue: null,
                                    newValue: now.toISOString(),
                                    remark: item.correctionReason,
                                    changedAt: now,
                                    changedById: input.userId
                                } });
                    }
                    else if (item.action === "ADDED") {
                        const transaction = await tx.bankTransaction.create({
                            data: {
                                statementUploadId: current.statementUploadId,
                                rowNo: null,
                                transactionDate: item.manualTransactionDate,
                                transactionType: item.manualTransactionType,
                                description: item.manualDescription,
                                originalAmount: item.manualOriginalAmount,
                                baseAmount: item.manualOriginalAmount && item.manualOriginalAmount.greaterThan(0)
                                    ? item.manualOriginalAmount
                                    : null,
                                eventCodeId: item.proposedEventCodeId,
                                eventCodeChildId: item.proposedEventCodeChildId,
                                eventCampaignId: item.proposedEventCampaignId,
                                remark: item.proposedRemark,
                                status: "FINALIZED",
                                sourceType: "MANUAL",
                                correctionReason: item.correctionReason,
                                manualAddedAt: now,
                                manualAddedById: correctionProposal.proposedById
                            },
                            select: { id: true }
                        });
                        await tx.reconciliationCorrectionItem.update({
                            where: { id: item.id },
                            data: { bankTransactionId: transaction.id }
                        });
                        itemSaleQuantities.set(transaction.id, item.proposedItemSaleQuantity);
                        await tx.bankTransactionHistory.create({ data: {
                                bankTransactionId: transaction.id,
                                fieldName: "source_type",
                                oldValue: null,
                                newValue: "MANUAL",
                                remark: item.correctionReason,
                                changedAt: now,
                                changedById: input.userId
                            } });
                    }
                }
            }
            const proposalUpdate = await tx.reconciliationCorrectionProposal.updateMany({
                where: { id: correctionProposal.id, status: "PENDING" },
                data: { status: input.decision, decidedAt: now, decidedById: input.userId }
            });
            if (proposalUpdate.count !== 1)
                throw new HttpError(409, ALREADY_DECIDED_MESSAGE);
            await tx.bankStatementUpload.update({
                where: { id: current.statementUploadId },
                data: input.decision === "APPROVED"
                    ? { status: "FINALIZED", finalizedAt: now, finalizedById: input.userId }
                    : { status: "FINALIZED" }
            });
        }
        else {
            const statementStatus = input.decision === "APPROVED" ? "FINALIZED" : "RAW";
            await tx.bankStatementUpload.update({
                where: { id: current.statementUploadId },
                data: input.decision === "APPROVED"
                    ? {
                        status: statementStatus,
                        finalizedAt: now,
                        finalizedById: input.userId
                    }
                    : {
                        status: statementStatus,
                        finalizedAt: null,
                        finalizedById: null
                    }
            });
            await tx.bankTransaction.updateMany({
                where: { statementUploadId: current.statementUploadId },
                data: { status: statementStatus }
            });
        }
        if (input.decision === "APPROVED") {
            await lockUsedEventOpeningBalances(tx, eventIds);
            const changedTimeBasedTransactionIds = new Set(correctionProposal?.items
                .filter((item) => item.bankTransactionId && (item.action === "EXCLUDED" || (item.action === "MODIFIED" && (item.beforeEventCodeId !== item.proposedEventCodeId || item.beforeEventCodeChildId !== item.proposedEventCodeChildId))))
                .map((item) => item.bankTransactionId) ?? []);
            const timeBasedTransactions = await tx.bankTransaction.findMany({
                where: {
                    statementUploadId: current.statementUploadId,
                    status: "FINALIZED",
                    OR: [
                        { originalAmount: { gt: 0 }, eventCode: { is: { eventType: "TIME_BASED" } } },
                        { memberEventCoverages: { some: { coverageStatus: "ACTIVE" } } },
                        { memberEventBalanceLedger: { some: { entryType: "PAYMENT", entryStatus: "ACTIVE" } } }
                    ]
                },
                select: { id: true }
            });
            for (const transaction of timeBasedTransactions) {
                await synchronizeTimeBasedTransaction(tx, transaction.id, input.userId, { recalculate: changedTimeBasedTransactionIds.has(transaction.id) });
            }
            // Reconcile transactions that are Campaign now OR that still carry Campaign
            // evidence from before a correction (for example Campaign -> TIME_BASED).
            const campaignTransactions = await tx.bankTransaction.findMany({
                where: { statementUploadId: current.statementUploadId, status: "FINALIZED", OR: [
                        { originalAmount: { gt: 0 }, eventCode: { is: { eventType: "CAMPAIGN" } } },
                        { memberEventCampaignAllocations: { some: {} } },
                        { memberEventCampaignWalletEntries: { some: {} } }
                    ] },
                select: { id: true }
            });
            for (const transaction of campaignTransactions)
                await synchronizeCampaignContribution(tx, transaction.id, input.userId);
            const itemSaleTransactions = await tx.bankTransaction.findMany({
                where: { statementUploadId: current.statementUploadId, OR: [
                        { originalAmount: { gt: 0 }, eventCode: { is: { eventType: "ITEM_SALE" } } },
                        { itemSalePurchase: { isNot: null } }
                    ] },
                select: { id: true, itemSalePurchase: { select: { status: true } } }
            });
            for (const transaction of itemSaleTransactions) {
                await synchronizeItemSaleTransaction(tx, transaction.id, input.userId, {
                    quantity: correctionProposal ? itemSaleQuantities.get(transaction.id) : undefined,
                    reason: correctionProposal ? "Approved Edit Income ITEM_SALE correction" : "Approved Statement ITEM_SALE confirmation",
                    strict: correctionProposal ? transaction.itemSalePurchase?.status === "CONFIRMED" : false
                });
            }
        }
        await tx.reconciliationApprovalHistory.create({
            data: {
                approvalId: current.id,
                action: input.decision,
                remark: input.remark ?? null,
                actionAt: now,
                actionById: input.userId
            }
        });
        return tx.reconciliationApproval.findUniqueOrThrow({
            where: { id: current.id },
            select: {
                id: true,
                status: true,
                decidedAt: true,
                remark: true,
                statementUpload: {
                    select: { id: true, status: true }
                },
                decidedBy: {
                    select: {
                        id: true,
                        fullName: true
                    }
                }
            }
        });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
