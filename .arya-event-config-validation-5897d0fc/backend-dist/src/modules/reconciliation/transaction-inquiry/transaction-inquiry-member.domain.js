export function resolveCanonicalTransactionMember(identity) {
    return identity?.member ?? null;
}
export function transactionHasCanonicalMember(identity) {
    return resolveCanonicalTransactionMember(identity) !== null;
}
