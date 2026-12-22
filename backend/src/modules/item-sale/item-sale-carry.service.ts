import { Prisma } from "@prisma/client";
import { HttpError } from "../../lib/http.js";

type Tx = Prisma.TransactionClient;

/** Move a verified buyer's unused item-sale liability without changing bank or sale evidence. */
export async function postItemSaleCarry(tx: Tx, input: {
  fundId: string; memberId: string; transferId: string; amount: Prisma.Decimal;
  direction: "OUT" | "IN"; reason: string; userId: string; effectiveDate: Date;
  reversesTransferId?: string;
}) {
  const rows = await tx.$queryRaw<Array<{ item_sale_fund_id: string }>>`
    SELECT item_sale_fund_id FROM arya_item_sale_fund WHERE item_sale_fund_id = ${input.fundId} FOR UPDATE`;
  if (!rows.length) throw new HttpError(404, "Item Sale wallet source was not found.");
  const fund = await tx.itemSaleFund.findUniqueOrThrow({ where: { id: input.fundId } });
  if (fund.ownerMemberId !== input.memberId || fund.ownershipStatus !== "ATTRIBUTED" || fund.status === "REVERSED")
    throw new HttpError(409, "Item Sale wallet must belong to this verified donor.");
  if (!input.amount.greaterThan(0)) throw new HttpError(400, "Transfer amount must be positive.");
  const outgoing = input.direction === "OUT";
  const prior = input.reversesTransferId ? await tx.itemSaleFundLedger.findFirst({
    where: { carryTransferId: input.reversesTransferId, fundId: fund.id, entryType: "CARRY_TRANSFER_OUT" }
  }) : null;
  if (!outgoing && (!prior || !prior.amountDelta.equals(input.amount.negated())))
    throw new HttpError(409, "Original Item Sale transfer evidence is incomplete.");
  const unallocated = outgoing ? fund.unallocatedAmount.minus(input.amount) : fund.unallocatedAmount.plus(input.amount);
  const transferred = outgoing ? fund.transferredAmount.plus(input.amount) : fund.transferredAmount.minus(input.amount);
  if (unallocated.lessThan(0) || transferred.lessThan(0))
    throw new HttpError(409, "Item Sale wallet has insufficient available balance.");
  const entry = await tx.itemSaleFundLedger.create({ data: {
    fundId: fund.id, carryTransferId: input.transferId,
    postingOwnerMemberId: input.memberId, postingOwnershipStatus: "ATTRIBUTED",
    economicEffectiveDate: input.effectiveDate, entryType: outgoing ? "CARRY_TRANSFER_OUT" : "CARRY_TRANSFER_IN",
    amountDelta: outgoing ? input.amount.negated() : input.amount, balanceAfter: unallocated,
    reversalOfEntryId: prior?.id ?? null,
    idempotencyKey: `ITEM_SALE_CARRY:${input.transferId}`, reason: input.reason, createdById: input.userId
  } });
  await tx.itemSaleFund.update({ where: { id: fund.id }, data: {
    unallocatedAmount: unallocated, transferredAmount: transferred,
    status: unallocated.equals(0) ? "SETTLED" : "OPEN", version: { increment: 1 }, updatedById: input.userId
  } });
  return { entry, before: fund.unallocatedAmount, after: unallocated };
}

export async function itemSaleCarrySnapshot(tx: Tx, fundId: string, transferId: string) {
  const entry = await tx.itemSaleFundLedger.findFirst({
    where: { fundId, carryTransferId: transferId, entryType: { in: ["CARRY_TRANSFER_OUT", "CARRY_TRANSFER_IN"] } },
    select: { amountDelta: true, balanceAfter: true }
  });
  if (!entry) throw new HttpError(409, "Item Sale transfer evidence is incomplete.");
  return { type: "ITEM_SALE" as const, fundId,
    carryBefore: entry.balanceAfter.minus(entry.amountDelta).toFixed(2), carryAfter: entry.balanceAfter.toFixed(2) };
}
