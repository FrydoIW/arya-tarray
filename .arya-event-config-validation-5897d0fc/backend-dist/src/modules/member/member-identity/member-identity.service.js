import { observedIdentity } from "./member-identity.utils.js";
import { persistIdentityObservations } from "./member-identity.repository.js";
export function collectIdentityObservations(rows) {
    const byKey = new Map();
    let eligible = 0;
    for (const row of rows) {
        if (row.memberIdentityId)
            continue;
        const identity = observedIdentity(row);
        if (!identity)
            continue;
        eligible++;
        const existing = byKey.get(identity.identityKey);
        if (existing) {
            existing.transactionIds.push(row.id);
            if (row.createdAt < existing.firstSeenAt) {
                existing.firstSeenAt = row.createdAt;
                existing.statementId = row.statementUploadId;
            }
            if (row.createdAt > existing.lastSeenAt)
                existing.lastSeenAt = row.createdAt;
        }
        else
            byKey.set(identity.identityKey, { ...identity, firstSeenAt: row.createdAt, lastSeenAt: row.createdAt,
                statementId: row.statementUploadId, transactionIds: [row.id] });
    }
    return { observations: [...byKey.values()], eligible, skipped: rows.length - eligible };
}
export async function discoverMemberIdentities(tx, rows, userId) {
    const { observations, eligible, skipped } = collectIdentityObservations(rows);
    const result = await persistIdentityObservations(tx, observations, userId);
    return { scanned: rows.length, eligible, skipped, ...result };
}
