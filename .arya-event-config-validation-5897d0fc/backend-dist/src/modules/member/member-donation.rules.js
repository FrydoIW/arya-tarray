import { decimalStringToCents } from "../../lib/money.js";
/** Financial truth shared by Member Data and Monitoring Dashboard. */
export function officialDonationTransactionWhere() {
    return {
        status: "FINALIZED",
        originalAmount: { gt: 0 },
        eventCodeId: { not: null },
        eventCode: { is: { eventType: { not: "ITEM_SALE" } } },
        reconciliationExcludedAt: null
    };
}
/** Official donation scope plus the current canonical identity ownership. */
export function canonicalMemberDonationWhere(memberId) {
    return {
        AND: [
            officialDonationTransactionWhere(),
            { memberIdentity: { is: { memberId, verificationStatus: "VERIFIED" } } }
        ]
    };
}
export function isOfficialDonationCandidate(row) {
    const amount = typeof row.originalAmount === "string" ? row.originalAmount : row.originalAmount.toString();
    return row.status === "FINALIZED"
        && decimalStringToCents(amount) > 0n
        && Boolean(row.eventCodeId)
        && row.eventType !== "ITEM_SALE"
        && row.reconciliationExcludedAt == null;
}
export function isCanonicalMemberDonationCandidate(row, memberId) {
    return isOfficialDonationCandidate(row)
        && row.memberId === memberId
        && row.identityStatus === "VERIFIED";
}
