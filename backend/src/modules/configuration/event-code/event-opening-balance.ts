import { Prisma } from "@prisma/client";
import { prisma } from "../../../lib/prisma.js";

type Client = Prisma.TransactionClient | typeof prisma;

/** Both configuration and approval take these locks in the same order. */
export async function lockEventCodeRows(tx: Prisma.TransactionClient, ids: string[]) {
  const ordered = [...new Set(ids)].sort();
  if (!ordered.length) return;
  await tx.$queryRaw`SELECT event_code_id FROM arya_event_code WHERE event_code_id IN (${Prisma.join(ordered)}) ORDER BY event_code_id FOR UPDATE`;
}

export async function finalizedEventMovementExists(tx: Prisma.TransactionClient, eventCodeId: string, from: Date) {
  const bankMovement = await tx.bankTransaction.findFirst({
    where: {
      eventCodeId,
      status: "FINALIZED",
      reconciliationExcludedAt: null,
      transactionDate: { gte: from },
      statementUpload: { status: { not: "WITHDRAWN" } }
    },
    select: { id: true }
  });
  if (bankMovement) return true;
  return Boolean(await tx.memberEventCarryTransfer.findFirst({
    where: { effectiveDate: { gte: from }, OR: [
      { sourceStandardEventId: eventCodeId }, { destinationStandardEventId: eventCodeId },
      { sourceSubscription: { is: { eventCodeId } } },
      { destinationSubscription: { is: { eventCodeId } } },
      { sourceCampaign: { is: { eventCodeId } } },
      { destinationCampaign: { is: { eventCodeId } } }
    ] }, select: { id: true }
  }));
}

/** Caller holds Event Code row locks; rollback also rolls back this lock marker. */
export async function lockEventOpeningBalancesForInternalMovement(tx: Prisma.TransactionClient, ids: string[], effectiveDate: Date) {
  const ordered = [...new Set(ids)].sort();
  if (!ordered.length) return;
  await tx.$executeRaw`
    UPDATE arya_event_code SET opening_balance_locked_at = CURRENT_TIMESTAMP(3)
    WHERE event_code_id IN (${Prisma.join(ordered)})
      AND opening_balance IS NOT NULL AND opening_balance_date IS NOT NULL
      AND opening_balance_date <= ${effectiveDate} AND opening_balance_locked_at IS NULL`;
}

/** Called inside the approval transaction after the official transaction state is written. */
export async function lockUsedEventOpeningBalances(tx: Prisma.TransactionClient, ids: string[]) {
  const ordered = [...new Set(ids)].sort();
  if (!ordered.length) return;
  await tx.$executeRaw`
    UPDATE arya_event_code ec
    SET ec.opening_balance_locked_at = CURRENT_TIMESTAMP(3)
    WHERE ec.event_code_id IN (${Prisma.join(ordered)})
      AND ec.opening_balance IS NOT NULL
      AND ec.opening_balance_date IS NOT NULL
      AND ec.opening_balance_locked_at IS NULL
      AND EXISTS (
        SELECT 1 FROM arya_bank_transaction bt
        JOIN arya_bank_statement_upload bs ON bs.statement_upload_id = bt.statement_upload_id
        WHERE bt.event_code_id = ec.event_code_id
          AND bt.status = 'FINALIZED'
          AND bt.reconciliation_excluded_at IS NULL
          AND bs.status <> 'WITHDRAWN'
          AND bt.transaction_date >= ec.opening_balance_date
      )`;
}

export type EventFinancialBalance = {
  eventCodeId: string;
  status: "UNCONFIGURED" | "NOT_STARTED" | "PARTIAL_PERIOD" | "CONFIGURED";
  openingBalance: string | null;
  openingBalanceDate: string | null;
  periodOpening: string | null;
  income: string | null;
  expense: string | null;
  closingBalance: string | null;
};

/** Inclusive period; prior movements are counted once, from the configured opening date. */
export async function loadEventFinancialBalances(client: Pick<Client, "$queryRaw">, eventCodeIds: string[], periodFrom: Date, periodTo: Date): Promise<EventFinancialBalance[]> {
  if (periodFrom > periodTo) throw new Error("periodFrom must not be after periodTo");
  const ids = [...new Set(eventCodeIds)];
  if (!ids.length) return [];
  const rows = await client.$queryRaw<Array<{
    eventCodeId: string; openingBalance: Prisma.Decimal | null; openingBalanceDate: Date | null;
    beforeMovement: Prisma.Decimal; periodIncome: Prisma.Decimal; periodExpense: Prisma.Decimal;
  }>>`
    SELECT ec.event_code_id AS eventCodeId, ec.opening_balance AS openingBalance,
      ec.opening_balance_date AS openingBalanceDate,
      COALESCE(SUM(CASE WHEN bt.transaction_date < ${periodFrom} THEN bt.original_amount ELSE 0 END), 0) AS beforeMovement,
      COALESCE(SUM(CASE WHEN bt.transaction_date >= ${periodFrom} AND bt.original_amount > 0 THEN bt.original_amount ELSE 0 END), 0) AS periodIncome,
      COALESCE(SUM(CASE WHEN bt.transaction_date >= ${periodFrom} AND bt.original_amount < 0 THEN -bt.original_amount ELSE 0 END), 0) AS periodExpense
    FROM arya_event_code ec
    LEFT JOIN arya_bank_transaction bt ON bt.event_code_id = ec.event_code_id
      AND bt.status = 'FINALIZED' AND bt.reconciliation_excluded_at IS NULL
      AND bt.transaction_date >= ec.opening_balance_date AND bt.transaction_date <= ${periodTo}
      AND EXISTS (SELECT 1 FROM arya_bank_statement_upload bs
        WHERE bs.statement_upload_id = bt.statement_upload_id AND bs.status <> 'WITHDRAWN')
    WHERE ec.event_code_id IN (${Prisma.join(ids)})
    GROUP BY ec.event_code_id, ec.opening_balance, ec.opening_balance_date`;
  return rows.map(row => {
    const base = row.openingBalance;
    const date = row.openingBalanceDate;
    const common = { eventCodeId: row.eventCodeId, openingBalance: base?.toFixed(2) ?? null,
      openingBalanceDate: date?.toISOString().slice(0, 10) ?? null };
    if (!base || !date) return { ...common, status: "UNCONFIGURED", periodOpening: null, income: null, expense: null, closingBalance: null };
    if (date > periodTo) return { ...common, status: "NOT_STARTED", periodOpening: null, income: null, expense: null, closingBalance: null };
    const opening = base.plus(row.beforeMovement);
    const income = row.periodIncome;
    const expense = row.periodExpense;
    if (date > periodFrom) return { ...common, status: "PARTIAL_PERIOD", periodOpening: null,
      income: income.toFixed(2), expense: expense.toFixed(2), closingBalance: opening.plus(income).minus(expense).toFixed(2) };
    return { ...common, status: "CONFIGURED", periodOpening: opening.toFixed(2), income: income.toFixed(2),
      expense: expense.toFixed(2), closingBalance: opening.plus(income).minus(expense).toFixed(2) };
  });
}
