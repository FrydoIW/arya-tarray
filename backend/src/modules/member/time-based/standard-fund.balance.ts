import { Prisma } from "@prisma/client";

export async function standardFundAvailable(tx: Pick<Prisma.TransactionClient, "$queryRaw">, eventCodeId: string, date: Date) {
  const [row] = await tx.$queryRaw<Array<{ amount: Prisma.Decimal }>>`
    SELECT COALESCE((SELECT SUM(bt.original_amount) FROM arya_bank_transaction bt
      JOIN arya_bank_statement_upload bs ON bs.statement_upload_id = bt.statement_upload_id
      WHERE bt.event_code_id = ${eventCodeId} AND bt.status = 'FINALIZED'
        AND bt.reconciliation_excluded_at IS NULL AND bt.transaction_date <= ${date}
        AND bs.status <> 'WITHDRAWN'), 0)
      + COALESCE((SELECT SUM(sfa.amount_delta) FROM arya_standard_fund_allocation sfa
        WHERE sfa.event_code_id = ${eventCodeId} AND sfa.effective_date <= ${date}), 0) AS amount`;
  return row?.amount ?? new Prisma.Decimal(0);
}
