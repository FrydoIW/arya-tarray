import { HttpError } from "../../lib/http.js";
import { assertCampaignClassification } from "./campaign-classification.js";
import { assertChildClassification } from "./event-child-classification.js";
import { childConfigurationComplete, subscriptionOccupiesSlot, businessDayUtcStart, tryResolveChildSlot } from "../member/time-based/time-based-child-domain.js";
import { storedTransactionIsExpense, storedTransactionRequiresClassification } from "./reconciliation-classification.js";
export const STALE_CAMPAIGN_PROPOSAL_MESSAGE = "Campaign configuration changed after this correction was proposed. Refresh or recreate the correction before approval.";
export const STALE_CHILD_PROPOSAL_MESSAGE = "Child configuration changed after this correction was proposed. Refresh or recreate the correction before approval.";
/**
 * Loads the CURRENT persisted Event Code, Child, and Campaign state for every
 * classification a correction proposal intends to make official. Only the
 * distinct ids actually referenced by the proposal are read.
 */
export async function loadPersistedCorrectionClassification(tx, items) {
    const eventCodeIds = [...new Set(items.flatMap((item) => item.action !== "EXCLUDED" && item.proposedEventCodeId ? [item.proposedEventCodeId] : []))];
    const campaignIds = [...new Set(items.flatMap((item) => item.action !== "EXCLUDED" && item.proposedEventCampaignId ? [item.proposedEventCampaignId] : []))];
    const childIds = [...new Set(items.flatMap((item) => item.action !== "EXCLUDED" && item.proposedEventCodeChildId ? [item.proposedEventCodeChildId] : []))];
    const [eventCodes, campaigns, children] = await Promise.all([
        eventCodeIds.length
            ? tx.eventCode.findMany({
                where: { id: { in: eventCodeIds } },
                select: { id: true, eventType: true, activeFlag: true }
            })
            : Promise.resolve([]),
        campaignIds.length
            ? tx.eventCampaign.findMany({
                where: { id: { in: campaignIds } },
                select: { id: true, eventCodeId: true, activeFlag: true, startDate: true, endDate: true }
            })
            : Promise.resolve([]),
        childIds.length
            ? tx.eventCodeChild.findMany({
                where: { id: { in: childIds } },
                select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true }
            })
            : Promise.resolve([])
    ]);
    return {
        eventCodeById: new Map(eventCodes.map((event) => [event.id, event])),
        campaignById: new Map(campaigns.map((campaign) => [campaign.id, campaign])),
        childById: new Map(children.map((child) => [child.id, child])),
        childrenByParentId: children.reduce((grouped, child) => {
            const group = grouped.get(child.eventCodeId) ?? [];
            group.push(child);
            grouped.set(child.eventCodeId, group);
            return grouped;
        }, new Map())
    };
}
/**
 * True when the stored transaction is an eligible incoming credit and therefore
 * must carry a Final Event. Manual adjustments are staged as CR when incoming,
 * so they always require classification.
 */
export function correctionItemRequiresClassification(item) {
    if (item.action === "ADDED")
        return item.manualTransactionType === "CR";
    if (!item.bankTransaction)
        return false;
    return storedTransactionRequiresClassification(item.bankTransaction);
}
export function correctionItemIsExpense(item) {
    if (item.action === "ADDED")
        return item.manualTransactionType === "DB";
    return item.bankTransaction ? storedTransactionIsExpense(item.bankTransaction) : false;
}
/**
 * Revalidates ONE proposal item against the currently persisted classification.
 * Reuses the canonical Campaign eligibility rules used by Statement Upload and
 * Edit Income proposal creation - no second rule set is introduced.
 *
 * `historicalCampaignId` keeps the canonical exemption for a Campaign that the
 * transaction is already officially linked to, mirroring the proposal-time call.
 */
export function assertCorrectionCampaignStillValid(input) {
    const { item, eventCodeById, campaignById } = input;
    const proposedEventCodeId = item.proposedEventCodeId ?? null;
    const proposedCampaignId = item.proposedEventCampaignId ?? null;
    if (proposedEventCodeId && !eventCodeById.has(proposedEventCodeId)) {
        throw new HttpError(409, `${STALE_CAMPAIGN_PROPOSAL_MESSAGE} The proposed Final Event no longer exists.`);
    }
    const eventCode = proposedEventCodeId ? eventCodeById.get(proposedEventCodeId) ?? null : null;
    if (eventCode && eventCode.eventType === "CAMPAIGN" && proposedCampaignId && !campaignById.has(proposedCampaignId)) {
        throw new HttpError(409, `${STALE_CAMPAIGN_PROPOSAL_MESSAGE} The proposed Campaign no longer exists.`);
    }
    const campaign = proposedCampaignId ? campaignById.get(proposedCampaignId) ?? null : null;
    try {
        assertCampaignClassification({
            eventCode,
            campaignId: proposedCampaignId,
            campaign,
            transactionDate: input.transactionDate,
            requiresClassification: input.requiresClassification,
            requireComplete: true,
            historicalCampaignId: item.bankTransaction?.eventCampaignId ?? null
        });
    }
    catch (error) {
        if (error instanceof HttpError) {
            throw new HttpError(409, `${STALE_CAMPAIGN_PROPOSAL_MESSAGE} ${error.message}`);
        }
        throw error;
    }
}
/**
 * Revalidates every classification a correction approval is about to apply.
 * Call this BEFORE any BankTransaction mutation so that a stale proposal aborts
 * the whole approval transaction without partial side effects.
 */
