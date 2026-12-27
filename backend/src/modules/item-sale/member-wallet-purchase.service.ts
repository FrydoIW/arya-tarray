import { currentBusinessDayValue } from "../../lib/business-time.js";
import { HttpError } from "../../lib/http.js";
import { prisma } from "../../lib/prisma.js";
import { memberTransaction } from "../member/member-identity/member-transaction.js";
import { lockEventCodeRows } from "../configuration/event-code/event-code-lock.js";
import { forwardCarryTransferRecord } from "../member/time-based/member-carry-transfer.service.js";

const day = () => new Date(`${currentBusinessDayValue()}T00:00:00.000Z`);

export async function buyItemWithWallet(input: { memberId: string; itemId: string; quantity: number;
  sourceSubscriptionId?: string; sourceCampaignId?: string; sourceItemSaleFundId?: string; sourceFlexibleWalletId?: string;
  reason: string; idempotencyKey: string; userId: string }) {
  const reason = input.reason.trim();
  if (reason.length < 3) throw new HttpError(400, "Purchase reason must have at least 3 characters.");
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 1) throw new HttpError(400, "Quantity must be positive.");
  return memberTransaction(async tx => {
    const existing = await tx.itemSalePurchase.findUnique({ where: { walletPurchaseKey: input.idempotencyKey } });
    if (existing) {
      if (existing.buyerMemberId !== input.memberId || existing.eventCodeChildId !== input.itemId
        || existing.quantity !== input.quantity)
        throw new HttpError(409, "Idempotency key belongs to another purchase.");
      return existing;
    }
    const [member, item] = await Promise.all([
      tx.member.findUnique({ where: { id: input.memberId }, select: { activeFlag: true } }),
      tx.eventCodeChild.findUnique({ where: { id: input.itemId }, include: {
        eventCode: { select: { id: true, eventType: true, activeFlag: true } }, itemSaleConfig: true
      } })
    ]);
    if (!member?.activeFlag) throw new HttpError(409, "Donor must be active.");
    if (!item?.activeFlag || !item.eventCode.activeFlag || item.eventCode.eventType !== "ITEM_SALE" || !item.itemSaleConfig)
      throw new HttpError(409, "Choose an active configured Item Sale product.");
    await lockEventCodeRows(tx, [item.eventCodeId]);
    await tx.$queryRaw`SELECT event_code_child_id FROM arya_item_sale_config WHERE event_code_child_id = ${item.id} FOR UPDATE`;
    const config = await tx.itemSaleConfig.findUniqueOrThrow({ where: { eventCodeChildId: item.id } });
    const total = config.unitPrice.mul(input.quantity);
    if (total.lessThanOrEqualTo(0)) throw new HttpError(409, "Item Sale purchase total must be positive.");
    if (config.stockOnHand < input.quantity) throw new HttpError(409, "Item Sale stock is insufficient.");
    // One-step purchase: an explicit carry source funds the Item Sale wallet inside
    // this same transaction before the purchase debits it. Without a source the
    // existing parked shopping credit is used.
    if (input.sourceSubscriptionId || input.sourceCampaignId || input.sourceItemSaleFundId || input.sourceFlexibleWalletId) {
      await forwardCarryTransferRecord(tx, { memberId: input.memberId,
        sourceSubscriptionId: input.sourceSubscriptionId, sourceCampaignId: input.sourceCampaignId,
        sourceItemSaleFundId: input.sourceItemSaleFundId, sourceFlexibleWalletId: input.sourceFlexibleWalletId,
        destinationItemSaleEventId: item.eventCodeId, amount: total.toFixed(2), reason,
        idempotencyKey: `WALLET_PURCHASE_FUND:${input.idempotencyKey}`, userId: input.userId });
    }
    const wallet = await tx.memberFlexibleWallet.findUnique({ where: {
      memberId_eventCodeId: { memberId: input.memberId, eventCodeId: item.eventCodeId }
    } });
    if (!wallet || wallet.walletType !== "ITEM_SALE") throw new HttpError(409, "Move carry into this Item Sale wallet first.");
    await tx.$queryRaw`SELECT member_flexible_wallet_id FROM arya_member_flexible_wallet WHERE member_flexible_wallet_id = ${wallet.id} FOR UPDATE`;
    const lockedWallet = await tx.memberFlexibleWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    if (lockedWallet.balance.lessThan(total))
      throw new HttpError(409, "Item Sale shopping credit is insufficient.");
    const purchase = await tx.itemSalePurchase.create({ data: {
      walletPurchaseKey: input.idempotencyKey, eventCodeId: item.eventCodeId, eventCodeChildId: item.id,
      buyerMemberId: input.memberId, quantity: input.quantity, unitPriceSnapshot: config.unitPrice,
      totalAmount: total, paymentAmountSnapshot: "0.00", walletAppliedAmount: total,
      status: "CONFIRMED", resolutionReason: reason, confirmedAt: new Date(), confirmedById: input.userId,
      createdById: input.userId, updatedById: input.userId
    } });
    const stock = await tx.itemSaleConfig.updateMany({ where: { eventCodeChildId: item.id,
      version: config.version, stockOnHand: { gte: input.quantity } }, data: {
      stockOnHand: { decrement: input.quantity }, version: { increment: 1 }, updatedById: input.userId
    } });
    if (stock.count !== 1) throw new HttpError(409, "Item Sale stock changed; reload and retry.");
    const balance = lockedWallet.balance.minus(total);
    await tx.memberFlexibleWalletEntry.create({ data: { walletId: wallet.id, purchaseId: purchase.id,
      entryType: "PURCHASE_USE", amountDelta: total.negated(), balanceAfter: balance,
      idempotencyKey: `WALLET_PURCHASE_USE:${purchase.id}`, effectiveDate: day(), reason, createdById: input.userId } });
    await tx.memberFlexibleWallet.update({ where: { id: wallet.id }, data: { balance } });
    await tx.itemSaleInventoryMovement.create({ data: { eventCodeChildId: item.id, purchaseId: purchase.id,
      movementType: "SALE", quantityDelta: -input.quantity, stockBefore: config.stockOnHand,
      stockAfter: config.stockOnHand - input.quantity, sourceReference: `WALLET:${purchase.id}`,
      idempotencyKey: `WALLET_PURCHASE_STOCK:${purchase.id}`, reason, createdById: input.userId } });
    await tx.itemSaleAudit.create({ data: { entityType: "PURCHASE", entityId: purchase.id,
      action: "WALLET_PURCHASE_CONFIRMED", afterData: { amount: total.toFixed(2), quantity: input.quantity,
        walletId: wallet.id, itemId: item.id,
        fundingSource: input.sourceSubscriptionId ?? input.sourceCampaignId ?? input.sourceItemSaleFundId ?? input.sourceFlexibleWalletId ?? null },
        reason, actionById: input.userId } });
    return purchase;
  });
}

