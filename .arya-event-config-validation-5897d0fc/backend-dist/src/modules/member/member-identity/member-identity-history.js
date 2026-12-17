export function recordMemberIdentityHistory(tx, input) {
    return tx.memberIdentityHistory.create({
        data: {
            memberIdentityId: input.memberIdentityId,
            action: input.action,
            fromMemberId: input.before.memberId,
            toMemberId: input.after.memberId,
            statusBefore: input.before.verificationStatus,
            statusAfter: input.after.verificationStatus,
            reason: input.reason?.trim() || null,
            actionById: input.actionById,
            actionAt: input.actionAt ?? new Date()
        },
        select: { id: true }
    });
}
