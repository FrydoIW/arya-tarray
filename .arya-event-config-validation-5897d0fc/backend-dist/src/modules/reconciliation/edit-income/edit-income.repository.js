import { Prisma } from "@prisma/client";
import { HttpError } from "../../../lib/http.js";
import { prisma } from "../../../lib/prisma.js";
import { storedTransactionIsExpense, storedTransactionRequiresClassification } from "../reconciliation-classification.js";
import { assertCampaignClassification } from "../campaign-classification.js";
import { resolveTimeBasedUnits, selectTimeBasedClassificationRule } from "../time-based-classification.js";
import { assertConfirmedItemSaleUnchanged } from "../../item-sale/item-sale.service.js";
import { assertChildClassification, selectSingleEligibleChild } from "../event-child-classification.js";
import { timeBasedHistoryInclude } from "../../member/time-based/time-based-preview.js";
import { loadActiveStatementApprovalConfigWithEligibleApprovers } from "../reconciliation-approval.js";
const bankAccountSelect = {
    id: true,
    bankCode: true,
    bankName: true,
    accountNo: true,
    accountName: true,
    currencyCode: true
};
const eventCodeSelect = {
    id: true,
    code: true,
    eventName: true,
    eventType: true,
    activeFlag: true,
    timeRule: { select: { unitAmount: true, durationMonths: true, activeFlag: true } }
};
const statementSummarySelect = {
    id: true,
    fileName: true,
    periodFrom: true,
    periodTo: true,
    totalTransaction: true,
    totalCredit: true,
    totalDebit: true,
    status: true,
    uploadedAt: true,
    finalizedAt: true,
    bankAccount: { select: bankAccountSelect },
    uploadedBy: { select: { id: true, fullName: true } },
    approval: {
        select: {
            id: true,
            status: true,
            submittedAt: true,
            decidedAt: true,
            history: {
                where: { action: "APPROVED" },
                select: { id: true },
                take: 1
            }
        }
    }
};
export async function loadEditIncomeWorkspaceRecords(range) {
    const statements = await prisma.bankStatementUpload.findMany({
        where: {
            status: { in: ["FINALIZED", "CHECK"] },
            ...(range.mode === "DAY"
                ? { periodFrom: { lte: range.start }, periodTo: { gte: range.start } }
                : { periodFrom: { lt: range.end }, periodTo: { gte: range.start } }),
            approval: {
                is: {
                    history: { some: { action: "APPROVED" } }
                }
            }
        },
        select: statementSummarySelect,
        orderBy: [{ periodTo: "desc" }, { finalizedAt: "desc" }, { createdAt: "desc" }]
    });
    return { statements };
}
export async function loadEditIncomeDetailRecord(statementId) {
    const [statement, eventCodes, campaigns, eventCodeChildren] = await Promise.all([
        prisma.bankStatementUpload.findUnique({
            where: { id: statementId },
            include: {
                bankAccount: { select: bankAccountSelect },
                uploadedBy: { select: { id: true, fullName: true } },
                finalizedBy: { select: { id: true, fullName: true } },
                transactions: {
                    include: {
                        suggestedEventCode: { select: eventCodeSelect },
                        eventCode: { select: eventCodeSelect },
                        eventCodeChild: { select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true, capacity: true, unitAmount: true, durationMonths: true, displayOrder: true,
                                itemSaleConfig: { select: { unitPrice: true, stockOnHand: true, version: true } } } },
                        eventCampaign: { select: { id: true, campaignName: true } },
                        itemSalePurchase: { select: { id: true, quantity: true, unitPriceSnapshot: true, totalAmount: true, paymentAmountSnapshot: true, walletAppliedAmount: true, status: true, resolutionReason: true } },
                        ...timeBasedHistoryInclude
                    },
                    orderBy: [{ rowNo: "asc" }, { createdAt: "asc" }]
                },
                approval: {
                    include: {
                        history: {
                            orderBy: [{ actionAt: "asc" }, { id: "asc" }],
                            include: {
                                actionBy: { select: { id: true, fullName: true } }
                            }
                        }
                    }
                }
            }
        }),
        prisma.eventCode.findMany({
            where: {
                OR: [
                    { activeFlag: true },
                    { transactions: { some: { statementUploadId: statementId } } },
                    { suggestedTransactions: { some: { statementUploadId: statementId } } }
                ]
            },
            select: eventCodeSelect,
            orderBy: [{ activeFlag: "desc" }, { code: "asc" }, { eventName: "asc" }]
        }),
        prisma.eventCampaign.findMany({
            where: { OR: [
                    { activeFlag: true, eventCode: { activeFlag: true } },
                    { transactions: { some: { statementUploadId: statementId } } }
                ] },
            select: { id: true, eventCodeId: true, campaignName: true, startDate: true, endDate: true, activeFlag: true },
            orderBy: [{ activeFlag: "desc" }, { startDate: "desc" }, { campaignName: "asc" }]
        }),
        prisma.eventCodeChild.findMany({
            where: { OR: [
                    { activeFlag: true, eventCode: { activeFlag: true } },
                    { transactions: { some: { statementUploadId: statementId } } }
                ] },
            select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true, displayOrder: true,
                itemSaleConfig: { select: { unitPrice: true, stockOnHand: true, version: true } } },
            orderBy: [{ activeFlag: "desc" }, { displayOrder: "asc" }, { childCode: "asc" }, { childName: "asc" }]
        })
    ]);
    return { statement, eventCodes, campaigns, eventCodeChildren };
}
export async function executeEditIncomeCorrectionAtomic(input) {
    return prisma.$transaction(async (tx) => {
        const existingCorrections = input.corrections.filter((item) => item.action !== "ADDED");
        const statement = await tx.bankStatementUpload.findUnique({
            where: { id: input.statementId },
            select: {
                id: true,
                status: true,
                periodFrom: true,
                periodTo: true,
                approval: {
                    select: {
                        id: true,
                        status: true,
                        history: {
                            where: { action: "APPROVED" },
                            select: { id: true },
                            take: 1
                        },
                        correctionProposals: {
                            where: { status: "PENDING" },
                            select: { id: true },
                            take: 1
                        }
                    }
                },
                transactions: {
                    where: { id: { in: existingCorrections.map((change) => change.transactionId) } },
                    select: {
                        id: true,
                        transactionType: true,
                        originalAmount: true,
                        baseAmount: true,
                        eventCodeId: true,
                        eventCodeChildId: true,
                        eventCampaignId: true,
                        transactionDate: true,
                        remark: true,
                        reconciliationExcludedAt: true,
                        exclusionCategory: true,
                        itemSalePurchase: { select: { eventCodeChildId: true, quantity: true, unitPriceSnapshot: true, status: true, walletAppliedAmount: true } }
                    }
                }
            }
        });
        if (!statement)
            throw new HttpError(404, "Statement not found");
        if (statement.status !== "FINALIZED") {
            throw new HttpError(409, "Only Complete statements can be corrected. Reload the Edit Income workspace.");
        }
        if (!statement.approval || statement.approval.history.length === 0) {
            throw new HttpError(409, "This statement has no previous approved reconciliation result.");
        }
        if (!["APPROVED", "REJECTED"].includes(statement.approval.status)) {
            throw new HttpError(409, "This statement already has an active approval request. Reload the Edit Income workspace.");
        }
        if (statement.approval.correctionProposals.length > 0) {
            throw new HttpError(409, "This statement already has a pending correction proposal. Reload the Edit Income workspace.");
        }
        if (statement.transactions.length !== existingCorrections.length) {
            throw new HttpError(400, "One or more correction transactions do not belong to this statement.");
        }
        const currentById = new Map(statement.transactions.map((transaction) => [transaction.id, transaction]));
        const targetEventCodeIds = [...new Set(input.corrections.flatMap((change) => {
                if (change.action === "ADDED")
                    return change.eventCodeId ? [change.eventCodeId] : [];
                if (change.action !== "MODIFIED" || !change.eventCodeId)
                    return [];
                const current = currentById.get(change.transactionId);
                return current && current.eventCodeId !== change.eventCodeId ? [change.eventCodeId] : [];
            }))];
        const activeEventCodes = targetEventCodeIds.length
            ? await tx.eventCode.findMany({
                where: { id: { in: targetEventCodeIds }, activeFlag: true },
                select: { id: true }
            })
            : [];
        const activeEventCodeIds = new Set(activeEventCodes.map((item) => item.id));
        if (activeEventCodeIds.size !== targetEventCodeIds.length) {
            throw new HttpError(400, "One or more newly selected Final Events are inactive or no longer available.");
        }
        const selectedEventIds = [...new Set(input.corrections.flatMap((change) => change.action !== "EXCLUDED" && change.eventCodeId ? [change.eventCodeId] : []))];
        const selectedCampaignIds = [...new Set(input.corrections.flatMap((change) => change.action !== "EXCLUDED" && change.eventCampaignId ? [change.eventCampaignId] : []))];
        const [selectedEvents, selectedCampaigns, selectedChildren] = await Promise.all([
            tx.eventCode.findMany({ where: { id: { in: selectedEventIds } }, select: { id: true, eventType: true, activeFlag: true, timeRule: { select: { unitAmount: true, durationMonths: true, activeFlag: true } } } }),
            tx.eventCampaign.findMany({ where: { id: { in: selectedCampaignIds } }, select: { id: true, eventCodeId: true, activeFlag: true, startDate: true, endDate: true } }),
            tx.eventCodeChild.findMany({
                where: { eventCodeId: { in: selectedEventIds } },
                select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true, displayOrder: true,
                    capacity: true, unitAmount: true, durationMonths: true,
                    itemSaleConfig: { select: { unitPrice: true, stockOnHand: true } } }
            })
        ]);
        const selectedEventById = new Map(selectedEvents.map((event) => [event.id, event]));
        const selectedCampaignById = new Map(selectedCampaigns.map((campaign) => [campaign.id, campaign]));
        const childrenByParent = new Map();
        for (const child of selectedChildren) {
            const group = childrenByParent.get(child.eventCodeId) ?? [];
            group.push(child);
            childrenByParent.set(child.eventCodeId, group);
        }
        const proposalItems = [];
        for (const requested of input.corrections) {
            if (requested.action === "ADDED") {
                const transactionDate = new Date(`${requested.transactionDate}T00:00:00.000Z`);
                if ((statement.periodFrom && transactionDate < statement.periodFrom)
                    || (statement.periodTo && transactionDate > statement.periodTo)) {
                    throw new HttpError(400, "Manual adjustment date must be within the opened statement period.");
                }
                assertCampaignClassification({
                    eventCode: requested.eventCodeId ? selectedEventById.get(requested.eventCodeId) ?? null : null,
                    campaignId: requested.eventCampaignId ?? null,
                    campaign: requested.eventCampaignId ? selectedCampaignById.get(requested.eventCampaignId) ?? null : null,
                    transactionDate,
                    requiresClassification: requested.direction === "INCOMING",
                    requireComplete: true
                });
                const event = requested.eventCodeId ? selectedEventById.get(requested.eventCodeId) ?? null : null;
                if (requested.direction === "INCOMING" && event?.eventType === "TIME_BASED")
                    throw new HttpError(400, "TIME_BASED Event Codes are not available for manual adjustments because they have no MemberIdentity for sponsorship allocation.");
                const children = requested.eventCodeId ? childrenByParent.get(requested.eventCodeId) ?? [] : [];
                const childId = requested.eventCodeChildId ?? null;
                const child = childId ? children.find((item) => item.id === childId) ?? null : null;
                assertChildClassification({
                    eventCode: event,
                    childId,
                    child,
                    children,
                    requiresClassification: requested.direction === "INCOMING" || childId != null,
                    requireComplete: requested.direction === "INCOMING"
                });
                const effectiveChildId = requested.direction === "INCOMING" ? childId ?? selectSingleEligibleChild(event, children) : childId;
                const effectiveChild = effectiveChildId ? children.find((item) => item.id === effectiveChildId) ?? null : null;
                const itemSaleQuantity = requested.itemSaleQuantity ?? null;
                if (requested.direction === "INCOMING" && event?.eventType === "ITEM_SALE") {
                    if (!itemSaleQuantity || !effectiveChild?.itemSaleConfig)
                        throw new HttpError(400, "ITEM_SALE manual adjustment requires a configured item and positive quantity");
                    const total = effectiveChild.itemSaleConfig.unitPrice.mul(itemSaleQuantity);
                    if (new Prisma.Decimal(requested.amount).lessThan(total)) {
                        throw new HttpError(400, "ITEM_SALE bank amount cannot be lower than quantity × current unit price");
                    }
                }
                else if (itemSaleQuantity !== null)
                    throw new HttpError(400, "Item quantity is only valid for ITEM_SALE");
                proposalItems.push({
                    action: "ADDED",
                    proposedEventCodeId: requested.eventCodeId,
                    proposedEventCodeChildId: effectiveChildId,
                    proposedEventCampaignId: requested.eventCampaignId ?? null,
                    proposedItemSaleQuantity: itemSaleQuantity,
                    proposedRemark: requested.remark?.trim() || null,
                    correctionReason: requested.reason.trim(),
                    manualTransactionDate: transactionDate,
                    manualTransactionType: requested.direction === "INCOMING" ? "CR" : "DB",
                    manualDescription: requested.description.trim(),
                    manualOriginalAmount: requested.direction === "INCOMING" ? requested.amount : `-${requested.amount}`
                });
                continue;
            }
            const current = currentById.get(requested.transactionId);
            if (current.reconciliationExcludedAt && requested.action !== "EXCLUDED") {
                throw new HttpError(400, "An already excluded transaction cannot be corrected again.");
            }
            if (requested.action === "EXCLUDED") {
                if (current.reconciliationExcludedAt && (current.exclusionCategory ?? "UNRESOLVED") === (requested.exclusionCategory ?? "UNRESOLVED"))
                    throw new HttpError(400, "Choose a different evidence classification for this excluded transaction.");
                assertConfirmedItemSaleUnchanged(current.itemSalePurchase, null);
                proposalItems.push({
                    action: "EXCLUDED",
                    proposedExclusionCategory: requested.exclusionCategory ?? "UNRESOLVED",
                    beforeExcludedAt: current.reconciliationExcludedAt, beforeExclusionCategory: current.exclusionCategory,
                    bankTransactionId: current.id,
                    beforeEventCodeId: current.eventCodeId,
                    beforeEventCodeChildId: current.eventCodeChildId,
                    beforeEventCampaignId: current.eventCampaignId,
                    beforeItemSaleQuantity: current.itemSalePurchase?.quantity ?? null,
                    proposedEventCodeId: current.eventCodeId,
                    proposedEventCodeChildId: current.eventCodeChildId,
                    proposedEventCampaignId: current.eventCampaignId,
                    proposedItemSaleQuantity: current.itemSalePurchase?.quantity ?? null,
                    beforeRemark: current.remark?.trim() || null,
                    proposedRemark: current.remark?.trim() || null,
                    correctionReason: requested.reason.trim()
                });
                continue;
            }
            const requiresClassification = storedTransactionRequiresClassification(current);
            const isExpense = storedTransactionIsExpense(current);
            if (requiresClassification && !requested.eventCodeId) {
                throw new HttpError(400, "Final Event is required for this transaction.");
            }
            if (!requiresClassification && !isExpense && requested.eventCodeId) {
                throw new HttpError(400, "Final Event is not applicable to one or more selected bank transactions.");
            }
            if (isExpense && (requested.eventCampaignId || requested.itemSaleQuantity != null)) {
                throw new HttpError(400, "Expense correction accepts a Final Event and an optional Child.");
            }
            assertCampaignClassification({
                eventCode: requested.eventCodeId ? selectedEventById.get(requested.eventCodeId) ?? null : null,
                campaignId: requested.eventCampaignId ?? null,
                campaign: requested.eventCampaignId ? selectedCampaignById.get(requested.eventCampaignId) ?? null : null,
                transactionDate: current.transactionDate,
                requiresClassification,
                requireComplete: true,
                historicalCampaignId: current.eventCodeId === requested.eventCodeId ? current.eventCampaignId : null
            });
            const event = requested.eventCodeId ? selectedEventById.get(requested.eventCodeId) ?? null : null;
            const children = requested.eventCodeId ? childrenByParent.get(requested.eventCodeId) ?? [] : [];
            const childId = requested.eventCodeChildId ?? null;
            const child = childId ? children.find((item) => item.id === childId) ?? null : null;
            assertChildClassification({
                eventCode: event,
                childId,
                child,
                children,
                requiresClassification: requiresClassification || (isExpense && childId != null),
                requireComplete: requiresClassification,
                historicalChildId: current.eventCodeId === requested.eventCodeId ? current.eventCodeChildId : null
            });
            const effectiveChildId = requiresClassification ? childId ?? selectSingleEligibleChild(event, children) : childId;
            const effectiveChild = effectiveChildId ? children.find((item) => item.id === effectiveChildId) ?? null : null;
            if (requiresClassification)
                resolveTimeBasedUnits({ eventCode: event, rule: selectTimeBasedClassificationRule(event, effectiveChild), transaction: current, requiresClassification: true });
            const itemSaleQuantity = requiresClassification && event?.eventType === "ITEM_SALE" ? requested.itemSaleQuantity ?? current.itemSalePurchase?.quantity ?? null : null;
            assertConfirmedItemSaleUnchanged(current.itemSalePurchase, { childId: effectiveChildId, quantity: itemSaleQuantity });
            if (requiresClassification && event?.eventType === "ITEM_SALE") {
                if (!itemSaleQuantity || !effectiveChild?.itemSaleConfig)
                    throw new HttpError(400, "ITEM_SALE correction requires a configured item and positive quantity");
                const unitPrice = current.itemSalePurchase && current.eventCodeChildId === effectiveChildId
                    ? current.itemSalePurchase.unitPriceSnapshot
                    : effectiveChild.itemSaleConfig.unitPrice;
                const total = unitPrice.mul(itemSaleQuantity);
                const payment = current.originalAmount.plus(current.itemSalePurchase?.walletAppliedAmount ?? new Prisma.Decimal(0));
                if (!current.originalAmount.greaterThan(0) || payment.lessThan(total)) {
                    throw new HttpError(400, "ITEM_SALE original bank amount plus wallet funding cannot be lower than quantity × applicable unit price");
                }
            }
            else if (requested.itemSaleQuantity !== null && requested.itemSaleQuantity !== undefined) {
                throw new HttpError(400, "Item quantity is only valid for ITEM_SALE");
            }
            const normalizedRemark = requested.remark?.trim() || null;
            const currentRemark = current.remark?.trim() || null;
            if (current.eventCodeId === requested.eventCodeId && current.eventCodeChildId === effectiveChildId && current.eventCampaignId === (requested.eventCampaignId ?? null)
                && (current.itemSalePurchase?.quantity ?? null) === itemSaleQuantity && currentRemark === normalizedRemark)
                continue;
            proposalItems.push({
                action: "MODIFIED",
                bankTransactionId: current.id,
                beforeEventCodeId: current.eventCodeId,
                beforeEventCodeChildId: current.eventCodeChildId,
                beforeEventCampaignId: current.eventCampaignId,
                beforeItemSaleQuantity: current.itemSalePurchase?.quantity ?? null,
                proposedEventCodeId: requested.eventCodeId,
                proposedEventCodeChildId: effectiveChildId,
                proposedEventCampaignId: requested.eventCampaignId ?? null,
                proposedItemSaleQuantity: itemSaleQuantity,
                beforeRemark: currentRemark,
                proposedRemark: normalizedRemark
            });
        }
        if (proposalItems.length === 0) {
            throw new HttpError(400, "No Edit Income changes are available to Execute.");
        }
        const approvalConfig = await loadActiveStatementApprovalConfigWithEligibleApprovers(tx);
        if (!approvalConfig) {
            throw new HttpError(400, "Active Approval Configuration for Statement Upload is required before Execute.");
        }
        if (approvalConfig.approvers.length === 0) {
            throw new HttpError(400, "No current eligible configured approver is available for Statement Upload.");
        }
        if (!approvalConfig.approvers.some((approver) => approver.approverUserId !== input.userId)) {
            throw new HttpError(409, "A different eligible checker must be configured before this correction can be submitted.");
        }
        const now = new Date();
        const statementUpdate = await tx.bankStatementUpload.updateMany({
            where: { id: statement.id, status: "FINALIZED" },
            data: {
                status: "CHECK",
                executedAt: now,
                executedById: input.userId
            }
        });
        if (statementUpdate.count !== 1) {
            throw new HttpError(409, "This statement changed while Execute was running. Reload the Edit Income workspace.");
        }
        const approvalUpdate = await tx.reconciliationApproval.updateMany({
            where: {
                id: statement.approval.id,
                status: statement.approval.status
            },
            data: {
                status: "PENDING",
                submittedAt: now,
                submittedById: input.userId,
                decidedAt: null,
                decidedById: null,
                remark: null
            }
        });
        if (approvalUpdate.count !== 1) {
            throw new HttpError(409, "The approval request changed while Execute was running. Reload the Edit Income workspace.");
        }
        const proposal = await tx.reconciliationCorrectionProposal.create({
            data: {
                approvalId: statement.approval.id,
                statementUploadId: statement.id,
                proposedAt: now,
                proposedById: input.userId,
                items: { createMany: { data: proposalItems } },
                approvers: {
                    createMany: {
                        data: approvalConfig.approvers.map((assignment) => ({ userId: assignment.approverUserId }))
                    }
                }
            },
            select: { id: true }
        });
        await tx.reconciliationApprovalHistory.create({
            data: {
                approvalId: statement.approval.id,
                action: "SUBMITTED",
                remark: "Edit Income correction submitted for re-approval.",
                actionAt: now,
                actionById: input.userId
            }
        });
        return {
            statementId: statement.id,
            approvalId: statement.approval.id,
            proposalId: proposal.id,
            modifiedTransactions: proposalItems.filter((item) => item.action === "MODIFIED").length,
            addedAdjustments: proposalItems.filter((item) => item.action === "ADDED").length,
            excludedTransactions: proposalItems.filter((item) => item.action === "EXCLUDED").length
        };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
