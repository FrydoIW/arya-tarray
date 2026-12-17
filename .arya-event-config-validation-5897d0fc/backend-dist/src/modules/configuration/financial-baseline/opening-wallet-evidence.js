import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
const zero = new Prisma.Decimal(0);
export async function openingWalletEvidence(tx, date) {
    const [time, campaign, allocations, receipts, item] = await Promise.all([
        tx.memberEventBalanceLedger.findMany({ where: { effectiveDate: { lt: date }, entryStatus: "ACTIVE" }, take: 20001,
            include: { subscription: { select: { memberId: true } }, coverage: { select: { amountApplied: true, coverageStatus: true } },
                carryTransfer: true } }),
        tx.memberEventCampaignWalletLedger.findMany({ where: { effectiveDate: { lt: date }, entryStatus: "ACTIVE" }, take: 20001,
            include: { carryTransfer: true } }),
        tx.memberEventCampaignAllocation.findMany({ where: { effectiveDate: { lt: date }, allocationStatus: "ACTIVE", allocationType: "DIRECT_CONTRIBUTION" }, take: 20001 }),
        tx.bankTransaction.findMany({ where: { transactionDate: { lt: date }, originalAmount: { gt: 0 }, status: "FINALIZED",
                reconciliationExcludedAt: null, eventCode: { is: { eventType: { in: ["TIME_BASED", "CAMPAIGN", "ITEM_SALE"] } } },
                statementUpload: { status: { not: "WITHDRAWN" } } }, take: 20001,
            include: {
                eventCode: { select: { eventType: true } },
                memberIdentity: { include: { ownershipHistory: { where: { actionAt: { gte: new Date(date.getTime() - 7 * 3600000) } } } } }
            } }),
        tx.itemSaleFundLedger.findMany({ where: { createdAt: { lt: new Date(date.getTime() - 7 * 3600000) } }, take: 20001,
            include: { fund: { select: { bankTransactionId: true, originalAmount: true } }, purchase: { select: { status: true, confirmedAt: true, updatedAt: true } } } })
    ]);
    const limited = [time, campaign, allocations, receipts, item].some(rows => rows.length > 20000);
    const receiptById = new Map(receipts.map(row => [row.id, row]));
    const timePayments = new Map(), campaignPayments = new Map();
    let timeValid = !limited, campaignValid = !limited;
    const timeBalances = new Map(), campaignBalances = new Map();
    for (const row of time) {
        timeBalances.set(row.subscriptionId, (timeBalances.get(row.subscriptionId) ?? zero).plus(row.amountDelta));
        if (row.entryType === "PAYMENT") {
            const source = row.bankTransactionId ? receiptById.get(row.bankTransactionId) : null;
            if (!source || source.eventCode?.eventType !== "TIME_BASED" || !source.originalAmount.equals(row.amountDelta)
                || source.memberIdentity?.verificationStatus !== "VERIFIED" || source.memberIdentity.memberId !== row.subscription.memberId
                || source.memberIdentity.ownershipHistory.length > 0 || timePayments.has(source.id))
                timeValid = false;
            if (source)
                timePayments.set(source.id, row.amountDelta);
        }
        else if (row.entryType === "COVERAGE_USE") {
            if (row.coverage?.coverageStatus !== "ACTIVE" || !row.coverage.amountApplied?.equals(row.amountDelta.negated()))
                timeValid = false;
        }
        else if (row.entryType === "TRANSFER_IN" || row.entryType === "TRANSFER_OUT") {
            const expectedId = row.entryType === "TRANSFER_IN" ? row.carryTransfer?.destinationSubscriptionId : row.carryTransfer?.sourceSubscriptionId;
            const delta = row.entryType === "TRANSFER_IN" ? row.carryTransfer?.amount : row.carryTransfer?.amount.negated();
            if (expectedId !== row.subscriptionId || !delta?.equals(row.amountDelta))
                timeValid = false;
        }
        else
            timeValid = false;
    }
    for (const row of allocations) {
        if (!row.bankTransactionId || campaignPayments.has(row.bankTransactionId))
            campaignValid = false;
        else
            campaignPayments.set(row.bankTransactionId, row.amountDelta);
    }
    for (const row of campaign) {
        const key = row.memberId + ":" + row.eventCampaignId;
        campaignBalances.set(key, (campaignBalances.get(key) ?? zero).plus(row.amountDelta));
        if (row.entryType === "CAMPAIGN_OVERFLOW" && row.bankTransactionId) {
            const source = receiptById.get(row.bankTransactionId);
            if (source?.memberIdentity?.memberId !== row.memberId || source.memberIdentity.verificationStatus !== "VERIFIED" || source.memberIdentity.ownershipHistory.length)
                campaignValid = false;
            campaignPayments.set(row.bankTransactionId, (campaignPayments.get(row.bankTransactionId) ?? zero).plus(row.amountDelta));
        }
        else if (row.entryType === "TRANSFER_IN" || row.entryType === "TRANSFER_OUT") {
            const target = row.entryType === "TRANSFER_IN" ? row.carryTransfer?.destinationCampaignId : row.carryTransfer?.sourceCampaignId;
            const delta = row.entryType === "TRANSFER_IN" ? row.carryTransfer?.amount : row.carryTransfer?.amount.negated();
            if (target !== row.eventCampaignId || !delta?.equals(row.amountDelta))
                campaignValid = false;
        }
        else
            campaignValid = false;
    }
    for (const source of receipts) {
        if (source.eventCode?.eventType === "TIME_BASED" && !timePayments.get(source.id)?.equals(source.originalAmount))
            timeValid = false;
        if (source.eventCode?.eventType === "CAMPAIGN" && !campaignPayments.get(source.id)?.equals(source.originalAmount))
            campaignValid = false;
    }
    if ([...timeBalances.values()].some(amount => amount.lt(0)))
        timeValid = false;
    if ([...campaignBalances.values()].some(amount => amount.lt(0)))
        campaignValid = false;
    const timeAmount = [...timeBalances.values()].reduce((sum, amount) => sum.plus(amount), zero);
    const campaignAmount = [...campaignBalances.values()].reduce((sum, amount) => sum.plus(amount), zero);
    const itemByFund = new Map();
    for (const row of item) {
        const rows = itemByFund.get(row.fundId) ?? [];
        rows.push(row);
        itemByFund.set(row.fundId, rows);
    }
    let itemValid = !limited, itemAmount = zero;
    const seenReceipts = new Set();
    for (const rows of itemByFund.values()) {
        const first = rows[0];
        const receipt = receiptById.get(first.fund.bankTransactionId);
        const sources = rows.filter(row => row.entryType === "SOURCE_RECEIPT");
        if (!receipt || receipt.eventCode?.eventType !== "ITEM_SALE" || sources.length !== 1
            || !sources[0].amountDelta.equals(receipt.originalAmount))
            itemValid = false;
        if (receipt)
            seenReceipts.add(receipt.id);
        let balance = zero;
        const byTime = new Map();
        for (const row of rows) {
            if (row.postingOwnershipStatus !== "ATTRIBUTED" || !row.postingOwnerMemberId)
                itemValid = false;
            if (!["SOURCE_RECEIPT", "SALE_ALLOCATION", "SALE_RELEASE", "WALLET_ALLOCATION", "WALLET_RELEASE", "OWNERSHIP_UPDATE", "SOURCE_REVERSAL", "SOURCE_REINSTATEMENT"].includes(row.entryType))
                itemValid = false;
            if (row.entryType.startsWith("WALLET_") && (!row.purchase || row.purchase.updatedAt >= new Date(date.getTime() - 7 * 3600000)))
                itemValid = false;
            const group = byTime.get(row.createdAt.getTime()) ?? [];
            group.push(row);
            byTime.set(row.createdAt.getTime(), group);
        }
        for (const time of [...byTime.keys()].sort((a, b) => a - b)) {
            const group = byTime.get(time);
            balance = group.reduce((sum, row) => sum.plus(row.amountDelta), balance);
            if (balance.lt(0) || !group.some(row => row.balanceAfter.equals(balance)))
                itemValid = false;
        }
        itemAmount = itemAmount.plus(balance);
    }
    if (receipts.some(row => row.eventCode?.eventType === "ITEM_SALE" && !seenReceipts.has(row.id)))
        itemValid = false;
    const anchors = [...time.map(row => [row.id, row.subscriptionId, row.amountDelta.toFixed(2)]),
        ...campaign.map(row => [row.id, row.memberId, row.amountDelta.toFixed(2)]),
        ...allocations.map(row => [row.id, row.amountDelta.toFixed(2)]),
        ...receipts.map(row => [row.id, row.originalAmount.toFixed(2), row.memberIdentity?.memberId ?? "", String(row.memberIdentity?.ownershipHistory.length ?? 0)]),
        ...item.map(row => [row.id, row.fundId, row.amountDelta.toFixed(2), row.postingOwnerMemberId ?? "", row.postingOwnershipStatus ?? ""])].sort((a, b) => a[0].localeCompare(b[0]));
    return { timeAmount: timeAmount.toFixed(2), campaignAmount: campaignAmount.toFixed(2), itemAmount: itemAmount.toFixed(2),
        timeValid, campaignValid, itemValid, limited,
        sourceDigest: createHash("sha256").update(JSON.stringify(anchors)).digest("hex") };
}
