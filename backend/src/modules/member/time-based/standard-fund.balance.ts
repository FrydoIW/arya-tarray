import { Prisma } from "@prisma/client";
import { loadEventFinancialBalances } from "../../configuration/event-code/event-opening-balance.js";

export async function standardFundAvailable(tx: Pick<Prisma.TransactionClient, "$queryRaw" | "standardFundAllocation">, eventCodeId: string, date: Date) {
  const [financial] = await loadEventFinancialBalances(tx, [eventCodeId], date, date);
  if (financial?.closingBalance == null) return null;
  const internal = await tx.standardFundAllocation.aggregate({ where: { eventCodeId, effectiveDate: { lte: date } },
    _sum: { amountDelta: true } });
  return new Prisma.Decimal(financial.closingBalance).plus(internal._sum.amountDelta ?? 0);
}
