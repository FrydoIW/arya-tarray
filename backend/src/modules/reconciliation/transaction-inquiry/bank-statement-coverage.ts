import { clipStatementEvidence, type BoundaryRow } from "./statement-boundary-evidence.js";
import { Prisma } from "@prisma/client";

const zero = new Prisma.Decimal(0);
const day = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;

export type StatementEvidence = {
  statementUploadId: string | null;
  sourcePeriodFrom: Date | null;
  sourcePeriodTo: Date | null;
  sourceOpeningBalance: Prisma.Decimal | null;
  sourceClosingBalance: Prisma.Decimal | null;
  sourceTotalTransaction: number;
  sourceTotalCredit: Prisma.Decimal;
  sourceTotalDebit: Prisma.Decimal;
  importedTransactionCount: number;
  duplicateTransactionCount: number;
  sourceCurrencyCode: string | null;
};

export type StatementCoverageRow = {
  statementId: string;
  bankRows: bigint;
  finalizedRows: bigint;
  pendingRows: bigint;
  excludedRows: bigint;
  manualRows: bigint;
  outsidePeriodRows: bigint;
  credit: Prisma.Decimal;
  debit: Prisma.Decimal;
};

export type StatementPeriod = { id: string; periodFrom: Date | null; periodTo: Date | null; status: string; correctionProposals: { id: string }[] };

/** A dated comparison for the latest complete statement inside a wider report period. */
export function latestAvailableStatement(input: {
  from: Date; to: Date; currencyCode: string;
  attempts: StatementEvidence[]; statements: StatementPeriod[];
  rowStats: Map<string, StatementCoverageRow>;
}) {
  const statementById = new Map(input.statements.map(row => [row.id, row]));
  const candidates = input.attempts.filter(item => {
    const statement = item.statementUploadId ? statementById.get(item.statementUploadId) : null;
    return statement?.status === "FINALIZED" && item.sourceCurrencyCode === input.currencyCode
      && item.sourcePeriodFrom != null && item.sourcePeriodTo != null
      && item.sourcePeriodFrom >= input.from && item.sourcePeriodTo <= input.to
      && day(statement.periodFrom) === day(item.sourcePeriodFrom)
      && day(statement.periodTo) === day(item.sourcePeriodTo)
      && item.sourceOpeningBalance != null && item.sourceClosingBalance != null
      && item.sourceOpeningBalance.plus(item.sourceTotalCredit).minus(item.sourceTotalDebit).equals(item.sourceClosingBalance);
  }).sort((a, b) => b.sourcePeriodTo!.getTime() - a.sourcePeriodTo!.getTime());
  const latest = candidates[0];
  if (!latest || candidates[1]?.sourcePeriodTo?.getTime() === latest.sourcePeriodTo!.getTime()) return null;
  const rows = input.rowStats.get(latest.statementUploadId!);
  const rowsComplete = rows && rows.bankRows === BigInt(latest.sourceTotalTransaction)
    && rows.finalizedRows === rows.bankRows && rows.pendingRows === 0n && rows.excludedRows === 0n
    && rows.manualRows === 0n && rows.outsidePeriodRows === 0n
    && latest.importedTransactionCount === latest.sourceTotalTransaction && latest.duplicateTransactionCount === 0;
  const calculated = rowsComplete ? latest.sourceOpeningBalance!.plus(rows.credit).minus(rows.debit) : null;
  return {
    from: day(latest.sourcePeriodFrom), to: day(latest.sourcePeriodTo),
    calculatedClosing: calculated?.toFixed(2) ?? null,
    statementClosing: latest.sourceClosingBalance!.toFixed(2),
    difference: calculated?.minus(latest.sourceClosingBalance!)?.toFixed(2) ?? null
  };
}

