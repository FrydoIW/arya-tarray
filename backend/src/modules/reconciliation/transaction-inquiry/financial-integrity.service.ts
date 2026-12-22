import { allocatedEventFunds } from "./allocated-event-fund.service.js";
import { openingFinancialBaselineEvidence } from "../../configuration/financial-baseline/financial-baseline.service.js";
import { Prisma } from "@prisma/client";
import { prisma } from "../../../lib/prisma.js";
import { currentBusinessDayValue, currentBusinessMonthValue } from "../../../lib/business-time.js";
import { resolvePeriod } from "../../../lib/period.js";
import { loadEventFinancialBalances } from "../../configuration/event-code/event-opening-balance.js";
import { unresolvedExcludedBankMovement, excludedBankMovement, finalizedBankMovement, manualBusinessMovement, observedBankMovement, pendingBankMovement } from "../../configuration/bank-account/bank-movement-policy.js";
import type { FinancialIntegrityQuery } from "./transaction-inquiry.schema.js";
import { latestAvailableStatement, verifyStatementCoverage, type StatementCoverageRow } from "./bank-statement-coverage.js";
import { getEventProfitReportInSnapshot } from "./event-profit-report.service.js";

const zero = new Prisma.Decimal(0);
const money = (value: Prisma.Decimal | null | undefined) => (value ?? zero).toFixed(2);
const day = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;
const add = (map: Map<string, Prisma.Decimal>, key: string, value: Prisma.Decimal) =>
  map.set(key, (map.get(key) ?? zero).plus(value));

type BankSum = { bankAccountId: string; priorNet: Prisma.Decimal; credit: Prisma.Decimal; debit: Prisma.Decimal;
  observedNet: Prisma.Decimal; pendingNet: Prisma.Decimal; excludedNet: Prisma.Decimal; manualNet: Prisma.Decimal;
  finalizedBankCount: bigint; pendingCount: bigint; excludedCount: bigint; manualCount: bigint };
type EventSum = { eventCodeId: string; bankCredit: Prisma.Decimal; bankDebit: Prisma.Decimal;
  manualCredit: Prisma.Decimal; manualDebit: Prisma.Decimal };
type ExceptionSum = { currencyCode: string; unassignedIncome: Prisma.Decimal; unresolvedIdentityIncome: Prisma.Decimal;
  unassignedExpense: Prisma.Decimal; pendingBankMovement: Prisma.Decimal; excludedBankMovement: Prisma.Decimal;
  manualMovement: Prisma.Decimal };

