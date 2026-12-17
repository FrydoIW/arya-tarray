function moneyToCents(value) {
    const normalized = value?.toString() ?? "0";
    const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
    if (!match)
        throw new Error(`Invalid database monetary value: ${normalized}`);
    const cents = BigInt(match[2]) * 100n + BigInt((match[3] ?? "").padEnd(2, "0"));
    return match[1] === "-" ? -cents : cents;
}
function centsToMoney(cents) {
    const sign = cents < 0n ? "-" : "";
    const absolute = cents < 0n ? -cents : cents;
    return `${sign}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, "0")}`;
}
export function calculateBankBalance(input) {
    if (input.openingBalance == null || input.openingBalanceDate == null) {
        return {
            configured: false,
            finalizedIncoming: null,
            finalizedOutgoing: null,
            reconciledBalance: null,
            pendingMovement: null,
            observedMovement: null,
            excludedMovement: null,
            manualMovement: null
        };
    }
    const openingCents = moneyToCents(input.openingBalance);
    const incomingCents = moneyToCents(input.finalizedIncoming);
    const outgoingCents = moneyToCents(input.finalizedOutgoing);
    const pendingCents = moneyToCents(input.pendingMovement);
    return {
        configured: true,
        finalizedIncoming: centsToMoney(incomingCents),
        finalizedOutgoing: centsToMoney(outgoingCents),
        reconciledBalance: centsToMoney(openingCents + incomingCents - outgoingCents),
        pendingMovement: centsToMoney(pendingCents),
        observedMovement: centsToMoney(moneyToCents(input.observedMovement)),
        excludedMovement: centsToMoney(moneyToCents(input.excludedMovement)),
        manualMovement: centsToMoney(moneyToCents(input.manualMovement))
    };
}
export function openingBalanceCanBeChanged(input) {
    return input.openingBalanceLockedAt == null && input.statementCount === 0;
}