export function verifyStatementCoverage(input: {
  from: Date;
  to: Date;
  currencyCode: string;
  calculatedOpening: Prisma.Decimal | null;
  attempts: StatementEvidence[];
  statements: StatementPeriod[];
  rowStats: Map<string, StatementCoverageRow>;
  boundaryRows?: BoundaryRow[];
}) {
  const { from, to } = input;
  const { attempts, statements, rowStats } = clipStatementEvidence(input);
  if (attempts.length === 0) return { coveredRowCount: 0, complete: false, actualClosing: null, reason: "No independent statement footer evidence covers this period." };
  const ordered = [...attempts].sort((a, b) => (a.sourcePeriodFrom?.getTime() ?? 0) - (b.sourcePeriodFrom?.getTime() ?? 0));
  const statementById = new Map(statements.map(row => [row.id, row]));
  // Preserve an independently valid footer at the exact report cutoff even if
  // reconciliation with the configured opening or imported rows fails.
  const closingEvidence = ordered.filter(item => {
    const statement = item.statementUploadId ? statementById.get(item.statementUploadId) : null;
    return statement && item.sourceCurrencyCode === input.currencyCode
      && item.sourcePeriodFrom != null && item.sourcePeriodTo != null
      && item.sourcePeriodFrom <= item.sourcePeriodTo && item.sourcePeriodTo.getTime() === to.getTime()
      && day(statement.periodFrom) === day(item.sourcePeriodFrom)
      && day(statement.periodTo) === day(item.sourcePeriodTo)
      && (statement.status === "FINALIZED" || (statement.status === "CHECK" && statement.correctionProposals.length === 1))
      && item.sourceOpeningBalance != null && item.sourceClosingBalance != null
      && item.sourceOpeningBalance.plus(item.sourceTotalCredit).minus(item.sourceTotalDebit).equals(item.sourceClosingBalance);
  });
  const observedClosing = closingEvidence.length === 1 ? closingEvidence[0].sourceClosingBalance : null;
  let nextDate = from.getTime();
  let previousClosing = input.calculatedOpening;
  let actualClosing: Prisma.Decimal | null = null;
  let reason: string | null = null;
  for (const item of ordered) {
    const start = item.sourcePeriodFrom?.getTime();
    const end = item.sourcePeriodTo?.getTime();
    if (start == null || end == null || start > end || start !== nextDate) {
      reason = start == null || end == null ? "Statement period is missing."
        : start < nextDate ? "Statement periods overlap or begin before the report boundary."
        : "Statement evidence has a missing date or begins after the report boundary.";
      break;
    }
    if (end > to.getTime()) { reason = "A statement extends past the report boundary; an independent boundary balance is required."; break; }
    const statement = item.statementUploadId ? statementById.get(item.statementUploadId) : null;
    if (!statement || (statement.status !== "FINALIZED" && !(statement.status === "CHECK" && statement.correctionProposals.length === 1)) || day(statement.periodFrom) !== day(item.sourcePeriodFrom)
      || day(statement.periodTo) !== day(item.sourcePeriodTo)) {
      reason = "A statement is missing, pending, withdrawn, or has different stored period dates.";
      break;
    }
    const rows = rowStats.get(statement.id) ?? emptyStatementRowStats(statement.id);
    if (item.sourceTotalTransaction !== item.importedTransactionCount || item.duplicateTransactionCount !== 0
      || rows.bankRows !== BigInt(item.sourceTotalTransaction) || rows.finalizedRows !== rows.bankRows
      || rows.pendingRows !== 0n || rows.excludedRows !== 0n || rows.manualRows !== 0n || rows.outsidePeriodRows !== 0n
      || !rows.credit.equals(item.sourceTotalCredit) || !rows.debit.equals(item.sourceTotalDebit)) {
      reason = "Statement row count, finalized status, bank totals, or duplicate/exclusion evidence is incomplete.";
      break;
    }
    if (item.sourceCurrencyCode !== input.currencyCode || item.sourceOpeningBalance == null || item.sourceClosingBalance == null
      || previousClosing == null || !item.sourceOpeningBalance.equals(previousClosing)
      || !item.sourceOpeningBalance.plus(item.sourceTotalCredit).minus(item.sourceTotalDebit).equals(item.sourceClosingBalance)) {
      reason = "Currency, opening/closing chain, or independent footer arithmetic does not match.";
      break;
    }
    actualClosing = item.sourceClosingBalance;
    previousClosing = item.sourceClosingBalance;
    nextDate = end + 86_400_000;
  }
  if (!reason && nextDate !== to.getTime() + 86_400_000) reason = "Statement evidence does not cover the full report period.";
  if (!reason && attempts.length !== statements.length) reason = "A statement lacks independent footer evidence.";
  return { coveredRowCount: attempts.reduce((sum, row) => sum + row.sourceTotalTransaction, 0), complete: reason == null, actualClosing: reason == null ? actualClosing : observedClosing, reason };
}

export const emptyStatementRowStats = (statementId: string): StatementCoverageRow => ({
  statementId, bankRows: 0n, finalizedRows: 0n, pendingRows: 0n, excludedRows: 0n,
  manualRows: 0n, outsidePeriodRows: 0n, credit: zero, debit: zero
});
