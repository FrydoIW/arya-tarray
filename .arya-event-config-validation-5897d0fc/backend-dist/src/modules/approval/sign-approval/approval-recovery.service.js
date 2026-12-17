import { createHash } from "node:crypto";
import { z } from "zod";
import { HttpError } from "../../../lib/http.js";
import { memberTransaction } from "../../member/member-identity/member-transaction.js";
import { loadActiveStatementApprovalConfigWithEligibleApprovers } from "../../reconciliation/reconciliation-approval.js";
export const approvalRecoverySchema = z.object({ approvalId: z.string().uuid(), newCheckerId: z.string().uuid(),
    reason: z.string().trim().min(3).max(1000), idempotencyKey: z.string().uuid() }).strict();
export async function recoverPendingApproval(raw, actorId) {
    const input = approvalRecoverySchema.parse(raw);
    const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    return memberTransaction(async (tx) => {
        for (const menuCode of ["CONFIG_APPROVAL", "APPROVAL_SIGN"]) {
            const access = await tx.user.count({ where: { id: actorId, status: "ACTIVE", userRoles: { some: {
                            role: { is: { activeFlag: true, roleMenus: { some: { menu: { is: { menuCode, activeFlag: true, menuType: "PAGE" } } } } } }
                        } } } });
            if (!access)
                throw new HttpError(403, "Approval configuration and Sign Approval permissions are required for recovery.");
        }
        const existing = await tx.approvalRecovery.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
        if (existing) {
            if (existing.requestHash !== hash || existing.actorId !== actorId)
                throw new HttpError(409, "Recovery key belongs to a different command.");
            return existing;
        }
        const request = await tx.reconciliationApproval.findUnique({ where: { id: input.approvalId }, include: {
                approvers: true, statementUpload: { select: { status: true } },
                correctionProposals: { where: { status: "PENDING" }, include: { approvers: true } }
            } });
        if (!request || request.status !== "PENDING" || request.statementUpload.status !== "CHECK")
            throw new HttpError(409, "Only a pending CHECK approval can be recovered.");
        if (request.correctionProposals.length > 1)
            throw new HttpError(409, "Ambiguous pending correction requests require investigation.");
        const correction = request.correctionProposals[0];
        const makerId = correction?.proposedById ?? request.submittedById;
        if (actorId === makerId || input.newCheckerId === makerId)
            throw new HttpError(403, "Recovery must preserve maker-checker separation.");
        const snapshot = correction?.approvers ?? request.approvers;
        const eligible = await tx.user.count({ where: { id: { in: snapshot.map(row => row.userId).filter(id => id !== makerId) },
                status: "ACTIVE", userRoles: { some: { role: { is: { activeFlag: true,
                                roleMenus: { some: { menu: { is: { menuCode: "APPROVAL_SIGN", activeFlag: true, menuType: "PAGE" } } } } } } } } } });
        if (eligible)
            throw new HttpError(409, "An eligible independent snapshotted checker already exists.");
        const config = await loadActiveStatementApprovalConfigWithEligibleApprovers(tx);
        if (!config?.approvers.some(row => row.approverUserId === input.newCheckerId))
            throw new HttpError(409, "Replacement checker must be currently configured and eligible.");
        const audit = await tx.approvalRecovery.create({ data: { approvalId: request.id, correctionProposalId: correction?.id ?? null,
                newCheckerId: input.newCheckerId, actorId, idempotencyKey: input.idempotencyKey, requestHash: hash,
                originalSnapshot: snapshot.map(row => row.userId).sort(), reason: input.reason } });
        if (correction)
            await tx.reconciliationCorrectionApprover.create({ data: { proposalId: correction.id, userId: input.newCheckerId } });
        else
            await tx.reconciliationApprovalApprover.create({ data: { approvalId: request.id, userId: input.newCheckerId } });
        await tx.reconciliationApprovalHistory.create({ data: { approvalId: request.id, action: "APPROVER_RECOVERED",
                actionById: actorId, remark: input.reason, actionAt: new Date() } });
        return audit;
    });
}
