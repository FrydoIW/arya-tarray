import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../src/lib/prisma.js";
import { createCarryTransfer, createFlexibleWalletTransfer, createItemSaleWalletTransfer, reverseCarryTransfer } from "../src/modules/member/time-based/member-carry-transfer.service.js";

const testUrl = process.env.ARYA_DONOR_WALLET_TEST_URL;
if (!testUrl || process.env.DATABASE_URL !== testUrl || !/^mysql:\/\/[^@]+@127\.0\.0\.1:33426\//.test(testUrl)) {
  throw new Error("Donor wallet integration test requires its exact isolated database on port 33426.");
}

test("unused carry moves between wallet categories and becomes STANDARD donation only when allocated", async () => {
  const user = await prisma.user.findFirst({ where: { status: "ACTIVE" }, select: { id: true } });
  assert.ok(user);
  const member = await prisma.member.create({ data: { memberCode: `TEST-${randomUUID().slice(0, 20)}`, memberName: "Wallet Test Donor" } });
  const openingDate = new Date("2026-01-01T00:00:00Z");
  const timeEvent = await prisma.eventCode.create({ data: {
    code: "901", eventName: "Test Time", eventType: "TIME_BASED", openingBalance: "0.00", openingBalanceDate: openingDate, openingBalanceRemark: "Isolated wallet test"
  } });
  const standardEvent = await prisma.eventCode.create({ data: {
    code: "902", eventName: "Test Standard", eventType: "STANDARD", openingBalance: "0.00", openingBalanceDate: openingDate, openingBalanceRemark: "Isolated wallet test"
  } });
  const itemEvent = await prisma.eventCode.create({ data: {
    code: "903", eventName: "Test Item", eventType: "ITEM_SALE", openingBalance: "0.00", openingBalanceDate: openingDate, openingBalanceRemark: "Isolated wallet test"
  } });
  const subscription = await prisma.memberEventSubscription.create({ data: { memberId: member.id, eventCodeId: timeEvent.id } });
  await prisma.memberEventBalanceLedger.create({ data: {
    subscriptionId: subscription.id, entryType: "PAYMENT", amountDelta: "250.00",
    effectiveDate: openingDate, postingSequence: 1n, createdById: user.id
  } });

  const toStandard = await createCarryTransfer(member.id, subscription.id, {
    destinationStandardWalletEventId: standardEvent.id, amount: "200.00", reason: "Test donor consent", idempotencyKey: randomUUID()
  }, user.id);
  const standard = await prisma.memberFlexibleWallet.findUniqueOrThrow({ where: { memberId_eventCodeId: { memberId: member.id, eventCodeId: standardEvent.id } } });
  assert.equal(standard.balance.toFixed(2), "200.00");
  assert.equal(await prisma.standardFundAllocation.count({ where: { memberId: member.id } }), 0);

  const toItem = await createFlexibleWalletTransfer(member.id, standard.id, {
    destinationItemSaleEventId: itemEvent.id, amount: "50.00", reason: "Shopping credit", idempotencyKey: randomUUID()
  }, user.id);
  const item = await prisma.memberFlexibleWallet.findUniqueOrThrow({ where: { memberId_eventCodeId: { memberId: member.id, eventCodeId: itemEvent.id } } });
  assert.equal(item.balance.toFixed(2), "50.00");

  await reverseCarryTransfer(member.id, toItem.transfer.transferId, {
    reason: "Undo unused shopping credit", idempotencyKey: randomUUID()
  }, user.id);
  assert.equal((await prisma.memberEventCarryTransfer.findUniqueOrThrow({ where: { id: toItem.transfer.transferId } })).status, "REVERSED");
  assert.equal((await prisma.memberFlexibleWallet.findUniqueOrThrow({ where: { id: item.id } })).balance.toFixed(2), "0.00");
  assert.equal((await prisma.memberFlexibleWallet.findUniqueOrThrow({ where: { id: standard.id } })).balance.toFixed(2), "200.00");

  const donated = await createFlexibleWalletTransfer(member.id, standard.id, {
    destinationStandardEventId: standardEvent.id, amount: "100.00", reason: "Allocate confirmed donation", idempotencyKey: randomUUID()
  }, user.id);
  assert.equal(donated.destination.type, "STANDARD");
  assert.equal((await prisma.memberFlexibleWallet.findUniqueOrThrow({ where: { id: standard.id } })).balance.toFixed(2), "100.00");
  const allocation = await prisma.standardFundAllocation.findUniqueOrThrow({ where: { carryTransferId: donated.transfer.transferId } });
  assert.equal(allocation.amountDelta.toFixed(2), "100.00");

  assert.equal(toStandard.transfer.sourceType, "TIME_BASED");
  assert.equal(toStandard.transfer.destinationType, "STANDARD");
  const carry = await prisma.memberEventBalanceLedger.aggregate({ where: { subscriptionId: subscription.id, entryStatus: "ACTIVE" }, _sum: { amountDelta: true } });
  assert.equal(carry._sum.amountDelta?.toFixed(2), "50.00");

  const bank = await prisma.bankAccount.create({ data: { bankCode: "TEST", bankName: "Wallet Test Bank",
    accountNo: randomUUID(), accountName: "Wallet Test" } });
  const statement = await prisma.bankStatementUpload.create({ data: { bankAccountId: bank.id,
    fileName: "isolated-wallet.csv", status: "FINALIZED", uploadedById: user.id } });
  const identity = await prisma.memberIdentity.create({ data: { memberId: member.id, accountName: member.memberName,
    normalizedName: "WALLET TEST DONOR", identityKey: randomUUID(), verificationStatus: "VERIFIED", createdById: user.id } });
  const receipt = await prisma.bankTransaction.create({ data: { statementUploadId: statement.id, rowNo: 1,
    transactionDate: openingDate, transactionType: "CR", originalAmount: "100007.00", eventCodeId: itemEvent.id,
    memberIdentityId: identity.id, status: "FINALIZED" } });
  const fund = await prisma.itemSaleFund.create({ data: { bankTransactionId: receipt.id, ownerMemberId: member.id,
    ownershipStatus: "ATTRIBUTED", originalAmount: "100007.00", allocatedSaleAmount: "100000.00",
    unallocatedAmount: "7.00", createdById: user.id, updatedById: user.id } });
  await prisma.itemSaleFundLedger.createMany({ data: [
    { fundId: fund.id, entryType: "SOURCE_RECEIPT", amountDelta: "100007.00", balanceAfter: "100007.00",
      idempotencyKey: randomUUID(), reason: "Isolated receipt", createdById: user.id },
    { fundId: fund.id, entryType: "SALE_ALLOCATION", amountDelta: "-100000.00", balanceAfter: "7.00",
      idempotencyKey: randomUUID(), reason: "Isolated sale", createdById: user.id }
  ] });
  const excess = await createItemSaleWalletTransfer(member.id, fund.id, {
    destinationStandardWalletEventId: standardEvent.id, amount: "7.00", reason: "Move receipt excess", idempotencyKey: randomUUID()
  }, user.id);
  assert.equal((await prisma.itemSaleFund.findUniqueOrThrow({ where: { id: fund.id } })).transferredAmount.toFixed(2), "7.00");
  assert.equal((await prisma.memberFlexibleWallet.findUniqueOrThrow({ where: { id: standard.id } })).balance.toFixed(2), "107.00");
  await reverseCarryTransfer(member.id, excess.transfer.transferId, {
    reason: "Restore unused receipt excess", idempotencyKey: randomUUID()
  }, user.id);
  assert.equal((await prisma.itemSaleFund.findUniqueOrThrow({ where: { id: fund.id } })).unallocatedAmount.toFixed(2), "7.00");
  assert.equal((await prisma.memberFlexibleWallet.findUniqueOrThrow({ where: { id: standard.id } })).balance.toFixed(2), "100.00");
  await prisma.$disconnect();
});
