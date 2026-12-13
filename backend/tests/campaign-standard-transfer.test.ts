import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

const url = process.env.ARYA_FINANCIAL_TEST_URL;
test("isolated Campaign overflow wallet to STANDARD transfer and reversal", { skip: !url }, async t => {
  const target = new URL(url!);
  assert.equal(target.protocol, "mysql:");
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.port, "33426");
  assert.match(target.pathname, /^\/arya_financial_test_\w+$/);
  process.env.DATABASE_URL = url;
  process.env.JWT_SECRET = randomUUID();
  const { prisma } = await import("../src/lib/prisma.js");
  t.after(() => prisma.$disconnect());
  const [identity] = await prisma.$queryRaw<Array<{ db: string; dir: string }>>`SELECT DATABASE() AS db, @@datadir AS dir`;
  assert.equal(identity.db, target.pathname.slice(1));
  assert.match(identity.dir, /[\\/]arya-csv-mysql-[^\\/]+[\\/]?$/);
  assert.equal(await prisma.user.count(), 0, "Use a freshly migrated isolated database.");

  const { currentBusinessDayValue } = await import("../src/lib/business-time.js");
  const today = currentBusinessDayValue();
  const date = new Date(today);
  const prior = new Date(date.getTime() - 86_400_000);
  const maker = await prisma.user.create({ data: { fullName: "Synthetic Maker", email: "campaign-maker@example.invalid", passwordHash: "unused" } });
  const checker = await prisma.user.create({ data: { fullName: "Synthetic Checker", email: "campaign-checker@example.invalid", passwordHash: "unused" } });
  const role = await prisma.role.create({ data: { roleCode: "CAMPAIGN_MAKER", roleName: "Campaign Maker" } });
  const menu = await prisma.menu.create({ data: { menuCode: "MEMBER_DATA", menuName: "Member Data", menuType: "PAGE" } });
  await prisma.roleMenu.create({ data: { roleId: role.id, menuId: menu.id } });
  await prisma.userRole.create({ data: { userId: maker.id, roleId: role.id } });
  const member = await prisma.member.create({ data: { memberCode: "CAMPAIGN-DONOR", memberName: "Synthetic Campaign Donor" } });
  const payer = await prisma.memberIdentity.create({ data: { memberId: member.id, accountName: member.memberName,
    normalizedName: "SYNTHETIC CAMPAIGN DONOR", identityKey: randomUUID(), verificationStatus: "VERIFIED" } });
  const bank = await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "Synthetic", accountNo: "0123456789",
    accountName: "Synthetic", openingBalance: "1000", openingBalanceDate: prior } });
  const campaignEvent = await prisma.eventCode.create({ data: { code: "019", eventType: "CAMPAIGN", eventName: "Synthetic Campaign",
    openingBalance: "0", openingBalanceDate: date, openingBalanceRemark: "Synthetic opening" } });
  const standard = await prisma.eventCode.create({ data: { code: "020", eventType: "STANDARD", eventName: "Synthetic Standard",
    openingBalance: "0", openingBalanceDate: date, openingBalanceRemark: "Synthetic opening" } });
  const campaign = await prisma.eventCampaign.create({ data: { eventCodeId: campaignEvent.id,
    campaignName: "Synthetic limited campaign", targetAmount: "60" } });
  const statement = await prisma.bankStatementUpload.create({ data: { bankAccountId: bank.id, fileName: "synthetic-campaign.csv",
    periodFrom: date, periodTo: date, totalTransaction: 1, totalCredit: "100", totalDebit: "0", status: "FINALIZED", uploadedById: maker.id } });
  const receipt = await prisma.bankTransaction.create({ data: { statementUploadId: statement.id, rowNo: 1,
    transactionDate: date, originalAmount: "100", transactionType: "CR", senderName: member.memberName,
    eventCodeId: campaignEvent.id, eventCampaignId: campaign.id, memberIdentityId: payer.id, status: "FINALIZED" } });
  const { synchronizeCampaignContribution, campaignWalletCents } = await import("../src/modules/member/campaign/member-campaign-wallet.service.js");
  const contribution = await prisma.$transaction(tx => synchronizeCampaignContribution(tx, receipt.id, maker.id));
  assert.deepEqual([contribution.state, contribution.applied, contribution.overflow], ["ALLOCATED", "60.00", "40.00"]);
  const wallet = () => prisma.$transaction(tx => campaignWalletCents(tx, member.id, campaign.id));
  assert.equal(await wallet(), 4000n);
  const { getFinancialIntegrityPreview } = await import("../src/modules/reconciliation/transaction-inquiry/financial-integrity.service.js");
  const bankClosing = async () => (await getFinancialIntegrityPreview({ periodMode: "DAY", date: today, page: 1, pageSize: 25 })).bank[0].calculatedClosing;
  assert.equal(await bankClosing(), "1100.00");
  const { createCampaignWalletTransfer, reverseCarryTransfer } = await import("../src/modules/member/time-based/member-carry-transfer.service.js");
  const request = { destinationStandardEventId: standard.id, amount: "30.00",
    reason: "Synthetic donor consent reference CAMPAIGN-STANDARD-001", idempotencyKey: randomUUID() };
  await assert.rejects(createCampaignWalletTransfer(member.id, campaign.id, { ...request, reason: "", idempotencyKey: randomUUID() }, maker.id), /reason/);
  await assert.rejects(createCampaignWalletTransfer(member.id, campaign.id, { ...request, amount: "41", idempotencyKey: randomUUID() }, maker.id), /cukup|enough/);
  await assert.rejects(createCampaignWalletTransfer(member.id, campaign.id, request, checker.id), /permission/);
  const created = await createCampaignWalletTransfer(member.id, campaign.id, request, maker.id);
  assert.deepEqual([created.transfer.sourceType, created.transfer.destinationType, created.transfer.reason,
    created.source.carryBefore, created.source.carryAfter, created.destination.type],
    ["CAMPAIGN", "STANDARD", request.reason, "40.00", "10.00", "STANDARD"]);
  assert.equal((await createCampaignWalletTransfer(member.id, campaign.id, request, maker.id)).transfer.transferId, created.transfer.transferId);
  assert.equal((await prisma.standardFundAllocation.findUniqueOrThrow({ where: { carryTransferId: created.transfer.transferId } })).amountDelta.toFixed(2), "30.00");
  assert.equal(await wallet(), 1000n);
  assert.equal(await bankClosing(), "1100.00");
  const reversal = { reason: "Synthetic donor reversal consent reference", idempotencyKey: randomUUID() };
  await assert.rejects(reverseCarryTransfer(member.id, created.transfer.transferId, reversal, checker.id), /permission/);
  const reversed = await reverseCarryTransfer(member.id, created.transfer.transferId, reversal, maker.id);
  assert.equal(reversed.restoringDestination.carryAfter, "40.00");
  assert.equal((await reverseCarryTransfer(member.id, created.transfer.transferId, reversal, maker.id)).reversal.transferId, reversed.reversal.transferId);
  assert.equal((await prisma.standardFundAllocation.findUniqueOrThrow({ where: { carryTransferId: reversed.reversal.transferId } })).amountDelta.toFixed(2), "-30.00");
  assert.equal(await wallet(), 4000n);
  assert.equal(await bankClosing(), "1100.00");
  assert.equal(await prisma.bankTransaction.count(), 1);
});
