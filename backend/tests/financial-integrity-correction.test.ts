import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { test } from "node:test";
import { STATEMENT_UPLOAD_APPROVAL_MENU_CODE, SIGN_APPROVAL_MENU_CODE } from "../src/constants/approval.js";

const url = process.env.ARYA_FINANCIAL_TEST_URL;
test("isolated MySQL: approval, transfer, correction rollback, reversal and races", { skip: !url }, async t => {
  const target = new URL(url!);
  assert.equal(target.protocol, "mysql:");
  assert.equal(target.hostname, "127.0.0.1");
  assert.ok(target.port && target.port !== "3306");
  assert.match(target.pathname, /^\/arya_financial_test_\w+$/);
  process.env.DATABASE_URL = url;
  process.env.JWT_SECRET = randomUUID();
  const { prisma } = await import("../src/lib/prisma.js");
  t.after(() => prisma.$disconnect());
  const [identity] = await prisma.$queryRaw<Array<{ currentDb: string; dataDir: string }>>`SELECT DATABASE() AS currentDb, @@datadir AS dataDir`;
  assert.equal(identity.currentDb, target.pathname.slice(1));
  assert.match(identity.dataDir, /[\\/]arya-csv-mysql-[^\\/]+[\\/]?$/);
  assert.equal(await prisma.user.count(), 0);

  const maker = await prisma.user.create({ data: { fullName: "Synthetic Maker", email: "finance-maker@example.invalid", passwordHash: "unused" } });
  const checker = await prisma.user.create({ data: { fullName: "Synthetic Checker", email: "finance-checker@example.invalid", passwordHash: "unused" } });
  const other = await prisma.user.create({ data: { fullName: "Synthetic Other", email: "finance-other@example.invalid", passwordHash: "unused" } });
  const member = await prisma.member.create({ data: { memberCode: "SYN-CITRA", memberName: "Synthetic Citra" } });
  const bank = await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "Synthetic BCA", accountNo: "0123456789",
    accountName: "SYNTHETIC FINANCIAL TEST", openingBalance: "1000000.00", openingBalanceDate: new Date("2025-12-31T00:00:00Z") } });
  const uploadMenu = await prisma.menu.create({ data: { menuCode: STATEMENT_UPLOAD_APPROVAL_MENU_CODE, menuName: "Upload", menuType: "PAGE" } });
  const signMenu = await prisma.menu.create({ data: { menuCode: SIGN_APPROVAL_MENU_CODE, menuName: "Sign", menuType: "PAGE" } });
  const makerRole = await prisma.role.create({ data: { roleCode: "FIN_MAKER", roleName: "Maker" } });
  const checkerRole = await prisma.role.create({ data: { roleCode: "FIN_CHECKER", roleName: "Checker" } });
  await prisma.userRole.createMany({ data: [{ userId: maker.id, roleId: makerRole.id }, { userId: checker.id, roleId: checkerRole.id }] });
  await prisma.roleMenu.createMany({ data: [{ roleId: makerRole.id, menuId: uploadMenu.id }, { roleId: checkerRole.id, menuId: signMenu.id }] });
  await prisma.approvalConfig.create({ data: { menuId: uploadMenu.id, approvers: { create: { approverUserId: checker.id } } } });
  const timeEvent = await prisma.eventCode.create({ data: { code: "017", eventName: "Synthetic Time", eventType: "TIME_BASED",
    openingBalance: "500000.00", openingBalanceDate: new Date("2026-01-01T00:00:00Z"), openingBalanceRemark: "Synthetic allocated opening" } });
  const campaignEvent = await prisma.eventCode.create({ data: { code: "019", eventName: "Synthetic Campaign", eventType: "CAMPAIGN",
    openingBalance: "0.00", openingBalanceDate: new Date("2026-01-01T00:00:00Z"), openingBalanceRemark: "Synthetic opening" } });
  const standard = await prisma.eventCode.create({ data: { code: "020", eventName: "Synthetic Standard", eventType: "STANDARD",
    openingBalance: "0.00", openingBalanceDate: new Date("2026-01-01T00:00:00Z"), openingBalanceRemark: "Synthetic opening" } });
  const child = await prisma.eventCodeChild.create({ data: { eventCodeId: timeEvent.id, childCode: "UNIT", childName: "Synthetic Unit",
    capacity: 5, unitAmount: "100000.00", durationMonths: 1 } });
  const campaign = await prisma.eventCampaign.create({ data: { eventCodeId: campaignEvent.id,
    campaignName: "Synthetic Campaign", targetAmount: "1000000.00" } });
  const bytes = readFileSync(new URL("./fixtures/financial-integrity-nine-rows.csv", import.meta.url));
  const file: Express.Multer.File = { originalname: "financial-integrity-nine-rows.csv", buffer: bytes, size: bytes.length,
    fieldname: "file", encoding: "7bit", mimetype: "text/csv", stream: Readable.from(bytes), destination: "", filename: "", path: "" };
  const { uploadStatement, updateFinalEvent, updateSenderName, executeStatement } = await import("../src/modules/reconciliation/statement-upload/statement-upload.service.js");
  const uploaded = await uploadStatement({ file, bankAccountId: bank.id, userId: maker.id });
  assert.equal(uploaded.uploadResult.importedTransactions, 9);
  const statementId = uploaded.statement!.id;
  const citraDraft = uploaded.transactions.find(row => row.rowNo === 3)!;
  assert.ok(citraDraft);
  for (const row of uploaded.transactions.filter(row => row.direction === "CR")) {
    await updateFinalEvent(statementId, row.id, { eventCodeId: row.id === citraDraft.id ? timeEvent.id : standard.id,
      eventCodeChildId: row.id === citraDraft.id ? child.id : null, remark: "Synthetic classification" }, maker.id);
  }
  const qrisDraft = uploaded.transactions.find(row => row.rowNo === 4)!;
  await updateSenderName(statementId, qrisDraft.id, { senderName: "Synthetic QRIS Donor", reason: "Manual source review" }, maker.id);
  await executeStatement(statementId, maker.id);
  const citra = await prisma.bankTransaction.findUniqueOrThrow({ where: { id: citraDraft.id } });
  assert.ok(citra.memberIdentityId);
  const { attach } = await import("../src/modules/member/data/member-data.service.js");
  await attach(member.id, citra.memberIdentityId, maker.id);
  const approval = await prisma.reconciliationApproval.findUniqueOrThrow({ where: { statementUploadId: statementId } });
  const { approveSignApproval } = await import("../src/modules/approval/sign-approval/sign-approval.service.js");
  assert.equal((await approveSignApproval(approval.id, { remark: "Synthetic approval" }, checker.id)).status, "APPROVED");
  const subscription = await prisma.memberEventSubscription.findFirstOrThrow({ where: { memberId: member.id, eventCodeId: timeEvent.id } });
  const carry = async () => (await prisma.memberEventBalanceLedger.aggregate({ where: { subscriptionId: subscription.id, entryStatus: "ACTIVE" },
    _sum: { amountDelta: true } }))._sum.amountDelta?.toFixed(2);
  assert.equal(await carry(), "50017.00");
  assert.equal((await prisma.memberEventCoverage.aggregate({ where: { subscriptionId: subscription.id, coverageStatus: "ACTIVE" },
    _sum: { amountApplied: true } }))._sum.amountApplied?.toFixed(2), "100000.00");
  const { getFinancialIntegrityPreview } = await import("../src/modules/reconciliation/transaction-inquiry/financial-integrity.service.js");
  const query = { periodMode: "DAY" as const, date: "2026-01-01", month: "2026-01", page: 1, pageSize: 25 };
  const initialReport = await getFinancialIntegrityPreview(query);
  assert.equal(initialReport.bank[0].calculatedClosing, "1670108.00");
  assert.equal(initialReport.event.find(row => row.code === "017")?.grossAttributedClosing, "650017.00");
  const bankCount = await prisma.bankTransaction.count();
  const { createCarryTransfer, reverseCarryTransfer } = await import("../src/modules/member/time-based/member-carry-transfer.service.js");
  // Distinct operators compete for the same 50,017. Only one 50,000 transfer can commit.
  const requests = [maker, other].map(actor => ({ actor, key: randomUUID() }));
  const races = await Promise.allSettled(requests.map(({ actor, key }) => createCarryTransfer(member.id, subscription.id,
    { destinationCampaignId: campaign.id, amount: "50000.00", reason: "Donor consent", idempotencyKey: key }, actor.id)));
  assert.equal(races.filter(row => row.status === "fulfilled").length, 1);
  const winningIndex = races.findIndex(row => row.status === "fulfilled");
  const forward = races[winningIndex];
  assert.equal(forward.status, "fulfilled");
  assert.equal(forward.value.source.carryAfter, "17.00");
  assert.equal(await prisma.bankTransaction.count(), bankCount);
  assert.equal((await prisma.memberEventCampaignAllocation.aggregate({ where: { eventCampaignId: campaign.id,
    allocationStatus: "ACTIVE" }, _sum: { amountDelta: true } }))._sum.amountDelta?.toFixed(2), "50000.00");
  assert.ok((await prisma.eventCode.findUniqueOrThrow({ where: { id: campaignEvent.id } })).openingBalanceLockedAt,
    "A Campaign with only internal allocation must lock its Event opening balance.");
  const { eventCodeExecuteSchema } = await import("../src/modules/configuration/event-code/event-code.schema.js");
  const { executeEventCodeChanges } = await import("../src/modules/configuration/event-code/event-code.service.js");
  await assert.rejects(executeEventCodeChanges(eventCodeExecuteSchema.parse({ updates: [{ id: campaignEvent.id,
    input: { code: "019", eventName: "Synthetic Campaign", category: null, eventType: "CAMPAIGN",
      description: null, activeFlag: true, openingBalance: "1.00", openingBalanceDate: "2026-01-01",
      openingBalanceRemark: "Forbidden after internal transfer" } }] }), maker.id), /locked/);
  const duplicate = await createCarryTransfer(member.id, subscription.id,
    { destinationCampaignId: campaign.id, amount: "50000.00", reason: "Donor consent",
      idempotencyKey: requests[winningIndex].key }, maker.id);
  assert.equal(duplicate.transfer.transferId, forward.value.transfer.transferId);
  assert.equal(await prisma.memberEventCarryTransfer.count(), 1);

  const { executeEditIncome } = await import("../src/modules/reconciliation/edit-income/edit-income.service.js");
  const { executeEditIncomeSchema } = await import("../src/modules/reconciliation/edit-income/edit-income.schema.js");
  const correction = executeEditIncomeSchema.parse({ corrections: [{ action: "MODIFIED", transactionId: citra.id,
    eventCodeId: standard.id, eventCodeChildId: null, eventCampaignId: null, itemSaleQuantity: null,
    remark: "Correction to Standard" }] });
  await executeEditIncome(statementId, correction, maker.id);
  const businessSnapshot = async () => JSON.stringify({
    bankAccount: await prisma.bankAccount.findUniqueOrThrow({ where: { id: bank.id } }),
    transaction: await prisma.bankTransaction.findUniqueOrThrow({ where: { id: citra.id } }),
    statement: await prisma.bankStatementUpload.findUniqueOrThrow({ where: { id: statementId } }),
    approval: await prisma.reconciliationApproval.findUniqueOrThrow({ where: { id: approval.id } }),
    proposals: await prisma.reconciliationCorrectionProposal.findMany({ where: { statementUploadId: statementId } }),
    subscriptions: await prisma.memberEventSubscription.findMany({ orderBy: { id: "asc" } }),
    ledger: await prisma.memberEventBalanceLedger.findMany({ orderBy: { id: "asc" } }),
    coverages: await prisma.memberEventCoverage.findMany({ orderBy: { id: "asc" } }),
    campaigns: await prisma.memberEventCampaignAllocation.findMany({ orderBy: { id: "asc" } }),
    campaignWallet: await prisma.memberEventCampaignWalletLedger.findMany({ orderBy: { id: "asc" } }),
    transfers: await prisma.memberEventCarryTransfer.findMany({ orderBy: { id: "asc" } }),
    bankCount: await prisma.bankTransaction.count()
  }, (_, value) => typeof value === "bigint" ? value.toString() : value);
  const beforeFailedApproval = await businessSnapshot();
  await assert.rejects(approveSignApproval(approval.id, { remark: "Conflicting correction" }, checker.id),
    /active Carry Transfer dependencies/);
  assert.equal(await businessSnapshot(), beforeFailedApproval, "Failed approval must roll back all business records");
  assert.equal((await prisma.reconciliationApproval.findUniqueOrThrow({ where: { id: approval.id } })).status, "PENDING");
  assert.equal((await prisma.bankTransaction.findUniqueOrThrow({ where: { id: citra.id } })).eventCodeId, timeEvent.id);
  assert.equal(await carry(), "17.00");
  const firstReversal = await reverseCarryTransfer(member.id, forward.value.transfer.transferId,
    { reason: "Unwind before correction", idempotencyKey: randomUUID() }, maker.id);
  assert.equal(firstReversal.restoringDestination.carryAfter, "50017.00");
  assert.equal((await prisma.memberEventCampaignAllocation.aggregate({ where: { eventCampaignId: campaign.id,
    allocationStatus: "ACTIVE" }, _sum: { amountDelta: true } }))._sum.amountDelta?.toFixed(2), "0.00");
  // Approval races a new transfer; serializable ordering permits either winner, never both.
  const concurrent = await Promise.allSettled([
    approveSignApproval(approval.id, { remark: "Approved after reversal" }, checker.id),
    createCarryTransfer(member.id, subscription.id, { destinationCampaignId: campaign.id,
      amount: "50000.00", reason: "Second consent", idempotencyKey: randomUUID() }, other.id)
  ]);
  assert.ok(concurrent.some(row => row.status === "rejected"), "Approval and a new source transfer must not both commit");
  if (concurrent[1].status === "fulfilled") {
    assert.equal((await prisma.reconciliationApproval.findUniqueOrThrow({ where: { id: approval.id } })).status, "PENDING");
    await reverseCarryTransfer(member.id, concurrent[1].value.transfer.transferId,
      { reason: "Unwind raced transfer", idempotencyKey: randomUUID() }, maker.id);
    assert.equal((await approveSignApproval(approval.id, { remark: "Approved after second reversal" }, checker.id)).status, "APPROVED");
  } else assert.equal(concurrent[0].status, "fulfilled");
  assert.equal((await prisma.bankTransaction.findUniqueOrThrow({ where: { id: citra.id } })).eventCodeId, standard.id);
  assert.equal((await prisma.bankTransaction.findUniqueOrThrow({ where: { id: citra.id } })).originalAmount.toFixed(2), "150017.00");
  assert.equal(await carry(), "0.00");
  assert.equal((await prisma.memberEventCampaignAllocation.aggregate({ where: { eventCampaignId: campaign.id,
    allocationStatus: "ACTIVE" }, _sum: { amountDelta: true } }))._sum.amountDelta?.toFixed(2), "0.00");
  assert.equal(await prisma.bankTransaction.count(), bankCount);
  const finalReport = await getFinancialIntegrityPreview(query);
  assert.equal(finalReport.bank[0].calculatedClosing, "1670108.00");
  assert.equal(finalReport.event.find(row => row.code === "020")?.grossBankCredit, "700108.00");

  // Separate isolated balance evidence: a destination has consumed transferred
  // money for coverage, so a reversal must not strand that coverage.
  const destinationEvent = await prisma.eventCode.create({ data: { code: "021", eventName: "Synthetic Destination",
    eventType: "TIME_BASED" } });
  const destinationChild = await prisma.eventCodeChild.create({ data: { eventCodeId: destinationEvent.id,
    childCode: "DEST", childName: "Synthetic Destination", capacity: 5, unitAmount: "100000.00", durationMonths: 1 } });
  const destination = await prisma.memberEventSubscription.create({ data: { memberId: member.id,
    eventCodeId: destinationEvent.id, eventCodeChildId: destinationChild.id } });
  await prisma.memberEventBalanceLedger.create({ data: { subscriptionId: subscription.id, entryType: "PAYMENT",
    entryStatus: "ACTIVE", amountDelta: "150000.00", effectiveDate: new Date("2026-01-02T00:00:00Z"),
    postingSequence: 10n, createdById: maker.id } });
  const downstream = await createCarryTransfer(member.id, subscription.id, { destinationSubscriptionId: destination.id,
    amount: "100000.00", reason: "Synthetic downstream coverage", idempotencyKey: randomUUID() }, maker.id);
  assert.equal(downstream.destination.type, "TIME_BASED");
  assert.equal((await prisma.memberEventCoverage.aggregate({ where: { subscriptionId: destination.id, coverageStatus: "ACTIVE" },
    _sum: { amountApplied: true } }))._sum.amountApplied?.toFixed(2), "100000.00");
  const beforeBlockedReversal = await businessSnapshot();
  await assert.rejects(reverseCarryTransfer(member.id, downstream.transfer.transferId,
    { reason: "Must reject used coverage", idempotencyKey: randomUUID() }, maker.id), /Later balance actions depend/);
  assert.equal(await businessSnapshot(), beforeBlockedReversal);
  assert.equal(await prisma.bankTransaction.count(), bankCount);
});
