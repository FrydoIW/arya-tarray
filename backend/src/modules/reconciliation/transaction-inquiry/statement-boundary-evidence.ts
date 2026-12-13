import { Prisma } from "@prisma/client";
import type { StatementEvidence, StatementPeriod, StatementCoverageRow } from "./bank-statement-coverage.js";

export type BoundaryRow = { statementUploadId: string; rowNo: number | null; transactionDate: Date | null;
  originalAmount: Prisma.Decimal; runningBalance: Prisma.Decimal | null; sourceType: string;
  status: string; reconciliationExcludedAt: Date | null; exclusionCategory: string | null };

/** Clip only after validating the full independent source running-balance chain. */
export function clipStatementEvidence(input: {
  from: Date; to: Date; attempts: StatementEvidence[]; statements: StatementPeriod[];
  rowStats: Map<string, StatementCoverageRow>; boundaryRows?: BoundaryRow[];
}) {
  const attempts = [...input.attempts], statements = input.statements.map(row => ({ ...row }));
  const rowStats = new Map(input.rowStats);
  if (!input.boundaryRows || input.boundaryRows.length > 20000) return { attempts, statements, rowStats };
  const byStatement = new Map<string, BoundaryRow[]>();
  for (const row of input.boundaryRows) {
    const list = byStatement.get(row.statementUploadId) ?? []; list.push(row); byStatement.set(row.statementUploadId, list);
  }
  for (let index = 0; index < attempts.length; index++) {
    const item = attempts[index];
    if (!item.statementUploadId || !item.sourcePeriodFrom || !item.sourcePeriodTo || !item.sourceOpeningBalance || !item.sourceClosingBalance) continue;
    const original = statements.find(row => row.id === item.statementUploadId);
    if (!original || original.periodFrom?.getTime() !== item.sourcePeriodFrom.getTime() || original.periodTo?.getTime() !== item.sourcePeriodTo.getTime()) continue;
    if (item.sourcePeriodFrom >= input.from && item.sourcePeriodTo <= input.to) continue;
    const rows = [...(byStatement.get(item.statementUploadId) ?? [])].sort((a, b) => (a.rowNo ?? 0) - (b.rowNo ?? 0));
    if (rows.length !== item.sourceTotalTransaction || item.importedTransactionCount !== rows.length || item.duplicateTransactionCount !== 0) continue;
    let running = item.sourceOpeningBalance, credit = new Prisma.Decimal(0), debit = new Prisma.Decimal(0);
    let valid = true, previousDate = item.sourcePeriodFrom.getTime(), previousRow = -1;
    for (const row of rows) {
      if (row.sourceType !== "BANK" || row.status !== "FINALIZED" || (row.reconciliationExcludedAt && row.exclusionCategory !== "VALID_BANK_ALLOCATION_EXCLUDED")
        || !row.transactionDate || row.transactionDate.getTime() < previousDate || row.transactionDate > item.sourcePeriodTo
        || row.rowNo == null || row.rowNo <= previousRow || !row.runningBalance) { valid = false; break; }
      running = running.plus(row.originalAmount);
      if (!running.equals(row.runningBalance)) { valid = false; break; }
      if (row.originalAmount.gt(0)) credit = credit.plus(row.originalAmount); else debit = debit.minus(row.originalAmount);
      previousDate = row.transactionDate.getTime(); previousRow = row.rowNo;
    }
    if (!valid || !running.equals(item.sourceClosingBalance) || !credit.equals(item.sourceTotalCredit) || !debit.equals(item.sourceTotalDebit)) continue;
    const start = new Date(Math.max(item.sourcePeriodFrom.getTime(), input.from.getTime()));
    const end = new Date(Math.min(item.sourcePeriodTo.getTime(), input.to.getTime()));
    if (start > end) continue;
    let opening = item.sourceOpeningBalance, closing = item.sourceOpeningBalance;
    let selectedCredit = new Prisma.Decimal(0), selectedDebit = new Prisma.Decimal(0), count = 0n;
    for (const row of rows) {
      if (row.transactionDate! < start) opening = row.runningBalance!;
      if (row.transactionDate! <= end) closing = row.runningBalance!;
      if (row.transactionDate! >= start && row.transactionDate! <= end) {
        count++;
        if (row.originalAmount.gt(0)) selectedCredit = selectedCredit.plus(row.originalAmount); else selectedDebit = selectedDebit.minus(row.originalAmount);
      }
    }
    attempts[index] = { ...item, sourcePeriodFrom: start, sourcePeriodTo: end, sourceOpeningBalance: opening,
      sourceClosingBalance: closing, sourceTotalCredit: selectedCredit, sourceTotalDebit: selectedDebit,
      sourceTotalTransaction: Number(count), importedTransactionCount: Number(count) };
    const statement = statements.find(row => row.id === item.statementUploadId);
    if (statement) { statement.periodFrom = start; statement.periodTo = end; }
    rowStats.set(item.statementUploadId, { statementId: item.statementUploadId, bankRows: count, finalizedRows: count,
      pendingRows: 0n, excludedRows: 0n, manualRows: 0n, outsidePeriodRows: 0n, credit: selectedCredit, debit: selectedDebit });
  }
  return { attempts, statements, rowStats };
}