/** A conservative, restated evidence view. It never posts or synchronizes funds. */
export async function getFinancialIntegrityPreview(input: FinancialIntegrityQuery) {
  const periodMode = input.periodMode ?? "MONTH";
  const month = input.month ?? currentBusinessMonthValue();
  const date = input.date ?? currentBusinessDayValue();
  const period = resolvePeriod(periodMode, month, date);
  const endInclusive = new Date(period.end.getTime() - 86_400_000);
  return prisma.$transaction(async tx => {
    // The subquery establishes the repeatable-read snapshot before any section is loaded.
    const [cutoff] = await tx.$queryRaw<Array<{ at: Date }>>`
      SELECT UTC_TIMESTAMP(3) AS at, (SELECT COUNT(*) FROM arya_bank_account) AS snapshot_guard`;
    const accounts = await tx.bankAccount.findMany({ where: input.bankAccountId ? { id: input.bankAccountId } : {},
      select: { id: true, bankCode: true, bankName: true, accountNo: true, accountName: true, currencyCode: true,
        openingBalance: true, openingBalanceDate: true, activeFlag: true }, orderBy: [{ bankCode: "asc" }, { accountNo: "asc" }] });
    const accountIds = accounts.map(row => row.id);
    const bankSums = accountIds.length ? await tx.$queryRaw<BankSum[]>`
      SELECT ba.bank_account_id AS bankAccountId,
        COALESCE(SUM(CASE WHEN ${finalizedBankMovement} AND bt.transaction_date < ${period.start}
          AND bt.transaction_date > ba.opening_balance_date THEN bt.original_amount ELSE 0 END), 0) AS priorNet,
        COALESCE(SUM(CASE WHEN ${finalizedBankMovement} AND bt.transaction_date >= ${period.start}
          AND bt.original_amount > 0 THEN bt.original_amount ELSE 0 END), 0) AS credit,
        COALESCE(SUM(CASE WHEN ${finalizedBankMovement} AND bt.transaction_date >= ${period.start}
          AND bt.original_amount < 0 THEN -bt.original_amount ELSE 0 END), 0) AS debit,
        COALESCE(SUM(CASE WHEN ${observedBankMovement} AND bt.transaction_date >= ${period.start}
          THEN bt.original_amount ELSE 0 END), 0) AS observedNet,
        COALESCE(SUM(CASE WHEN ${pendingBankMovement} AND bt.transaction_date >= ${period.start} THEN bt.original_amount ELSE 0 END), 0) AS pendingNet,
        COALESCE(SUM(CASE WHEN ${unresolvedExcludedBankMovement} AND bt.transaction_date >= ${period.start} THEN bt.original_amount ELSE 0 END), 0) AS excludedNet,
        COALESCE(SUM(CASE WHEN ${manualBusinessMovement} AND bt.transaction_date >= ${period.start}
          THEN bt.original_amount ELSE 0 END), 0) AS manualNet,
        SUM(CASE WHEN ${finalizedBankMovement} AND bt.transaction_date >= ${period.start}
          THEN 1 ELSE 0 END) AS finalizedBankCount,
        SUM(CASE WHEN ${pendingBankMovement} AND bt.transaction_date >= ${period.start} THEN 1 ELSE 0 END) AS pendingCount,
        SUM(CASE WHEN ${unresolvedExcludedBankMovement} AND bt.transaction_date >= ${period.start} THEN 1 ELSE 0 END) AS excludedCount,
        SUM(CASE WHEN ${manualBusinessMovement} AND bt.transaction_date >= ${period.start}
          THEN 1 ELSE 0 END) AS manualCount
      FROM arya_bank_account ba
      LEFT JOIN arya_bank_statement_upload bs ON bs.bank_account_id = ba.bank_account_id AND bs.status <> 'WITHDRAWN'
      LEFT JOIN arya_bank_transaction bt ON bt.statement_upload_id = bs.statement_upload_id
        AND bt.transaction_date < ${period.end}
      WHERE ba.bank_account_id IN (${Prisma.join(accountIds)})
      GROUP BY ba.bank_account_id` : [];
    const sumsByAccount = new Map(bankSums.map(row => [row.bankAccountId, row]));
    const attempts = accountIds.length ? await tx.bankStatementUploadAttempt.findMany({ where: {
      bankAccountId: { in: accountIds }, sourcePeriodFrom: { lte: endInclusive }, sourcePeriodTo: { gte: period.start },
      statementUpload: { is: { status: { not: "WITHDRAWN" } } }
    }, select: { bankAccountId: true, statementUploadId: true, sourcePeriodFrom: true, sourcePeriodTo: true,
      sourceOpeningBalance: true, sourceClosingBalance: true, sourceTotalTransaction: true,
      sourceTotalCredit: true, sourceTotalDebit: true, importedTransactionCount: true,
      duplicateTransactionCount: true, sourceCurrencyCode: true } }) : [];
    const statements = accountIds.length ? await tx.bankStatementUpload.findMany({ where: {
      bankAccountId: { in: accountIds }, periodFrom: { lte: endInclusive }, periodTo: { gte: period.start },
      status: { not: "WITHDRAWN" }
    }, select: { bankAccountId: true, id: true, periodFrom: true, periodTo: true, status: true,
      correctionProposals: { where: { status: "PENDING" }, select: { id: true }, take: 1 } } }) : [];
    const statementIds = statements.map(row => row.id);
    const statementRows = statementIds.length ? await tx.$queryRaw<StatementCoverageRow[]>`
      SELECT bt.statement_upload_id AS statementId,
        COUNT(CASE WHEN ${observedBankMovement} THEN 1 END) AS bankRows,
        COUNT(CASE WHEN ${finalizedBankMovement} THEN 1 END) AS finalizedRows,
        COUNT(CASE WHEN ${pendingBankMovement} THEN 1 END) AS pendingRows,
        COUNT(CASE WHEN ${unresolvedExcludedBankMovement} THEN 1 END) AS excludedRows,
        COUNT(CASE WHEN ${manualBusinessMovement} THEN 1 END) AS manualRows,
        COUNT(CASE WHEN bt.transaction_date < bs.period_from OR bt.transaction_date > bs.period_to
          OR bt.transaction_date IS NULL THEN 1 END) AS outsidePeriodRows,
        COALESCE(SUM(CASE WHEN ${finalizedBankMovement} AND bt.original_amount > 0
          THEN bt.original_amount ELSE 0 END), 0) AS credit,
        COALESCE(SUM(CASE WHEN ${finalizedBankMovement} AND bt.original_amount < 0
          THEN -bt.original_amount ELSE 0 END), 0) AS debit
      FROM arya_bank_transaction bt JOIN arya_bank_statement_upload bs ON bs.statement_upload_id = bt.statement_upload_id
      WHERE bt.statement_upload_id IN (${Prisma.join(statementIds)}) GROUP BY bt.statement_upload_id` : [];
    const statementRowById = new Map(statementRows.map(row => [row.statementId, row]));
    const boundaryRows = statementIds.length ? await tx.bankTransaction.findMany({ where: { statementUploadId: { in: statementIds } },
      select: { statementUploadId: true, rowNo: true, transactionDate: true, originalAmount: true, runningBalance: true,
        sourceType: true, status: true, reconciliationExcludedAt: true, exclusionCategory: true }, take: 20001 }) : [];
    const bank = accounts.map(account => {
      const sum = sumsByAccount.get(account.id);
      const openingDate = account.openingBalanceDate;
      const configured = account.openingBalance != null && openingDate != null && openingDate < period.start;
      const opening = configured ? account.openingBalance!.plus(sum?.priorNet ?? zero) : null;
      const credit = sum?.credit ?? zero, debit = sum?.debit ?? zero;
      const calculated = opening?.plus(credit).minus(debit) ?? null;
      const evidence = attempts.filter(row => row.bankAccountId === account.id);
      const coverage = verifyStatementCoverage({ from: period.start, to: endInclusive,
        currencyCode: account.currencyCode, calculatedOpening: opening,
        attempts: evidence, statements: statements.filter(row => row.bankAccountId === account.id),
        rowStats: statementRowById, boundaryRows });
      const latestStatement = latestAvailableStatement({ from: period.start, to: endInclusive,
        currencyCode: account.currencyCode, attempts: evidence,
        statements: statements.filter(row => row.bankAccountId === account.id), rowStats: statementRowById });
      const actual = coverage.actualClosing;
      const complete = configured && coverage.complete
        && Number(sum?.finalizedBankCount ?? 0) === coverage.coveredRowCount
        && Number(sum?.pendingCount ?? 0) === 0 && Number(sum?.excludedCount ?? 0) === 0
        && Number(sum?.manualCount ?? 0) === 0;
      const status = !evidence.length ? "UNAVAILABLE" : !complete ? "INCOMPLETE"
        : calculated!.equals(actual!) ? "MATCHED" : "UNMATCHED";
      return { bankAccountId: account.id, bankName: account.bankName, bankCode: account.bankCode,
        accountNo: account.accountNo, accountName: account.accountName, currencyCode: account.currencyCode,
        configuredOpening: account.openingBalance?.toFixed(2) ?? null, openingDate: day(openingDate),
        periodOpening: opening?.toFixed(2) ?? null, credit: money(credit), debit: money(debit),
        calculatedClosing: calculated?.toFixed(2) ?? null, actualClosing: actual?.toFixed(2) ?? null,
        closingEvidenceStatus: actual == null ? "UNAVAILABLE" : complete ? "VERIFIED" : "OBSERVED",
        differenceBasis: "CALCULATED_MINUS_STATEMENT",
        difference: actual && calculated ? calculated.minus(actual).toFixed(2) : null, status,
        observedNet: money(sum?.observedNet), pendingNet: money(sum?.pendingNet), excludedNet: money(sum?.excludedNet),
        manualNet: money(sum?.manualNet), evidenceCount: evidence.length,
        coverageReason: coverage.reason ?? (complete ? null : "Period rows differ from the covered statement set."),
        latestStatement };
    });

    const currencies = await tx.bankAccount.findMany({ select: { currencyCode: true }, distinct: ["currencyCode"] });
    const eventCurrencySupported = currencies.every(row => row.currencyCode === "IDR");
    const events = await tx.eventCode.findMany({ select: { id: true, code: true, eventName: true, eventType: true,
      activeFlag: true, openingBalance: true, openingBalanceDate: true }, orderBy: [{ code: "asc" }, { eventName: "asc" }] });
    const eventIds = events.map(row => row.id);
    const gross = eventCurrencySupported && eventIds.length ? await loadEventFinancialBalances(tx, eventIds, period.start, endInclusive) : [];
    const eventSums = eventCurrencySupported && eventIds.length ? await tx.$queryRaw<EventSum[]>`
      SELECT bt.event_code_id AS eventCodeId,
        COALESCE(SUM(CASE WHEN bt.source_type = 'BANK' AND bt.original_amount > 0 THEN bt.original_amount ELSE 0 END),0) AS bankCredit,
        COALESCE(SUM(CASE WHEN bt.source_type = 'BANK' AND bt.original_amount < 0 THEN -bt.original_amount ELSE 0 END),0) AS bankDebit,
        COALESCE(SUM(CASE WHEN bt.source_type = 'MANUAL' AND bt.original_amount > 0 THEN bt.original_amount ELSE 0 END),0) AS manualCredit,
        COALESCE(SUM(CASE WHEN bt.source_type = 'MANUAL' AND bt.original_amount < 0 THEN -bt.original_amount ELSE 0 END),0) AS manualDebit
      FROM arya_bank_transaction bt JOIN arya_bank_statement_upload bs ON bs.statement_upload_id = bt.statement_upload_id
      WHERE bt.event_code_id IN (${Prisma.join(eventIds)}) AND bt.transaction_date >= ${period.start}
        AND bt.transaction_date < ${period.end} AND bt.status = 'FINALIZED'
        AND bt.reconciliation_excluded_at IS NULL AND bs.status <> 'WITHDRAWN'
      GROUP BY bt.event_code_id` : [];
    const grossById = new Map(gross.map(row => [row.eventCodeId, row]));
    const eventSumById = new Map(eventSums.map(row => [row.eventCodeId, row]));
    // These ledger figures are allocation evidence, not an independently verified
    // closing fund. In particular, an Event opening balance has no wallet baseline.
    const timeEntries = await tx.memberEventBalanceLedger.findMany({ where: {
      entryStatus: "ACTIVE", effectiveDate: { lt: period.end }
    }, select: { entryType: true, amountDelta: true, effectiveDate: true,
      subscription: { select: { eventCodeId: true } } } });
    const campaignWalletEntries = await tx.memberEventCampaignWalletLedger.findMany({ where: {
      entryStatus: "ACTIVE", effectiveDate: { lt: period.end }
    }, select: { amountDelta: true, effectiveDate: true } });
    const campaignAllocations = await tx.memberEventCampaignAllocation.findMany({ where: {
      allocationStatus: "ACTIVE", effectiveDate: { gte: period.start, lt: period.end }
    }, select: { amountDelta: true, eventCampaign: { select: { eventCodeId: true } } } });
    const timeWallet = timeEntries.reduce((sum, row) => sum.plus(row.amountDelta), zero);
    const campaignWallet = campaignWalletEntries.reduce((sum, row) => sum.plus(row.amountDelta), zero);
    const timeCoverage = new Map<string, Prisma.Decimal>();
    for (const row of timeEntries) if (row.entryType === "COVERAGE_USE" && row.effectiveDate >= period.start)
      add(timeCoverage, row.subscription.eventCodeId, row.amountDelta.negated());
    const campaignApplied = new Map<string, Prisma.Decimal>();
    for (const row of campaignAllocations) add(campaignApplied, row.eventCampaign.eventCodeId, row.amountDelta);
    const transferMovements = await tx.memberEventCarryTransfer.findMany({ where: {
      effectiveDate: { gte: period.start, lt: period.end }
    }, select: { amount: true, sourceStandardEventId: true, destinationStandardEventId: true, sourceSubscription: { select: { eventCodeId: true } },
      sourceItemSaleFund: { select: { bankTransaction: { select: { eventCodeId: true } } } },
      sourceFlexibleWallet: { select: { eventCodeId: true } },
      destinationItemSaleFund: { select: { bankTransaction: { select: { eventCodeId: true } } } },
      destinationFlexibleWallet: { select: { eventCodeId: true } },
      sourceCampaign: { select: { eventCodeId: true } },
      destinationSubscription: { select: { eventCodeId: true } },
      destinationCampaign: { select: { eventCodeId: true } } } });
    const transferIn = new Map<string, Prisma.Decimal>(), transferOut = new Map<string, Prisma.Decimal>();
    for (const row of transferMovements) {
      const sourceId = row.sourceStandardEventId ?? row.sourceSubscription?.eventCodeId ?? row.sourceCampaign?.eventCodeId
        ?? row.sourceItemSaleFund?.bankTransaction.eventCodeId ?? row.sourceFlexibleWallet?.eventCodeId;
      const destinationId = row.destinationStandardEventId ?? row.destinationSubscription?.eventCodeId ?? row.destinationCampaign?.eventCodeId
        ?? row.destinationItemSaleFund?.bankTransaction.eventCodeId ?? row.destinationFlexibleWallet?.eventCodeId;
      if (sourceId) add(transferOut, sourceId, row.amount);
      if (destinationId) add(transferIn, destinationId, row.amount);
    }
    // ITEM_SALE uses posting-time only. Its ledger has no economic effective date.
    const postingCutoff = new Date(Math.min(cutoff.at.getTime() + 1, period.end.getTime() - 7 * 60 * 60 * 1000));
    const itemFunds = await tx.itemSaleFund.findMany({ select: { id: true, bankTransactionId: true,
      originalAmount: true, unallocatedAmount: true, createdAt: true } });
    const allItemEntries = await tx.itemSaleFundLedger.findMany({
      select: { fundId: true, entryType: true, amountDelta: true, balanceAfter: true, createdAt: true,
        postingOwnerMemberId: true, postingOwnershipStatus: true, economicEffectiveDate: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 20_001 });
    const itemEntries = allItemEntries.filter(row => row.createdAt < postingCutoff);
    const itemBalances = new Map<string, Prisma.Decimal>();
    const itemSources = new Map<string, number>();
    const entriesByFund = new Map<string, typeof itemEntries>();
    const laterFundIds = new Set<string>();
    const itemFundIds = new Set(itemFunds.map(fund => fund.id));
    for (const row of allItemEntries) {
      if (row.createdAt >= postingCutoff) {
        laterFundIds.add(row.fundId);
        continue;
      }
      const group = entriesByFund.get(row.fundId) ?? [];
      group.push(row);
      entriesByFund.set(row.fundId, group);
    }
    for (const row of itemEntries) {
      add(itemBalances, row.fundId, row.amountDelta);
      if (row.entryType === "SOURCE_RECEIPT") itemSources.set(row.fundId, (itemSources.get(row.fundId) ?? 0) + 1);
    }
    const itemLedgerComplete = allItemEntries.length <= 20_000 && itemFunds.every(fund => {
      const entriesExist = itemBalances.has(fund.id);
      if (!entriesExist) return fund.createdAt >= postingCutoff;
      const entries = entriesByFund.get(fund.id) ?? [];
      const source = entries.find(row => row.entryType === "SOURCE_RECEIPT");
      let running = zero;
      let balancesConsistent = true;
      for (let index = 0; index < entries.length;) {
        const timestamp = entries[index].createdAt.getTime();
        const sameTime = [] as typeof entries;
        while (index < entries.length && entries[index].createdAt.getTime() === timestamp) sameTime.push(entries[index++]);
        running = sameTime.reduce((sum, row) => sum.plus(row.amountDelta), running);
        if (running.lessThan(0) || !sameTime.some(row => row.balanceAfter.equals(running))) balancesConsistent = false;
      }
      const hasLaterEntries = laterFundIds.has(fund.id);
      return itemSources.get(fund.id) === 1 && source?.amountDelta.equals(fund.originalAmount)
        && balancesConsistent && running.equals(itemBalances.get(fund.id)!)
        && (hasLaterEntries || running.equals(fund.unallocatedAmount));
    }) && itemEntries.every(row => itemFundIds.has(row.fundId));
    const itemOwnershipComplete = itemEntries.every(row => row.postingOwnershipStatus === "ATTRIBUTED" && row.postingOwnerMemberId != null);
    const economicDateComplete = itemEntries.every(row => row.economicEffectiveDate != null);
    const itemBankSourceRows = await tx.bankTransaction.findMany({ where: { status: "FINALIZED", sourceType: "BANK",
      reconciliationExcludedAt: null, originalAmount: { gt: 0 }, transactionDate: { lt: period.end },
      eventCode: { is: { eventType: "ITEM_SALE" } }, statementUpload: { status: { not: "WITHDRAWN" } } },
      select: { id: true, originalAmount: true } });
    const expectedItemSources = new Map(itemBankSourceRows.map(row => [row.id, row.originalAmount]));
    const sourceFundIds = new Set(itemFunds.filter(fund => itemSources.has(fund.id)).map(fund => fund.bankTransactionId));
    const itemSourceTimingGapCount = itemBankSourceRows.filter(row => !sourceFundIds.has(row.id)).length;
    const itemPendingPurchaseCountCurrent = await tx.itemSalePurchase.count({ where: {
      status: { notIn: ["CONFIRMED", "REVERSED", "VOIDED"] }
    } });
    const activeSourceIds = new Set([...sourceFundIds].filter(id => expectedItemSources.has(id)));
    const itemSourceIdsMatch = activeSourceIds.size === expectedItemSources.size
      && itemFunds.filter(fund => itemSources.has(fund.id)).every(fund =>
        expectedItemSources.get(fund.bankTransactionId)?.equals(fund.originalAmount)
        || ((itemBalances.get(fund.id) ?? zero).equals(zero)
          && (entriesByFund.get(fund.id) ?? []).some(entry => entry.entryType === "SOURCE_REVERSAL")));
    const flexibleWalletRows = await tx.memberFlexibleWallet.findMany({ select: {
      id: true, balance: true, createdAt: true,
      entries: { select: { amountDelta: true, balanceAfter: true, createdAt: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }] }
    } });
    const flexibleEvidenceComplete = flexibleWalletRows.every(wallet => {
      let running = zero;
      const entries = wallet.entries.filter(entry => entry.createdAt < postingCutoff);
      for (let index = 0; index < entries.length;) {
        const timestamp = entries[index].createdAt.getTime();
        const sameTime = [] as typeof entries;
        while (index < entries.length && entries[index].createdAt.getTime() === timestamp) sameTime.push(entries[index++]);
        running = sameTime.reduce((sum, entry) => sum.plus(entry.amountDelta), running);
        if (running.lessThan(0) || !sameTime.some(entry => running.equals(entry.balanceAfter))) return false;
      }
      return wallet.entries.some(entry => entry.createdAt >= postingCutoff)
        || running.equals(wallet.balance) || wallet.createdAt >= postingCutoff;
    });
    const itemEvidenceComplete = itemLedgerComplete && itemSourceIdsMatch && flexibleEvidenceComplete && eventCurrencySupported;
    const flexibleEntries = await tx.memberFlexibleWalletEntry.findMany({ where: { createdAt: { lt: postingCutoff } },
      select: { amountDelta: true, createdAt: true, wallet: { select: { walletType: true } } } });
    const flexibleItemEntries = flexibleEntries.filter(row => row.wallet.walletType === "ITEM_SALE");
    const flexibleStandardEntries = flexibleEntries.filter(row => row.wallet.walletType === "STANDARD");
    const flexibleItemBalance = flexibleItemEntries.reduce((sum, row) => sum.plus(row.amountDelta), zero);
    const flexibleStandardBalance = flexibleStandardEntries.reduce((sum, row) => sum.plus(row.amountDelta), zero);
    const itemWallet = itemEvidenceComplete
      ? [...itemBalances.values()].reduce((sum, value) => sum.plus(value), flexibleItemBalance) : null;
    const structuredBaseline = await openingFinancialBaselineEvidence(tx, period.start);
    const openingAligned = !input.bankAccountId && eventCurrencySupported && accounts.length > 0 && accounts.every(row =>
      row.currencyCode === "IDR" && row.openingBalance != null && row.openingBalanceDate != null
      && row.openingBalanceDate.getTime() === period.start.getTime() - 86_400_000)
      && events.every(row => row.openingBalance != null && row.openingBalanceDate?.getTime() === period.start.getTime());
    const openingUnresolved = openingAligned
      ? accounts.reduce((sum, row) => sum.plus(row.openingBalance!), zero)
        .minus(events.reduce((sum, row) => sum.plus(row.openingBalance!), zero)).toFixed(2) : null;
    const allocationProof = await allocatedEventFunds(tx, { baseline: structuredBaseline,
      start: period.start, end: period.end, postingCutoff, currencySupported: eventCurrencySupported,
      bankFilter: Boolean(input.bankAccountId), allBanksMatched: bank.length > 0 && bank.every(row => row.status === "MATCHED"),
      matchedBankIds: new Set(bank.filter(row => row.status === "MATCHED").map(row => row.bankAccountId)),
      itemEvidenceComplete });
    const proofByEvent = new Map(allocationProof.events.map(row => [row.eventCodeId, row]));
    const unallocatedBankRows = await tx.$queryRaw<Array<{ movement: Prisma.Decimal }>>`
      SELECT COALESCE(SUM(bt.original_amount), 0) AS movement
      FROM arya_bank_transaction bt
      JOIN arya_bank_statement_upload bs ON bs.statement_upload_id = bt.statement_upload_id
      JOIN arya_bank_account ba ON ba.bank_account_id = bs.bank_account_id
      WHERE bs.status <> 'WITHDRAWN' AND ba.currency_code = 'IDR'
        AND bt.transaction_date >= ${period.start} AND bt.transaction_date < ${period.end}
        AND ${finalizedBankMovement}
        AND (bt.event_code_id IS NULL OR bt.reconciliation_excluded_at IS NOT NULL)`;
    const globalScope = !input.bankAccountId && eventCurrencySupported && accounts.length > 0;
    const bankMovement = bank.reduce((sum, row) => sum.plus(row.credit).minus(row.debit), zero);
    const eventMovement = allocationProof.events.reduce((sum, row) => sum.plus(row.periodAllocatedMovement), zero);
    const timeWalletMovement = timeEntries.filter(row => row.effectiveDate >= period.start)
      .reduce((sum, row) => sum.plus(row.amountDelta), zero);
    const campaignWalletMovement = campaignWalletEntries.filter(row => row.effectiveDate >= period.start)
      .reduce((sum, row) => sum.plus(row.amountDelta), zero);
    const itemPostingStart = new Date(period.start.getTime() - 7 * 3_600_000);
    const itemWalletMovement = itemLedgerComplete ? [...itemEntries, ...flexibleItemEntries].filter(row => row.createdAt >= itemPostingStart)
      .reduce((sum, row) => sum.plus(row.amountDelta), zero) : null;
    const standardWalletMovement = flexibleStandardEntries.filter(row => row.createdAt >= itemPostingStart)
      .reduce((sum, row) => sum.plus(row.amountDelta), zero);
    const walletMovement = itemWalletMovement == null ? null : timeWalletMovement.plus(campaignWalletMovement).plus(itemWalletMovement).plus(standardWalletMovement);
    const otherMovement = unallocatedBankRows[0]?.movement ?? zero;
    const movementDifference = globalScope && walletMovement != null
      ? bankMovement.minus(eventMovement).minus(walletMovement).minus(otherMovement) : null;
    const movementEvidenceComplete = globalScope && bank.every(row => row.status === "MATCHED")
      && allocationProof.events.every(row => row.periodMovementStatus === "VERIFIED")
      && itemEvidenceComplete && movementDifference?.equals(zero) === true;
    const businessMovement = {
      bankNetMovement: globalScope ? bankMovement.toFixed(2) : null,
      classifiedEventMovement: globalScope ? eventMovement.toFixed(2) : null,
      timeWalletMovement: globalScope ? timeWalletMovement.toFixed(2) : null,
      campaignWalletMovement: globalScope ? campaignWalletMovement.toFixed(2) : null,
      standardWalletMovement: globalScope ? standardWalletMovement.toFixed(2) : null,
      itemWalletMovement: globalScope ? itemWalletMovement?.toFixed(2) ?? null : null,
      netWalletMovement: globalScope ? walletMovement?.toFixed(2) ?? null : null,
      otherEvidencedBankMovement: globalScope ? otherMovement.toFixed(2) : null,
      difference: movementDifference?.toFixed(2) ?? null,
      status: movementEvidenceComplete ? "RECONCILED" as const : "UNRESOLVED" as const,
      reason: !globalScope ? "Global same-currency bank scope is required."
        : !bank.every(row => row.status === "MATCHED") ? "Statement coverage or closing evidence is incomplete."
        : !itemEvidenceComplete ? "Item wallet posting evidence is incomplete."
        : !allocationProof.events.every(row => row.periodMovementStatus === "VERIFIED") ? "Event allocation evidence is incomplete."
        : !movementDifference?.equals(zero) ? "Evidenced components do not equal finalized bank movement."
        : "Bank statement and business movement evidence reconcile." };
    const eventProfit = await getEventProfitReportInSnapshot(tx, { periodMode: "CUSTOM",
      from: period.start.toISOString().slice(0, 10), to: endInclusive.toISOString().slice(0, 10) }, cutoff.at);
    const event = events.map(row => {
      const financial = grossById.get(row.id);
      const sum = eventSumById.get(row.id);
      // STANDARD has no wallet or internal transfer posting path. A zero
      // allocated opening and fully matched global bank evidence make this
      // narrow subset independently calculable from finalized direct rows.
      const standardVerified = row.eventType === "STANDARD" && !input.bankAccountId
        && eventCurrencySupported && row.openingBalance?.equals(zero) === true
        && row.openingBalanceDate?.getTime() === period.start.getTime()
        && bank.length > 0 && bank.every(account => account.status === "MATCHED")
        && (sum?.manualCredit ?? zero).equals(zero) && (sum?.manualDebit ?? zero).equals(zero)
        && (transferIn.get(row.id) ?? zero).equals(zero) && (transferOut.get(row.id) ?? zero).equals(zero);
      const allocationReason = standardVerified ? "Finalized direct STANDARD bank receipts and expenses; zero allocated opening, complete statement coverage, no manual or internal movement."
        : !eventCurrencySupported ? "Event Opening Balance has no currency dimension; mixed-currency event fund cannot be verified."
        : row.eventType !== "STANDARD" ? `${row.eventType} allocation and wallet ledger composition is not independently reconciled to the opening baseline.`
        : input.bankAccountId ? "Event fund is global and cannot be verified from one bank-account filter."
        : row.openingBalance == null || row.openingBalanceDate == null ? "Allocated opening baseline is not configured."
        : "STANDARD verification requires a zero opening at period start, complete matched bank evidence, and no manual or internal movement.";
      return { eventCodeId: row.id, code: row.code, eventName: row.eventName, eventType: row.eventType,
        active: row.activeFlag, openingBalance: row.openingBalance?.toFixed(2) ?? null,
        openingBalanceDate: day(row.openingBalanceDate), openingStatus: eventCurrencySupported ? financial?.status ?? "UNCONFIGURED" : "UNVERIFIED_CURRENCY",
        grossBankCredit: eventCurrencySupported ? money(sum?.bankCredit) : null,
        grossBankDebit: eventCurrencySupported ? money(sum?.bankDebit) : null,
        manualCredit: eventCurrencySupported ? money(sum?.manualCredit) : null,
        manualDebit: eventCurrencySupported ? money(sum?.manualDebit) : null,
        grossAttributedClosing: financial?.closingBalance ?? null,
        allocatedActivityEvidence: eventCurrencySupported ? row.eventType === "TIME_BASED"
          ? money(timeCoverage.get(row.id)) : row.eventType === "CAMPAIGN"
            ? money(campaignApplied.get(row.id)) : row.eventType === "STANDARD"
              ? money(sum?.bankCredit) : null : null,
        internalTransferIn: eventCurrencySupported ? money(transferIn.get(row.id)) : null,
        internalTransferOut: eventCurrencySupported ? money(transferOut.get(row.id)) : null,
        allocatedFundClosing: standardVerified ? (sum?.bankCredit ?? zero).minus(sum?.bankDebit ?? zero).toFixed(2) : null,
        allocationStatus: standardVerified ? "VERIFIED" as const : "UNVERIFIED" as const,
        allocationReason,
        ...(structuredBaseline.baseline ? proofByEvent.get(row.id) : {}),
        periodAllocatedMovement: proofByEvent.get(row.id)?.periodAllocatedMovement ?? null,
        periodMovementStatus: proofByEvent.get(row.id)?.periodMovementStatus ?? "UNVERIFIED" };
    });

    const partitionComplete = structuredBaseline.status === "VERIFIED" && !input.bankAccountId && eventCurrencySupported
      && event.every(row => row.allocationStatus === "VERIFIED") && bank.every(row => row.status === "MATCHED")
      && allocationProof.unallocatedFund != null && itemWallet != null && allocationProof.unresolvedUnassignedExpense === "0.00";
    const accounted = partitionComplete ? event.reduce((sum, row) => sum.plus(row.allocatedFundClosing!), zero)
      .plus(timeWallet).plus(campaignWallet).plus(itemWallet!).plus(flexibleStandardBalance).plus(allocationProof.unallocatedFund!)
      .plus(event.reduce((sum, row) => sum.plus(("pendingAllocation" in row ? row.pendingAllocation : null) ?? zero), zero)) : null;
    const partitionDifference = accounted ? bank.reduce((sum, row) => sum.plus(row.calculatedClosing!), zero).minus(accounted) : null;
    const financialPartition = { accountedFund: accounted?.toFixed(2) ?? null,
      unallocatedFund: allocationProof.unallocatedFund, unresolvedUnassignedExpense: allocationProof.unresolvedUnassignedExpense, difference: partitionDifference?.toFixed(2) ?? null,
      status: partitionComplete && partitionDifference!.equals(zero) ? "VERIFIED" : "UNVERIFIED" };
    const exceptionRows = await tx.$queryRaw<ExceptionSum[]>`
      SELECT ba.currency_code AS currencyCode,
        COALESCE(SUM(CASE WHEN bt.source_type = 'BANK' AND bt.status = 'FINALIZED' AND bt.reconciliation_excluded_at IS NULL
          AND bt.original_amount > 0 AND bt.event_code_id IS NULL THEN bt.original_amount ELSE 0 END),0) AS unassignedIncome,
        COALESCE(SUM(CASE WHEN bt.source_type = 'BANK' AND bt.status = 'FINALIZED' AND bt.reconciliation_excluded_at IS NULL
          AND bt.original_amount > 0 AND bt.event_code_id IS NOT NULL
          AND (mi.member_identity_id IS NULL OR mi.member_id IS NULL OR mi.verification_status <> 'VERIFIED')
          THEN bt.original_amount ELSE 0 END),0) AS unresolvedIdentityIncome,
        COALESCE(SUM(CASE WHEN bt.source_type = 'BANK' AND bt.status = 'FINALIZED' AND bt.reconciliation_excluded_at IS NULL
          AND bt.original_amount < 0 AND bt.event_code_id IS NULL THEN -bt.original_amount ELSE 0 END),0) AS unassignedExpense,
        COALESCE(SUM(CASE WHEN ${pendingBankMovement}
          THEN bt.original_amount ELSE 0 END),0) AS pendingBankMovement,
        COALESCE(SUM(CASE WHEN bt.reconciliation_excluded_at IS NOT NULL AND bt.source_type = 'BANK'
          THEN bt.original_amount ELSE 0 END),0) AS excludedBankMovement,
        COALESCE(SUM(CASE WHEN bt.source_type = 'MANUAL' THEN bt.original_amount ELSE 0 END),0) AS manualMovement
      FROM arya_bank_transaction bt JOIN arya_bank_statement_upload bs ON bs.statement_upload_id = bt.statement_upload_id
      JOIN arya_bank_account ba ON ba.bank_account_id = bs.bank_account_id
      LEFT JOIN arya_member_identity mi ON mi.member_identity_id = bt.member_identity_id
      WHERE bs.status <> 'WITHDRAWN' AND bt.transaction_date >= ${period.start}
        AND bt.transaction_date < ${period.end}
        ${input.bankAccountId ? Prisma.sql`AND bs.bank_account_id = ${input.bankAccountId}` : Prisma.empty}
      GROUP BY ba.currency_code`;
    const where: Prisma.BankTransactionWhereInput = { transactionDate: { gte: period.start, lt: period.end },
      statementUpload: { status: { not: "WITHDRAWN" }, ...(input.bankAccountId ? { bankAccountId: input.bankAccountId } : {}) } };
    const detailCount = await tx.bankTransaction.count({ where });
    const detail = await tx.bankTransaction.findMany({ where,
      select: { id: true, transactionDate: true, description: true, originalAmount: true, status: true,
        sourceType: true, reconciliationExcludedAt: true, remark: true, correctionReason: true,
        memberIdentity: { select: { accountName: true, verificationStatus: true, member: { select: { memberCode: true, memberName: true } } } },
        eventCode: { select: { code: true, eventName: true } },
        statementUpload: { select: { fileName: true, bankAccount: { select: { bankCode: true, accountNo: true, currencyCode: true } },
          approval: { select: { status: true } }, correctionProposals: { orderBy: { proposedAt: "desc" }, take: 1,
            select: { status: true } } } } },
      orderBy: [{ transactionDate: "asc" }, { id: "asc" }], skip: (input.page - 1) * input.pageSize,
      take: input.pageSize });
    const transferWhere = { effectiveDate: { gte: period.start, lt: period.end } };
    const transferCount = await tx.memberEventCarryTransfer.count({ where: transferWhere });
    const transfers = await tx.memberEventCarryTransfer.findMany({ where: transferWhere,
      select: { id: true, effectiveDate: true, amount: true, status: true, reversalOfTransferId: true,
        reason: true,
        sourceStandardEvent: { select: { code: true, eventName: true } },
        destinationStandardEvent: { select: { code: true, eventName: true } },
        member: { select: { memberCode: true, memberName: true } },
        sourceSubscription: { select: { eventCode: { select: { code: true, eventName: true } } } },
        sourceCampaign: { select: { eventCode: { select: { code: true, eventName: true } } } },
        destinationSubscription: { select: { eventCode: { select: { code: true, eventName: true } } } },
        destinationCampaign: { select: { eventCode: { select: { code: true, eventName: true } } } } },
      orderBy: [{ effectiveDate: "asc" }, { id: "asc" }], skip: ((input.transferPage ?? 1) - 1) * input.pageSize,
      take: input.pageSize });
    return { reportKind: "FINANCIAL_INTEGRITY_PREVIEW", completeness: "PARTIAL", generatedAt: new Date().toISOString(),
      dataCutoff: cutoff.at.toISOString(), period: { from: day(period.start), to: day(endInclusive) },
      bankAccountFilter: input.bankAccountId ?? null, bank,
      structuredBaseline, financialPartition, businessMovement, eventProfit,
      event, openingDiscrepancy: {
        amount: structuredBaseline.status === "VERIFIED" ? "0.00" : openingUnresolved,
        status: structuredBaseline.status,
        scope: "GLOBAL_IDR",
        verifiedUnallocatedOpening: structuredBaseline.status === "VERIFIED"
          ? structuredBaseline.baseline!.lines.find(line => line.kind === "UNALLOCATED")!.amount.toFixed(2) : null,
        reason: structuredBaseline.status === "VERIFIED"
          ? "Approved global IDR opening composition proves allocated funds, empty opening wallets and explicitly evidenced unallocated funds."
          : "Bank opening minus allocated Event opening; unresolved historical wallet and other opening obligations require evidence." },
      wallet: { status: "PARTIAL" as const, timeBasis: "RESTATED_EFFECTIVE_DATE" as const,
        timeBasedEvidence: eventCurrencySupported ? money(timeWallet) : null,
        campaignEvidence: eventCurrencySupported ? money(campaignWallet) : null,
        standardEvidence: eventCurrencySupported ? money(flexibleStandardBalance) : null,
        itemSale: { basis: "POSTING_TIME" as const, cutoff: postingCutoff.toISOString(),
          amount: itemWallet?.toFixed(2) ?? null,
          historicalOwnershipStatus: itemOwnershipComplete ? "POSTING_OWNER_EVIDENCED" : "UNVERIFIED",
          economicDateStatus: economicDateComplete ? "EVIDENCED" : "UNVERIFIED",
          sourceTimingGapCount: itemSourceTimingGapCount, pendingPurchaseCountCurrent: itemPendingPurchaseCountCurrent,
          processingLimitExceeded: allItemEntries.length > 20_000,
          status: itemEvidenceComplete ? "LEDGER_CONSISTENT" as const : "UNVERIFIED" as const },
        reason: "Ledger evidence uses different date bases. Historical opening wallet, donor ownership and allocated closing fund remain unverified." },
      carryTransfers: { scope: "GLOBAL", page: input.transferPage ?? 1, pageSize: input.pageSize, total: transferCount,
        items: transfers.map(row => ({ id: row.id, effectiveDate: day(row.effectiveDate),
          amount: row.amount.toFixed(2), status: row.status, reversalOfTransferId: row.reversalOfTransferId,
          reason: row.reason, member: row.member,
          source: row.sourceStandardEvent ?? row.sourceSubscription?.eventCode ?? row.sourceCampaign?.eventCode ?? null,
          destination: row.destinationStandardEvent ?? row.destinationSubscription?.eventCode ?? row.destinationCampaign?.eventCode ?? null })) },
      exceptions: exceptionRows.map(row => ({ currencyCode: row.currencyCode,
        unassignedIncome: money(row.unassignedIncome), unresolvedIdentityIncome: money(row.unresolvedIdentityIncome),
        unassignedExpense: money(row.unassignedExpense), pendingBankMovement: money(row.pendingBankMovement),
        excludedBankMovement: money(row.excludedBankMovement), manualMovement: money(row.manualMovement) })),
      detail: { page: input.page, pageSize: input.pageSize, total: detailCount,
        items: detail.map(row => ({ id: row.id, date: day(row.transactionDate), description: row.description,
          originalAmount: row.originalAmount.toFixed(2), direction: row.originalAmount.greaterThanOrEqualTo(0) ? "CR" : "DB",
          status: row.status, sourceType: row.sourceType, excluded: row.reconciliationExcludedAt != null,
          remark: row.remark, correctionReason: row.correctionReason, donorIdentity: row.memberIdentity?.accountName ?? null,
          donorVerificationStatus: row.memberIdentity?.verificationStatus ?? null,
          member: row.memberIdentity?.member ?? null, event: row.eventCode ?? null,
          bank: row.statementUpload.bankAccount, statementFile: row.statementUpload.fileName,
          approvalStatus: row.statementUpload.approval?.status ?? null,
          correctionStatus: row.statementUpload.correctionProposals[0]?.status ?? null })) },
      notes: ["Gross attributed closing includes finalized manual adjustments and is not allocated event fund.",
        "TIME_BASED and CAMPAIGN wallet figures are restated effective-date ledger evidence; ITEM_SALE is posting-time evidence. Do not add these to gross bank receipts.",
        "Bank reconciliation excludes manual adjustments; excluded source rows remain visible as evidence.",
        "Global event amounts are unavailable when any bank account has a non-IDR currency, because Event Opening Balance has no currency dimension.",
        "A regenerated historical report reflects currently approved corrections, not an archived prior PDF."] };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 });
}
