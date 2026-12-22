import { Prisma } from "@prisma/client";
import type { openingFinancialBaselineEvidence } from "../../configuration/financial-baseline/financial-baseline.service.js";

type Baseline = Awaited<ReturnType<typeof openingFinancialBaselineEvidence>>;
const zero = new Prisma.Decimal(0);
const add = (map: Map<string, Prisma.Decimal>, key: string, amount: Prisma.Decimal) => map.set(key, (map.get(key) ?? zero).plus(amount));

/** Evidence reconciliation only. Caller supplies the report's repeatable-read transaction. */
export async function allocatedEventFunds(tx: Prisma.TransactionClient, input: {
  baseline: Baseline; start: Date; end: Date; postingCutoff: Date; currencySupported: boolean;
  movementFrom?: Date;
  bankFilter: boolean; allBanksMatched: boolean; matchedBankIds: Set<string>; itemEvidenceComplete: boolean;
}) {
  const opening = input.baseline.baseline;
  const from = input.movementFrom ?? opening?.effectiveDate ?? input.start;
  const [events, receipts, time, campaign, overflow, transfers, itemEntries, purchases, standardAllocations, flexibleEntries] = await Promise.all([
    tx.eventCode.findMany({ select: { id: true, eventType: true } }),
    tx.bankTransaction.findMany({ where: { status: "FINALIZED", OR: [{ reconciliationExcludedAt: null }, { exclusionCategory: "VALID_BANK_ALLOCATION_EXCLUDED" }],
      transactionDate: { gte: from, lt: input.end }, statementUpload: { status: { not: "WITHDRAWN" } } },
      select: { id: true, eventCodeId: true, eventCodeChildId: true, originalAmount: true, sourceType: true, transactionDate: true, reconciliationExcludedAt: true,
        memberIdentity: { select: { memberId: true, verificationStatus: true } },
        statementUpload: { select: { bankAccountId: true, bankAccount: { select: { currencyCode: true } } } } } }),
    tx.memberEventBalanceLedger.findMany({ where: { entryStatus: "ACTIVE", effectiveDate: { lt: input.end } },
      include: { subscription: { select: { eventCodeId: true, eventCodeChildId: true, memberId: true } },
        coverage: { select: { subscriptionId: true, coverageStatus: true, amountApplied: true } } } }),
    tx.memberEventCampaignAllocation.findMany({ where: { allocationStatus: "ACTIVE", effectiveDate: { gte: from, lt: input.end } },
      include: { eventCampaign: { select: { eventCodeId: true, eventCodeChildId: true } }, bankTransaction: { select: { eventCodeChildId: true } } } }),
    tx.memberEventCampaignWalletLedger.findMany({ where: { entryStatus: "ACTIVE", effectiveDate: { lt: input.end } },
      include: { eventCampaign: { select: { eventCodeId: true } } } }),
    tx.memberEventCarryTransfer.findMany({ where: { effectiveDate: { gte: from, lt: input.end } },
      include: { sourceSubscription: { select: { eventCodeId: true } }, sourceCampaign: { select: { eventCodeId: true } },
        sourceItemSaleFund: { select: { bankTransaction: { select: { eventCodeId: true } } } },
        sourceFlexibleWallet: { select: { eventCodeId: true } },
        destinationItemSaleFund: { select: { bankTransaction: { select: { eventCodeId: true } } } },
        destinationFlexibleWallet: { select: { eventCodeId: true } },
        destinationSubscription: { select: { eventCodeId: true } }, destinationCampaign: { select: { eventCodeId: true } } } }),
    tx.itemSaleFundLedger.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 20001,
      include: { fund: { select: { bankTransactionId: true, bankTransaction: { select: { eventCodeId: true } } } } } }),
    tx.itemSalePurchase.findMany({ include: { inventoryMovements: true } }),
    tx.standardFundAllocation.findMany({ where: { effectiveDate: { gte: from, lt: input.end } }, include: { carryTransfer: true } }),
    tx.memberFlexibleWalletEntry.findMany({ where: { createdAt: { lt: input.postingCutoff } },
      include: { wallet: { select: { eventCodeId: true } } } })
  ]);
  const income = new Map<string, Prisma.Decimal>(), periodIncome = new Map<string, Prisma.Decimal>();
  const wallet = new Map<string, Prisma.Decimal>(), expense = new Map<string, Prisma.Decimal>();
  const periodExpense = new Map<string, Prisma.Decimal>(), source = new Map<string, Prisma.Decimal>();
  const transferNet = new Map<string, Prisma.Decimal>(), issue = new Map<string, string>();
  const receiptsByEvent = new Map<string, typeof receipts>();
  const receiptsById = new Map(receipts.map(row => [row.id, row]));
  const sourceCount = new Map<string, number>();
  const sourceApplied = new Map<string, Prisma.Decimal>();
  const accountIds = new Map<string, Set<string>>();
  const childIncome = new Map<string, Prisma.Decimal>(), childPeriodIncome = new Map<string, Prisma.Decimal>();
  const childExpense = new Map<string, Prisma.Decimal>(), childPeriodExpense = new Map<string, Prisma.Decimal>();
  function addIncome(eventId: string, childId: string | null | undefined, amount: Prisma.Decimal, inPeriod: boolean) {
    add(income, eventId, amount);
    if (inPeriod) add(periodIncome, eventId, amount);
    if (childId) {
      add(childIncome, childId, amount);
      if (inPeriod) add(childPeriodIncome, childId, amount);
    }
  }
  let unassigned = zero, unresolvedExpense = zero;
  for (const row of receipts) {
    if (row.statementUpload.bankAccount.currencyCode !== "IDR") continue;
    if (row.reconciliationExcludedAt || !row.eventCodeId) { if (row.sourceType === "BANK") {
      if (row.originalAmount.gte(0) || opening?.unassignedExpensePolicy === "UNALLOCATED") unassigned = unassigned.plus(row.originalAmount);
      else unresolvedExpense = unresolvedExpense.minus(row.originalAmount);
    } continue; }
    const id = row.eventCodeId;
    const group = receiptsByEvent.get(id) ?? []; group.push(row); receiptsByEvent.set(id, group);
    const bankIds = accountIds.get(id) ?? new Set<string>(); bankIds.add(row.statementUpload.bankAccountId); accountIds.set(id, bankIds);
    if (row.sourceType !== "BANK") issue.set(id, "MANUAL_ADJUSTMENT_REQUIRES_EVIDENCE");
    if (row.originalAmount.gt(0)) add(source, id, row.originalAmount);
    else {
      add(expense, id, row.originalAmount.negated());
      if (row.transactionDate! >= input.start) add(periodExpense, id, row.originalAmount.negated());
      if (row.eventCodeChildId) {
        add(childExpense, row.eventCodeChildId, row.originalAmount.negated());
        if (row.transactionDate! >= input.start) add(childPeriodExpense, row.eventCodeChildId, row.originalAmount.negated());
      }
    }
  }
  for (const row of time) {
    const id = row.subscription.eventCodeId;
    add(wallet, id, row.amountDelta);
    if (row.effectiveDate < from) { add(source, id, row.amountDelta); continue; }
    if (row.entryType === "PAYMENT") {
      const receipt = row.bankTransactionId ? receiptsById.get(row.bankTransactionId) : null;
      if (!receipt || receipt.eventCodeId !== id || !receipt.originalAmount.equals(row.amountDelta)
        || receipt.memberIdentity?.verificationStatus !== "VERIFIED" || receipt.memberIdentity.memberId !== row.subscription.memberId)
        issue.set(id, "TIME_PAYMENT_SOURCE_MISMATCH");
      if (row.bankTransactionId) {
        sourceCount.set(row.bankTransactionId, (sourceCount.get(row.bankTransactionId) ?? 0) + 1);
        add(sourceApplied, row.bankTransactionId, row.amountDelta);
      }
    } else if (row.entryType === "COVERAGE_USE") {
      if (!row.coverage || row.coverage.coverageStatus !== "ACTIVE" || row.coverage.subscriptionId !== row.subscriptionId
        || !row.coverage.amountApplied?.equals(row.amountDelta.negated())) issue.set(id, "COVERAGE_ALLOCATION_MISMATCH");
      addIncome(id, row.subscription.eventCodeChildId, row.amountDelta.negated(), row.effectiveDate >= input.start);
    } else if (!["TRANSFER_IN", "TRANSFER_OUT"].includes(row.entryType)) issue.set(id, "UNKNOWN_TIME_LEDGER_TYPE");
  }
  for (const row of campaign) {
    const id = row.eventCampaign.eventCodeId;
    if (row.bankTransaction && row.bankTransaction.eventCodeChildId !== row.eventCampaign.eventCodeChildId)
      issue.set(id, "CAMPAIGN_CHILD_ATTRIBUTION_MISMATCH");
    addIncome(id, row.eventCampaign.eventCodeChildId, row.amountDelta, row.effectiveDate >= input.start);
    if (row.allocationType === "DIRECT_CONTRIBUTION") {
      if (!row.bankTransactionId || receiptsById.get(row.bankTransactionId)?.eventCodeId !== id) issue.set(id, "CAMPAIGN_ALLOCATION_SOURCE_MISSING");
      if (row.bankTransactionId) {
        sourceCount.set(row.bankTransactionId, (sourceCount.get(row.bankTransactionId) ?? 0) + 1);
        add(sourceApplied, row.bankTransactionId, row.amountDelta);
      }
    } else if (!row.carryTransferId) issue.set(id, "CAMPAIGN_TRANSFER_SOURCE_MISSING");
  }
  for (const row of overflow) {
    add(wallet, row.eventCampaign.eventCodeId, row.amountDelta);
    if (row.effectiveDate < from) { add(source, row.eventCampaign.eventCodeId, row.amountDelta); continue; }
    if (row.entryType === "CAMPAIGN_OVERFLOW" && row.bankTransactionId) add(sourceApplied, row.bankTransactionId, row.amountDelta);
  }
  for (const row of transfers) {
    const sourceId = row.sourceStandardEventId ?? row.sourceSubscription?.eventCodeId ?? row.sourceCampaign?.eventCodeId
      ?? row.sourceItemSaleFund?.bankTransaction.eventCodeId ?? row.sourceFlexibleWallet?.eventCodeId;
    const targetId = row.destinationStandardEventId ?? row.destinationSubscription?.eventCodeId ?? row.destinationCampaign?.eventCodeId
      ?? row.destinationItemSaleFund?.bankTransaction.eventCodeId ?? row.destinationFlexibleWallet?.eventCodeId;
    if (sourceId) add(transferNet, sourceId, row.amount.negated());
    if (targetId) add(transferNet, targetId, row.amount);
  }
  for (const row of standardAllocations) {
    const forward = row.carryTransfer.destinationStandardEventId === row.eventCodeId;
    const expected = forward ? row.carryTransfer.amount : row.carryTransfer.amount.negated();
    if (!row.amountDelta.equals(expected) || row.memberId !== row.carryTransfer.memberId)
      issue.set(row.eventCodeId, "STANDARD_TRANSFER_LEDGER_MISMATCH");
    add(income, row.eventCodeId, row.amountDelta);
    if (row.effectiveDate >= input.start) add(periodIncome, row.eventCodeId, row.amountDelta);
  }
  const itemTypes = new Set(["SOURCE_RECEIPT", "SOURCE_REVERSAL", "SOURCE_REINSTATEMENT", "OWNERSHIP_UPDATE",
    "SALE_ALLOCATION", "SALE_RELEASE", "WALLET_ALLOCATION", "WALLET_RELEASE", "CARRY_TRANSFER_OUT", "CARRY_TRANSFER_IN"]);
  const purchaseById = new Map(purchases.map(row => [row.id, row]));
  const purchaseApplied = new Map<string, Prisma.Decimal>();
  const itemReserved = new Map<string, Prisma.Decimal>();
  const purchaseSnapshots = new Map<string, Prisma.Decimal>();
  const purchaseBaselineApplied = new Map<string, Prisma.Decimal>();
  const baselinePostingStart = new Date(from.getTime() - 7 * 3600000);
  const purchasePriorApplied = new Map<string, Prisma.Decimal>();
  const postingStart = new Date(input.start.getTime() - 7 * 3600000);
  for (const row of itemEntries) {
    const receipt = receiptsById.get(row.fund.bankTransactionId);
    const id = receipt?.eventCodeId ?? row.fund.bankTransaction.eventCodeId;
    if (!id) continue;
    if (row.createdAt >= input.postingCutoff) continue;
    add(wallet, id, row.amountDelta);
    if (row.createdAt < baselinePostingStart) add(source, id, row.amountDelta);
    if (!itemTypes.has(row.entryType)) issue.set(id, "UNKNOWN_ITEM_LEDGER_TYPE");
    if (["SALE_ALLOCATION", "SALE_RELEASE", "WALLET_ALLOCATION", "WALLET_RELEASE"].includes(row.entryType)) {
      if (!row.purchaseId || !purchaseById.has(row.purchaseId)) issue.set(id, "ITEM_PURCHASE_REFERENCE_MISSING");
      else {
        add(purchaseApplied, row.purchaseId, row.amountDelta.negated());
        if (row.createdAt < baselinePostingStart) add(purchaseBaselineApplied, row.purchaseId, row.amountDelta.negated());
        if (row.createdAt < postingStart) add(purchasePriorApplied, row.purchaseId, row.amountDelta.negated());
        if (row.purchaseTotalSnapshot != null) purchaseSnapshots.set(row.purchaseId, row.purchaseTotalSnapshot);
        const purchase = purchaseById.get(row.purchaseId)!;
        if (row.createdAt >= baselinePostingStart && ["WALLET_ALLOCATION", "WALLET_RELEASE"].includes(row.entryType) && id !== purchase.eventCodeId) {
          add(transferNet, id, row.amountDelta); add(transferNet, purchase.eventCodeId, row.amountDelta.negated());
        }
      }
    }
  }
  for (const row of flexibleEntries) {
    const id = row.wallet.eventCodeId;
    add(wallet, id, row.amountDelta);
    if (row.createdAt < baselinePostingStart) add(source, id, row.amountDelta);
    if (["PURCHASE_USE", "PURCHASE_RELEASE"].includes(row.entryType)) {
      if (!row.purchaseId || !purchaseById.has(row.purchaseId)) issue.set(id, "ITEM_PURCHASE_REFERENCE_MISSING");
      else {
        add(purchaseApplied, row.purchaseId, row.amountDelta.negated());
        if (row.createdAt < baselinePostingStart) add(purchaseBaselineApplied, row.purchaseId, row.amountDelta.negated());
        if (row.createdAt < postingStart) add(purchasePriorApplied, row.purchaseId, row.amountDelta.negated());
      }
    } else if (!["TRANSFER_IN", "TRANSFER_OUT"].includes(row.entryType)) issue.set(id, "UNKNOWN_FLEXIBLE_WALLET_TYPE");
  }
  for (const row of purchases) {
    if (!receiptsById.has(row.bankTransactionId) && !purchaseApplied.has(row.id)) continue;
    const applied = purchaseApplied.get(row.id) ?? zero;
    const stock = row.inventoryMovements.filter(entry => entry.createdAt < input.postingCutoff).reduce((sum, entry) => sum + entry.quantityDelta, 0);
    const stockAtBaseline = row.inventoryMovements.filter(entry => entry.createdAt < baselinePostingStart).reduce((sum, entry) => sum + entry.quantityDelta, 0);
    const baselineApplied = stockAtBaseline < 0 ? purchaseBaselineApplied.get(row.id) ?? zero : zero;
    const stockBefore = row.inventoryMovements.filter(entry => entry.createdAt < postingStart).reduce((sum, entry) => sum + entry.quantityDelta, 0);
    if (stock === 0) {
      if (!applied.equals(zero)) add(itemReserved, row.eventCodeId, applied);
      addIncome(row.eventCodeId, row.eventCodeChildId, baselineApplied.negated(), false);
      if (stockBefore < 0) {
        const reversal = (purchasePriorApplied.get(row.id) ?? zero).negated();
        add(periodIncome, row.eventCodeId, reversal);
        add(childPeriodIncome, row.eventCodeChildId, reversal);
      }
      continue;
    }
    const snapshot = purchaseSnapshots.get(row.id)
      ?? (row.updatedAt < input.postingCutoff ? row.totalAmount : null);
    if (!snapshot || !applied.equals(snapshot) || stock >= 0)
      issue.set(row.eventCodeId, "PURCHASE_LEDGER_OR_INVENTORY_MISMATCH");
    addIncome(row.eventCodeId, row.eventCodeChildId, applied.minus(baselineApplied), false);
    const currentPeriodApplied = applied.minus(stockBefore < 0 ? purchasePriorApplied.get(row.id) ?? zero : zero);
    add(periodIncome, row.eventCodeId, currentPeriodApplied);
    add(childPeriodIncome, row.eventCodeChildId, currentPeriodApplied);
  }
  const result = events.map(event => {
    const id = event.id;
    const relevant = (receiptsByEvent.get(id) ?? []).filter(row => row.originalAmount.gt(0));
    if (event.eventType === "STANDARD") {
      for (const row of relevant) addIncome(id, row.eventCodeChildId, row.originalAmount, row.transactionDate! >= input.start);
    } else if (event.eventType === "TIME_BASED" || event.eventType === "CAMPAIGN") {
      for (const row of relevant) if (sourceCount.get(row.id) !== 1 || !sourceApplied.get(row.id)?.equals(row.originalAmount))
        issue.set(id, "ALLOCATION_RECEIPT_COVERAGE_INCOMPLETE");
    }
    if (event.eventType === "ITEM_SALE" && (!input.itemEvidenceComplete || itemEntries.length > 20000))
      issue.set(id, "ITEM_POSTING_HISTORY_INCOMPLETE");
    const applied = income.get(id) ?? zero, held = wallet.get(id) ?? zero;
    if (!(source.get(id) ?? zero).plus(transferNet.get(id) ?? zero).equals(applied.plus(held).plus(itemReserved.get(id) ?? zero)))
      issue.set(id, "EVENT_SOURCE_PARTITION_MISMATCH");
    const movementVerified = input.currencySupported && !input.bankFilter && input.allBanksMatched && !issue.has(id)
      && [...(accountIds.get(id) ?? [])].every(bankId => input.matchedBankIds.has(bankId));
    const baselineLine = opening?.lines.find(row => row.kind === "EVENT" && row.eventCodeId === id);
    const closingVerified = movementVerified && input.baseline.status === "VERIFIED" && baselineLine != null;
    const movement = (periodIncome.get(id) ?? zero).minus(periodExpense.get(id) ?? zero);
    return { eventCodeId: id, allocatedIncome: applied.toFixed(2), expense: (expense.get(id) ?? zero).toFixed(2),
      periodIncome: (periodIncome.get(id) ?? zero).toFixed(2), periodExpense: (periodExpense.get(id) ?? zero).toFixed(2),
      wallet: held.toFixed(2), pendingAllocation: (itemReserved.get(id) ?? zero).toFixed(2), periodAllocatedMovement: movement.toFixed(2),
      periodMovementStatus: movementVerified ? "VERIFIED" as const : "UNVERIFIED" as const,
      allocatedFundClosing: closingVerified ? baselineLine!.amount.plus(applied).minus(expense.get(id) ?? zero).toFixed(2) : null,
      allocationStatus: closingVerified ? "VERIFIED" as const : "UNVERIFIED" as const,
      allocationReason: issue.get(id) ?? (!input.currencySupported ? "UNSUPPORTED_CURRENCY" : input.bankFilter ? "GLOBAL_EVENT_SCOPE_REQUIRED"
        : !movementVerified ? "INCOMPLETE_BANK_EVIDENCE" : input.baseline.status !== "VERIFIED" ? input.baseline.reasonCode
        : !baselineLine ? "EVENT_OPENING_BASELINE_MISSING" : "ALLOCATION_AND_OPENING_PROVEN") };
  });
  const initialUnallocated = opening?.lines.find(row => row.kind === "UNALLOCATED")?.amount;
  const unallocated = input.baseline.status === "VERIFIED" && initialUnallocated ? initialUnallocated.plus(unassigned) : null;
  return { events: result, childIncome, childPeriodIncome, childExpense, childPeriodExpense,
    unresolvedUnassignedExpense: unresolvedExpense.toFixed(2), unallocatedFund: unallocated?.toFixed(2) ?? null };
}