export async function assertCorrectionApprovalCampaignValid(tx, items) {
    const relevant = items.filter((item) => item.action === "MODIFIED" || item.action === "ADDED");
    if (relevant.length === 0)
        return;
    const { eventCodeById, campaignById, childById, childrenByParentId } = await loadPersistedCorrectionClassification(tx, relevant);
    for (const item of relevant) {
        if (correctionItemIsExpense(item)) {
            const eventId = item.proposedEventCodeId;
            const event = eventId ? eventCodeById.get(eventId) : null;
            if (eventId && (!event || (!event.activeFlag && item.beforeEventCodeId !== eventId))) {
                throw new HttpError(409, "Expense Final Event is inactive or no longer available.");
            }
            if (item.proposedEventCampaignId || item.proposedItemSaleQuantity != null) {
                throw new HttpError(409, "Expense classification accepts a Final Event and an optional Child.");
            }
            if (item.proposedEventCodeChildId)
                assertCorrectionChildStillValid({
                    item, eventCodeById, childById, childrenByParentId, requiresClassification: true
                });
            continue;
        }
        const requiresClassification = correctionItemRequiresClassification(item);
        const transactionDate = item.action === "ADDED" ? item.manualTransactionDate : item.bankTransaction?.transactionDate ?? null;
        assertCorrectionCampaignStillValid({ item, eventCodeById, campaignById, transactionDate, requiresClassification });
        assertCorrectionChildStillValid({ item, eventCodeById, childById, childrenByParentId, requiresClassification });
    }
}
/**
 * Approval-time slot capacity revalidation for corrections that move a payment
 * to a TIME_BASED child. The destination program must be configured, and if
 * the resolved member has no subscription already occupying a slot for that
 * child, a slot must actually be available. Runs BEFORE any BankTransaction
 * mutation so a full child aborts the decision with no partial writes.
 */
export async function assertCorrectionChildCapacityValid(tx, items) {
    const relevant = items.filter((item) => (item.action === "MODIFIED" || item.action === "ADDED")
        && correctionItemRequiresClassification(item)
        && Boolean(item.proposedEventCodeChildId)
        && item.proposedEventCodeChildId !== item.beforeEventCodeChildId);
    if (relevant.length === 0)
        return;
    const { eventCodeById } = await loadPersistedCorrectionClassification(tx, relevant);
    for (const item of relevant) {
        const parent = item.proposedEventCodeId ? eventCodeById.get(item.proposedEventCodeId) ?? null : null;
        if (!parent || parent.eventType !== "TIME_BASED")
            continue;
        const child = await tx.eventCodeChild.findUnique({
            where: { id: item.proposedEventCodeChildId },
            select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true, capacity: true, unitAmount: true, durationMonths: true }
        });
        if (!child || !childConfigurationComplete(child)) {
            throw new HttpError(409, `${STALE_CHILD_PROPOSAL_MESSAGE} Child ${child?.childCode ?? "target"} belum memiliki konfigurasi lengkap (capacity, unit amount, duration).`);
        }
        const memberId = item.bankTransaction?.memberIdentity?.memberId ?? null;
        if (!memberId || item.bankTransaction?.memberIdentity?.verificationStatus !== "VERIFIED")
            continue;
        const existing = await tx.memberEventSubscription.findFirst({
            where: { memberId, eventCodeChildId: child.id },
            select: { id: true, activeFlag: true, validUntil: true }
        });
        if (existing?.activeFlag && subscriptionOccupiesSlot(existing, businessDayUtcStart()))
            continue;
        const slot = await tryResolveChildSlot(tx, { childId: child.id, memberId, excludeSubscriptionId: existing?.id });
        if (slot.state !== "AVAILABLE") {
            throw new HttpError(409, `${STALE_CHILD_PROPOSAL_MESSAGE} Child ${child.childCode} tidak memiliki slot tersedia (${slot.state === "CAPACITY_FULL" ? `penuh ${slot.occupied}/${child.capacity}` : "tidak tersedia untuk enrollment"}).`);
        }
    }
}
/**
 * Revalidates the Child portion of a proposal item against the CURRENTLY
 * persisted Child configuration. Reuses the canonical Child rules; a stale,
 * cross-parent, or newly-inactive proposed child aborts the approval with no
 * partial writes. The stored official child keeps its historical exemption.
 */
export function assertCorrectionChildStillValid(input) {
    const { item, eventCodeById, childById, childrenByParentId } = input;
    const proposedEventCodeId = item.proposedEventCodeId ?? null;
    const proposedChildId = item.proposedEventCodeChildId ?? null;
    const eventCode = proposedEventCodeId ? eventCodeById.get(proposedEventCodeId) ?? null : null;
    const child = proposedChildId ? childById.get(proposedChildId) ?? null : null;
    const children = proposedEventCodeId ? childrenByParentId.get(proposedEventCodeId) ?? [] : [];
    try {
        assertChildClassification({
            eventCode,
            childId: proposedChildId,
            child,
            children,
            requiresClassification: input.requiresClassification,
            requireComplete: true,
            historicalChildId: item.bankTransaction?.eventCodeChildId ?? null
        });
    }
    catch (error) {
        if (error instanceof HttpError) {
            throw new HttpError(409, `${STALE_CHILD_PROPOSAL_MESSAGE} ${error.message}`);
        }
        throw error;
    }
}
