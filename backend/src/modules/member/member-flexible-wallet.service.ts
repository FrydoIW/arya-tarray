import { Prisma } from "@prisma/client";
import { HttpError } from "../../lib/http.js";

type Tx = Prisma.TransactionClient;

export async function ensureFlexibleWallet(tx: Tx, memberId: string, eventCodeId: string) {
  const event = await tx.eventCode.findUnique({ where: { id: eventCodeId },
    select: { id: true, eventType: true, activeFlag: true } });
  if (!event || !event.activeFlag || !["STANDARD", "ITEM_SALE"].includes(event.eventType))
    throw new HttpError(409, "Destination must be an active STANDARD or ITEM_SALE Event Code.");
  return tx.memberFlexibleWallet.upsert({ where: { memberId_eventCodeId: { memberId, eventCodeId } },
    create: { memberId, eventCodeId, walletType: event.eventType }, update: {} });
}

export async function postFlexibleWallet(tx: Tx, input: {
  walletId: string; memberId: string; transferId: string; amount: Prisma.Decimal;
  direction: "OUT" | "IN"; reason: string; userId: string; effectiveDate: Date;
  reversesTransferId?: string;
}) {
  const rows = await tx.$queryRaw<Array<{ member_flexible_wallet_id: string }>>`
    SELECT member_flexible_wallet_id FROM arya_member_flexible_wallet
    WHERE member_flexible_wallet_id = ${input.walletId} FOR UPDATE`;
  if (!rows.length) throw new HttpError(404, "Donor wallet not found.");
  const wallet = await tx.memberFlexibleWallet.findUniqueOrThrow({ where: { id: input.walletId } });
  if (wallet.memberId !== input.memberId) throw new HttpError(409, "Wallet belongs to another donor.");
  const outgoing = input.direction === "OUT";
  const prior = input.reversesTransferId ? await tx.memberFlexibleWalletEntry.findFirst({ where: {
    walletId: wallet.id, carryTransferId: input.reversesTransferId,
    entryType: outgoing ? "TRANSFER_IN" : "TRANSFER_OUT"
  } }) : null;
  if (input.reversesTransferId && (!prior || !prior.amountDelta.abs().equals(input.amount)))
    throw new HttpError(409, "Original wallet transfer evidence is incomplete.");
  const balance = outgoing ? wallet.balance.minus(input.amount) : wallet.balance.plus(input.amount);
  if (balance.lessThan(0)) throw new HttpError(409, "Donor wallet has insufficient unused balance.");
  const entry = await tx.memberFlexibleWalletEntry.create({ data: {
    walletId: wallet.id, carryTransferId: input.transferId,
    entryType: outgoing ? "TRANSFER_OUT" : "TRANSFER_IN",
    amountDelta: outgoing ? input.amount.negated() : input.amount, balanceAfter: balance,
    reversalOfEntryId: prior?.id ?? null, idempotencyKey: `FLEXIBLE_WALLET_TRANSFER:${input.transferId}:${wallet.id}`,
    effectiveDate: input.effectiveDate, reason: input.reason, createdById: input.userId
  } });
  await tx.memberFlexibleWallet.update({ where: { id: wallet.id }, data: { balance } });
  return { entry, before: wallet.balance, after: balance };
}

export async function flexibleWalletSnapshot(tx: Tx, walletId: string, transferId: string) {
  const entry = await tx.memberFlexibleWalletEntry.findFirst({ where: { walletId, carryTransferId: transferId },
    select: { amountDelta: true, balanceAfter: true } });
  if (!entry) throw new HttpError(409, "Wallet transfer evidence is incomplete.");
  const wallet = await tx.memberFlexibleWallet.findUniqueOrThrow({ where: { id: walletId },
    select: { walletType: true } });
  return { type: wallet.walletType as "STANDARD" | "ITEM_SALE", walletId,
    carryBefore: entry.balanceAfter.minus(entry.amountDelta).toFixed(2), carryAfter: entry.balanceAfter.toFixed(2) };
}
