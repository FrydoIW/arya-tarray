import { Prisma } from "@prisma/client";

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