export async function reverseWalletPurchase(input: { memberId: string; purchaseId: string; reason: string; userId: string }) {
  const reason = input.reason.trim();
  if (reason.length < 3) throw new HttpError(400, "Reversal reason must have at least 3 characters.");
  return memberTransaction(async tx => {
    const purchase = await tx.itemSalePurchase.findUnique({ where: { id: input.purchaseId } });
    if (!purchase || purchase.buyerMemberId !== input.memberId || !purchase.walletPurchaseKey)
      throw new HttpError(404, "Wallet purchase not found for this donor.");
    if (purchase.status === "REVERSED") return purchase;
    if (purchase.status !== "CONFIRMED") throw new HttpError(409, "Only a confirmed wallet purchase can be reversed.");
    await lockEventCodeRows(tx, [purchase.eventCodeId]);
    const wallet = await tx.memberFlexibleWallet.findUniqueOrThrow({ where: {
      memberId_eventCodeId: { memberId: input.memberId, eventCodeId: purchase.eventCodeId }
    } });
    await tx.$queryRaw`SELECT member_flexible_wallet_id FROM arya_member_flexible_wallet WHERE member_flexible_wallet_id = ${wallet.id} FOR UPDATE`;
    await tx.$queryRaw`SELECT event_code_child_id FROM arya_item_sale_config WHERE event_code_child_id = ${purchase.eventCodeChildId} FOR UPDATE`;
    const [lockedWallet, config, useEntry, sale] = await Promise.all([
      tx.memberFlexibleWallet.findUniqueOrThrow({ where: { id: wallet.id } }),
      tx.itemSaleConfig.findUniqueOrThrow({ where: { eventCodeChildId: purchase.eventCodeChildId } }),
      tx.memberFlexibleWalletEntry.findFirst({ where: { purchaseId: purchase.id, entryType: "PURCHASE_USE" } }),
      tx.itemSaleInventoryMovement.findFirst({ where: { purchaseId: purchase.id, movementType: "SALE" } })
    ]);
    if (!useEntry || !sale || !useEntry.amountDelta.equals(purchase.totalAmount.negated())
      || sale.quantityDelta !== -purchase.quantity) throw new HttpError(409, "Wallet purchase evidence is incomplete.");
    const balance = lockedWallet.balance.plus(purchase.totalAmount);
    await tx.memberFlexibleWalletEntry.create({ data: { walletId: wallet.id, purchaseId: purchase.id,
      entryType: "PURCHASE_RELEASE", amountDelta: purchase.totalAmount, balanceAfter: balance,
      reversalOfEntryId: useEntry.id, idempotencyKey: `WALLET_PURCHASE_RELEASE:${purchase.id}`,
      effectiveDate: day(), reason, createdById: input.userId } });
    await tx.memberFlexibleWallet.update({ where: { id: wallet.id }, data: { balance } });
    await tx.itemSaleInventoryMovement.create({ data: { eventCodeChildId: purchase.eventCodeChildId,
      purchaseId: purchase.id, movementType: "SALE_REVERSAL", quantityDelta: purchase.quantity,
      stockBefore: config.stockOnHand, stockAfter: config.stockOnHand + purchase.quantity,
      sourceReference: `WALLET:${purchase.id}`, idempotencyKey: `WALLET_PURCHASE_STOCK_REVERSE:${purchase.id}`,
      reversalOfMovementId: sale.id, reason, createdById: input.userId } });
    await tx.itemSaleConfig.update({ where: { eventCodeChildId: purchase.eventCodeChildId }, data: {
      stockOnHand: { increment: purchase.quantity }, version: { increment: 1 }, updatedById: input.userId
    } });
    const reversed = await tx.itemSalePurchase.update({ where: { id: purchase.id }, data: {
      status: "REVERSED", reversedAt: new Date(), reversedById: input.userId,
      walletAppliedAmount: "0.00", resolutionReason: reason, version: { increment: 1 }, updatedById: input.userId
    } });
    await tx.itemSaleAudit.create({ data: { entityType: "PURCHASE", entityId: purchase.id,
      action: "WALLET_PURCHASE_REVERSED", beforeData: { amount: purchase.totalAmount.toFixed(2) },
      afterData: { amount: "0.00" }, reason, actionById: input.userId } });
    return reversed;
  });
}
