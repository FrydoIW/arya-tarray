import { openingWalletEvidence } from "./opening-wallet-evidence.js";
import { SIGN_APPROVAL_MENU_CODE } from "../../../constants/approval.js";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../../../lib/prisma.js";
import { HttpError } from "../../../lib/http.js";
import { memberTransaction } from "../../member/member-identity/member-transaction.js";
import { lockEventCodeRows } from "../event-code/event-opening-balance.js";
import { loadActiveStatementApprovalConfigWithEligibleApprovers } from "../../reconciliation/reconciliation-approval.js";
import { baselineCreateSchema, baselineDecisionSchema } from "./financial-baseline.schema.js";
const zero = new Prisma.Decimal(0);
const day = (value) => value?.toISOString().slice(0, 10) ?? null;
async function requirePermission(tx, userId, menuCode) {
    const allowed = await tx.user.count({ where: { id: userId, status: "ACTIVE", userRoles: { some: {
                    role: { is: { activeFlag: true, roleMenus: { some: { menu: { is: { menuCode, activeFlag: true, menuType: "PAGE" } } } } } }
                } } } });
    if (!allowed)
        throw new HttpError(403, "Financial baseline permission is required.");
}
/** All IDR accounts and all master events form one global composition. */
async function captureSources(tx, effectiveDate) {
    const accounts = await tx.bankAccount.findMany({ where: { currencyCode: "IDR" },
        select: { id: true, openingBalance: true, openingBalanceDate: true }, orderBy: { id: "asc" } });
    const events = await tx.eventCode.findMany({ select: { id: true, eventType: true,
            openingBalance: true, openingBalanceDate: true }, orderBy: { id: "asc" } });
    const priorDay = new Date(effectiveDate.getTime() - 86400000);
    const aligned = accounts.length > 0 && accounts.every(row => row.openingBalance != null && day(row.openingBalanceDate) === day(priorDay))
        && events.length > 0 && events.every(row => row.openingBalance != null && day(row.openingBalanceDate) === day(effectiveDate));
    const postingStart = new Date(effectiveDate.getTime() - 7 * 3600000);
    // A complete new configuration has no prior wallet source or posting history.
    // Nonzero opening claims are evidence only and never mint money.
    const [timeEntries, campaignEntries, itemEntries, priorReceipts] = await Promise.all([
        tx.memberEventBalanceLedger.count({ where: { effectiveDate: { lt: effectiveDate } } }),
        tx.memberEventCampaignWalletLedger.count({ where: { effectiveDate: { lt: effectiveDate } } }),
        tx.itemSaleFundLedger.count({ where: { createdAt: { lt: postingStart } } }),
        tx.bankTransaction.count({ where: { transactionDate: { lt: effectiveDate }, originalAmount: { gt: 0 },
                status: "FINALIZED", reconciliationExcludedAt: null, statementUpload: { status: { not: "WITHDRAWN" } },
                eventCode: { is: { eventType: { in: ["TIME_BASED", "CAMPAIGN", "ITEM_SALE"] } } } } })
    ]);
    return { aligned, banks: accounts.map(row => ({ id: row.id, amount: row.openingBalance?.toFixed(2) ?? null, date: day(row.openingBalanceDate) })),
        events: events.map(row => ({ id: row.id, eventType: row.eventType, amount: row.openingBalance?.toFixed(2) ?? null, date: day(row.openingBalanceDate) })),
        walletEvidence: await openingWalletEvidence(tx, effectiveDate),
        walletHistory: { timeEntries, campaignEntries, itemEntries, priorReceipts } };
}
const include = { lines: { orderBy: { id: "asc" } },
    audit: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } };
async function lockSources(tx, sources) {
    const bankIds = sources.banks.map(row => row.id).sort();
    if (bankIds.length)
        await tx.$queryRaw `SELECT bank_account_id FROM arya_bank_account
    WHERE bank_account_id IN (${Prisma.join(bankIds)}) ORDER BY bank_account_id FOR UPDATE`;
    await lockEventCodeRows(tx, sources.events.map(row => row.id));
}
function amounts(input) {
    return [{ kind: "TIME_BASED_WALLET", amount: input.timeBasedWallet },
        { kind: "CAMPAIGN_WALLET", amount: input.campaignWallet },
        { kind: "ITEM_SALE_WALLET", amount: input.itemSaleWallet },
        { kind: "UNALLOCATED", amount: input.unallocated }, { kind: "UNRESOLVED", amount: input.unresolved }]
        .map(row => ({ ...row, amount: new Prisma.Decimal(row.amount).toFixed(2) }));
}
export async function createFinancialBaseline(raw, userId) {
    const input = baselineCreateSchema.parse(raw);
    const normalized = { ...input, ...Object.fromEntries(amounts(input).map((row, index) => [["timeBasedWallet", "campaignWallet", "itemSaleWallet", "unallocated", "unresolved"][index], row.amount])) };
    const requestHash = createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
    const { unassignedExpensePolicy: _policy, ...legacyNormalized } = normalized;
    const legacyHash = input.unassignedExpensePolicy === "UNRESOLVED"
        ? createHash("sha256").update(JSON.stringify(legacyNormalized)).digest("hex") : null;
    try {
        return await memberTransaction(async (tx) => {
            await requirePermission(tx, userId, "CONFIG_EVENT_CODE");
            const existing = await tx.financialBaseline.findUnique({ where: { idempotencyKey: input.idempotencyKey }, include });
            if (existing) {
                if ((existing.requestHash !== requestHash && existing.requestHash !== legacyHash) || existing.createdById !== userId)
                    throw new HttpError(409, "Baseline idempotency key belongs to a different request.");
                return existing;
            }
            const sources = await captureSources(tx, new Date(input.effectiveDate));
            if (!sources.aligned)
                throw new HttpError(409, "Every IDR bank opening must be the preceding day and every master event opening must match the baseline date.");
            const config = await loadActiveStatementApprovalConfigWithEligibleApprovers(tx);
            const configuredIds = config?.approvers.map(row => row.approverUserId).filter(id => id !== userId) ?? [];
            const eligible = await tx.user.findMany({ where: { id: { in: configuredIds }, status: "ACTIVE",
                    userRoles: { some: { role: { is: { activeFlag: true, roleMenus: { some: {
                                            menu: { is: { menuCode: "CONFIG_EVENT_CODE", activeFlag: true, menuType: "PAGE" } }
                                        } } } } } } }, select: { id: true }, orderBy: { id: "asc" } });
            const approvers = eligible.map(row => row.id);
            if (!approvers.length)
                throw new HttpError(409, "Configure an independent Statement Upload checker before submitting this baseline.");
            const lines = [
                ...sources.banks.map(row => ({ kind: "BANK", amount: row.amount, bankAccountId: row.id })),
                ...sources.events.map(row => ({ kind: "EVENT", amount: row.amount, eventCodeId: row.id })),
                ...amounts(input)
            ];
            const cash = sources.banks.reduce((sum, row) => sum.plus(row.amount), zero);
            const composition = sources.events.reduce((sum, row) => sum.plus(row.amount), zero)
                .plus(amounts(input).reduce((sum, row) => sum.plus(row.amount), zero));
            if (!cash.equals(composition))
                throw new HttpError(400, "Opening cash must equal event fund, wallet claims, unallocated and explicitly unresolved funds.");
            return tx.financialBaseline.create({ data: {
                    unassignedExpensePolicy: input.unassignedExpensePolicy, supersedesId: input.supersedesId, effectiveDate: new Date(input.effectiveDate), currencyCode: input.currencyCode, idempotencyKey: input.idempotencyKey, requestHash,
                    evidenceReference: input.evidenceReference, remark: input.remark, sourceSnapshot: sources,
                    approverSnapshot: approvers, createdById: userId,
                    lines: { create: lines },
                    audit: { create: { action: "SUBMITTED", actorId: userId, reason: input.remark, afterStatus: "PENDING" } }
                }, include });
        });
    }
    catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
            throw new HttpError(409, "A competing baseline request exists. Retry with the same idempotency key.");
        throw error;
    }
}
export async function decideFinancialBaseline(id, raw, userId) {
    const input = baselineDecisionSchema.parse(raw);
    return memberTransaction(async (tx) => {
        await requirePermission(tx, userId, "CONFIG_EVENT_CODE");
        await requirePermission(tx, userId, SIGN_APPROVAL_MENU_CODE);
        await tx.$queryRaw `SELECT financial_baseline_id FROM arya_financial_baseline
      WHERE financial_baseline_id = ${id} FOR UPDATE`;
        const current = await tx.financialBaseline.findUnique({ where: { id }, include });
        if (!current)
            throw new HttpError(404, "Financial baseline not found.");
        if (current.createdById === userId)
            throw new HttpError(403, "The maker cannot decide their financial baseline.");
        if (!Array.isArray(current.approverSnapshot) || !current.approverSnapshot.includes(userId))
            throw new HttpError(403, "You are outside the baseline approver snapshot.");
        if (current.status !== "PENDING")
            throw new HttpError(409, "Financial baseline has already been decided.");
        if (input.decision === "APPROVED") {
            let sources = await captureSources(tx, current.effectiveDate);
            await lockSources(tx, sources);
            sources = await captureSources(tx, current.effectiveDate);
            if (!sameSourceSnapshot(sources, current.sourceSnapshot))
                throw new HttpError(409, "Opening sources changed after submission. Reject and resubmit with current evidence.");
            const scope = current.currencyCode + ":" + day(current.effectiveDate);
            const prior = await tx.financialBaseline.findUnique({ where: { approvedScope: scope }, include });
            if (prior && current.supersedesId !== prior.id)
                throw new HttpError(409, "This currency/date already has an approved opening composition. Explicit superseding reference is required.");
            if (!prior && current.supersedesId)
                throw new HttpError(409, "The referenced baseline is no longer the current approved version.");
            if (prior) {
                const originalSources = prior.lines.filter(row => row.kind === "BANK" || row.kind === "EVENT")
                    .map(row => [row.kind, row.bankAccountId, row.eventCodeId, row.amount.toFixed(2)].join("|")).sort();
                const newSources = current.lines.filter(row => row.kind === "BANK" || row.kind === "EVENT")
                    .map(row => [row.kind, row.bankAccountId, row.eventCodeId, row.amount.toFixed(2)].join("|")).sort();
                if (!isDeepStrictEqual(originalSources, newSources))
                    throw new HttpError(409, "Used opening bank and event amounts cannot be changed by composition versioning.");
                await tx.financialBaseline.update({ where: { id: prior.id }, data: { approvedScope: null,
                        audit: { create: { action: "SUPERSEDED", actorId: userId, reason: input.reason, beforeStatus: "APPROVED", afterStatus: "APPROVED" } } } });
            }
            await tx.bankAccount.updateMany({ where: { id: { in: sources.banks.map(row => row.id) }, openingBalanceLockedAt: null },
                data: { openingBalanceLockedAt: new Date() } });
            await tx.eventCode.updateMany({ where: { id: { in: sources.events.map(row => row.id) }, openingBalanceLockedAt: null },
                data: { openingBalanceLockedAt: new Date() } });
        }
        return tx.financialBaseline.update({ where: { id }, data: {
                status: input.decision, approvedScope: input.decision === "APPROVED" ? current.currencyCode + ":" + day(current.effectiveDate) : null,
                decidedById: userId, decidedAt: new Date(),
                audit: { create: { action: input.decision, actorId: userId, reason: input.reason, beforeStatus: current.status, afterStatus: input.decision } }
            }, include });
    });
}
export async function listFinancialBaselines(userId) {
    return prisma.$transaction(async (tx) => {
        await requirePermission(tx, userId, "CONFIG_EVENT_CODE");
        const [baselines, banks, events] = await Promise.all([
            tx.financialBaseline.findMany({ include, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100 }),
            tx.bankAccount.findMany({ where: { currencyCode: "IDR" }, select: { id: true, bankCode: true, accountNo: true, openingBalance: true, openingBalanceDate: true } }),
            tx.eventCode.findMany({ select: { id: true, code: true, eventName: true, openingBalance: true, openingBalanceDate: true } })
        ]);
        return { baselines, banks, events, policy: "Statement Upload checker snapshot; CONFIG_EVENT_CODE and APPROVAL_SIGN required to decide. Latest 100 requests." };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
/** Runs inside the report's existing snapshot. No mutation or wallet synchronization. */
export async function openingFinancialBaselineEvidence(tx, date) {
    const baseline = await tx.financialBaseline.findFirst({ where: { status: "APPROVED", approvedScope: { not: null }, currencyCode: "IDR", effectiveDate: { lte: date } },
        orderBy: { effectiveDate: "desc" }, include });
    if (!baseline)
        return { status: "UNVERIFIED", reasonCode: "BASELINE_MISSING", baseline: null };
    const sources = await captureSources(tx, baseline.effectiveDate);
    const unchanged = sameSourceSnapshot(sources, baseline.sourceSnapshot);
    const wallets = baseline.lines.filter(row => row.kind.endsWith("_WALLET"));
    const proof = sources.walletEvidence;
    const expected = new Map([["TIME_BASED_WALLET", proof.timeAmount], ["CAMPAIGN_WALLET", proof.campaignAmount], ["ITEM_SALE_WALLET", proof.itemAmount]]);
    const validWalletEvidence = proof.timeValid && proof.campaignValid && proof.itemValid
        && wallets.every(row => row.amount.equals(expected.get(row.kind) ?? "-1"));
    const unresolved = baseline.lines.find(row => row.kind === "UNRESOLVED");
    const reasonCode = !unchanged ? "BASELINE_SOURCES_CHANGED"
        : !unresolved.amount.equals(zero) ? "UNRESOLVED_OPENING_DISCREPANCY"
            : !validWalletEvidence ? "WALLET_SOURCE_IMPORT_REQUIRED"
                : "COMPLETE_OPENING_COMPOSITION";
    return { status: reasonCode === "COMPLETE_OPENING_COMPOSITION" ? "VERIFIED" : "UNVERIFIED",
        reasonCode, baseline };
}
function sameSourceSnapshot(sources, snapshot) {
    if (snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) && !("walletEvidence" in snapshot)) {
        const { walletEvidence: _evidence, ...legacy } = sources;
        return isDeepStrictEqual(legacy, snapshot);
    }
    return isDeepStrictEqual(sources, snapshot);
}
