import { centsToDecimal, decimalStringToCents } from "../../../lib/money.js";
import { isCanonicalMemberDonationCandidate } from "../member-donation.rules.js";
export { centsToDecimal };
export function isOfficialMemberDonation(row, memberId) {
    return isCanonicalMemberDonationCandidate(row, memberId);
}
export function summarizeDonationCandidates(rows, memberId, context) {
    const seen = new Set();
    let cents = 0n;
    for (const row of rows) {
        if (seen.has(row.transactionId) || !isOfficialMemberDonation(row, memberId))
            continue;
        if (context && (row.transactionDate < context.start || row.transactionDate >= context.end || (context.eventCodeId && row.eventCodeId !== context.eventCodeId)))
            continue;
        seen.add(row.transactionId);
        cents += decimalStringToCents(typeof row.originalAmount === "string" ? row.originalAmount : row.originalAmount.toString());
    }
    return { amount: centsToDecimal(cents), transactionCount: seen.size };
}
export function categoryLabel(value) {
    return value?.trim() || "Uncategorized";
}
export function aggregateCategories(rows) {
    const groups = new Map();
    for (const row of rows) {
        const category = categoryLabel(row.category);
        const current = groups.get(category) ?? { category, transactionCount: 0, eventCount: 0, cents: 0n };
        current.transactionCount += row.transactionCount;
        current.eventCount += 1;
        current.cents += decimalStringToCents(typeof row.amount === "string" ? row.amount : row.amount.toString());
        groups.set(category, current);
    }
    return [...groups.values()].sort((a, b) => a.cents === b.cents ? a.category.localeCompare(b.category) : a.cents > b.cents ? -1 : 1)
        .map(({ cents, ...row }) => ({ ...row, amount: centsToDecimal(cents) }));
}
