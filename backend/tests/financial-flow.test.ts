import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { test } from "node:test";
import { STATEMENT_UPLOAD_APPROVAL_MENU_CODE, SIGN_APPROVAL_MENU_CODE } from "../src/constants/approval.js";

const url = process.env.ARYA_FINANCIAL_TEST_URL;
test("isolated MySQL: nine-row allocation and correction", { skip: !url }, async t => {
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
  const { currentBusinessDayValue } = await import("../src/lib/business-time.js");
  const today = currentBusinessDayValue();
  const previousDay = new Date(Date.parse(today) - 86400000);
  const localDay = today.split("-").reverse().join("/");
  const member = await prisma.member.create({ data: { memberCode: "SYN-CITRA", memberName: "Synthetic Citra" } });
  const bank = await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "Synthetic BCA", accountNo: "0123456789",
    accountName: "SYNTHETIC FINANCIAL TEST", openingBalance: "1000000.00", openingBalanceDate: previousDay } });
  const uploadMenu = await prisma.menu.create({ data: { menuCode: STATEMENT_UPLOAD_APPROVAL_MENU_CODE, menuName: "Upload", menuType: "PAGE" } });
  const signMenu = await prisma.menu.create({ data: { menuCode: SIGN_APPROVAL_MENU_CODE, menuName: "Sign", menuType: "PAGE" } });
  const makerRole = await prisma.role.create({ data: { roleCode: "FIN_MAKER", roleName: "Maker" } });
  const checkerRole = await prisma.role.create({ data: { roleCode: "FIN_CHECKER", roleName: "Checker" } });
  await prisma.userRole.createMany({ data: [{ userId: maker.id, roleId: makerRole.id }, { userId: checker.id, roleId: checkerRole.id }] });
  await prisma.roleMenu.createMany({ data: [{ roleId: makerRole.id, menuId: uploadMenu.id }, { roleId: checkerRole.id, menuId: signMenu.id }] });
  await prisma.approvalConfig.create({ data: { menuId: uploadMenu.id, approvers: { create: { approverUserId: checker.id } } } });
  const timeEvent = await prisma.eventCode.create({ data: { code: "017", eventName: "Synthetic Time", eventType: "TIME_BASED",
    openingBalance: "500000.00", openingBalanceDate: new Date(today), openingBalanceRemark: "Synthetic allocated opening" } });
  const campaignEvent = await prisma.eventCode.create({ data: { code: "019", eventName: "Synthetic Campaign", eventType: "CAMPAIGN",
    openingBalance: "0.00", openingBalanceDate: new Date(today), openingBalanceRemark: "Synthetic opening" } });
  const standard = await prisma.eventCode.create({ data: { code: "020", eventName: "Synthetic Standard", eventType: "STANDARD",
    openingBalance: "0.00", openingBalanceDate: new Date(today), openingBalanceRemark: "Synthetic opening" } });
  const child = await prisma.eventCodeChild.create({ data: { eventCodeId: timeEvent.id, childCode: "UNIT", childName: "Synthetic Unit",
    capacity: 5, unitAmount: "100000.00", durationMonths: 1 } });
  const campaign = await prisma.eventCampaign.create({ data: { eventCodeId: campaignEvent.id,
    campaignName: "Synthetic Campaign", targetAmount: "1000000.00" } });
  const item = await prisma.eventCode.create({ data: { code: "018", eventType: "ITEM_SALE", eventName: "Synthetic sale",
    openingBalance: "0.00", openingBalanceDate: timeEvent.openingBalanceDate, openingBalanceRemark: "Synthetic opening" } });
  const sku = await prisma.eventCodeChild.create({ data: { eventCodeId: item.id, childCode: "ITEM", childName: "Synthetic" } });
  await prisma.itemSaleConfig.create({ data: { eventCodeChildId: sku.id, unitPrice: "50000.00", stockOnHand: 10,
    createdById: maker.id, updatedById: maker.id } });
  const memberMenu = await prisma.menu.create({ data: { menuCode: "MEMBER_DATA", menuName: "Member Data", menuType: "PAGE" } });
  await prisma.roleMenu.create({ data: { roleId: makerRole.id, menuId: memberMenu.id } });
  const baselineMenu = await prisma.menu.create({ data: { menuCode: "CONFIG_EVENT_CODE", menuName: "Event Code", menuType: "PAGE" } });
  await prisma.roleMenu.createMany({ data: [{ roleId: makerRole.id, menuId: baselineMenu.id }, { roleId: checkerRole.id, menuId: baselineMenu.id }] });
  const { createFinancialBaseline, decideFinancialBaseline } = await import("../src/modules/configuration/financial-baseline/financial-baseline.service.js");
  const opening = await createFinancialBaseline({ effectiveDate: today, currencyCode: "IDR", unassignedExpensePolicy: "UNALLOCATED", timeBasedWallet: "0", campaignWallet: "0",
    itemSaleWallet: "0", unallocated: "500000", unresolved: "0", evidenceReference: "Synthetic fixture independent opening",
    remark: "Allocated event opening excludes wallet; wallet history empty", idempotencyKey: randomUUID() }, maker.id);
  await decideFinancialBaseline(opening.id, { decision: "APPROVED", reason: "Checked synthetic bank/event composition" }, checker.id);
  const bytes = Buffer.from(readFileSync(new URL("./fixtures/financial-integrity-nine-rows-20261213.csv", import.meta.url), "utf8")
    .replaceAll("13/12/2026", localDay).replaceAll("13/12,", localDay.slice(0, 5) + ","));
  const file: Express.Multer.File = { originalname: "financial-integrity-nine-rows-20261213.csv", buffer: bytes, size: bytes.length,
    fieldname: "file", encoding: "7bit", mimetype: "text/csv", stream: Readable.from(bytes), destination: "", filename: "", path: "" };
  const { uploadStatement, updateFinalEvent, updateSenderName, executeStatement } = await import("../src/modules/reconciliation/statement-upload/statement-upload.service.js");
  const uploaded = await uploadStatement({ file, bankAccountId: bank.id, userId: maker.id });
  assert.equal(uploaded.uploadResult.importedTransactions, 9);
  const statementId = uploaded.statement!.id;
  const { getFinancialIntegrityPreview } = await import("../src/modules/reconciliation/transaction-inquiry/financial-integrity.service.js");
  const preview = () => getFinancialIntegrityPreview({ periodMode: "DAY", date: today, page: 1, pageSize: 25 });
  const rows = [...uploaded.transactions].sort((a,b) => a.rowNo! - b.rowNo!);
  await assert.rejects(executeStatement(statementId, maker.id), /Final Event/);
  for (const [i, row] of rows.entries()) {
    await updateFinalEvent(statementId, row.id, {
      eventCodeId: [timeEvent,timeEvent,timeEvent,standard,item,campaignEvent,standard,timeEvent][i]?.id ?? null,
      eventCodeChildId: i < 3 ? child.id : i === 4 ? sku.id : null, eventCampaignId: i === 5 ? campaign.id : null,
      itemSaleQuantity: i === 4 ? 1 : null, remark: "Synthetic classification" }, maker.id);
  }
  await assert.rejects(executeStatement(statementId, maker.id), /sender name/);
  await updateSenderName(statementId, rows[3].id, { senderName: "Synthetic QRIS Donor", reason: "Fixture evidence" }, maker.id);
  await executeStatement(statementId, maker.id);
  assert.equal((await preview()).bank[0].calculatedClosing, "1000000.00");
  const { attach } = await import("../src/modules/member/data/member-data.service.js");
  for (const i of [0,1,2,4,5,6]) {
    const row = await prisma.bankTransaction.findUniqueOrThrow({ where: { id: rows[i].id } });
    const donor = i === 2 ? member : await prisma.member.create({ data: { memberCode: "TEST-" + i, memberName: "Synthetic " + i } });
    await attach(donor.id, row.memberIdentityId!, maker.id);
  }
  const approval = await prisma.reconciliationApproval.findUniqueOrThrow({ where: { statementUploadId: statementId } });
  const { approveSignApproval } = await import("../src/modules/approval/sign-approval/sign-approval.service.js");
  const approve = () => approveSignApproval(approval.id, { remark: "Verified" }, checker.id);
  const race = await Promise.allSettled([approve(), approve()]);
  if (race[0].status === "rejected" && race[1].status === "rejected") throw race[0].reason;
  assert.equal(race.filter(r => r.status === "fulfilled").length, 1);
  assert.equal((await prisma.itemSalePurchase.findUniqueOrThrow({ where: { bankTransactionId: rows[4].id } })).totalAmount.toFixed(2), "50000.00");
  const check = async (time: string, standardNet: string, wallet: string, progress: string) => {
    const report = await preview();
    assert.equal(report.structuredBaseline.status, "VERIFIED");
    assert.equal(report.financialPartition.status, "VERIFIED");
    assert.equal(report.bank[0].status, "MATCHED");
    assert.equal(report.detail.total, 9);
    assert.ok(report.event.every(row => row.allocationStatus === "VERIFIED"));
    const allocation = report.event.find(row => row.code === "017")!;
    assert.equal(allocation.allocatedFundClosing, time === "780051.00" ? "680000.00" : "700000.00", allocation.allocationReason);
    assert.equal(report.event.find(row => row.code === "018")?.allocatedFundClosing, "50000.00");
    assert.equal(report.event.find(row => row.code === "019")?.allocatedFundClosing, progress);
    assert.equal(report.financialPartition.unallocatedFund, "490000.00");
    assert.equal(report.financialPartition.accountedFund, "1670108.00");
    assert.equal(report.financialPartition.difference, "0.00");
    const { buildFinancialIntegrityPdf } = await import("../src/modules/reconciliation/transaction-inquiry/financial-integrity.pdf.js");
    const pdf = buildFinancialIntegrityPdf(report).toString("latin1");
    assert.match(pdf, /1670108.00/);
    assert.match(pdf, /FINANCIAL PARTITION/);
    const event = (code: string) => report.event.find(e => e.code === code)!;
    assert.deepEqual([report.bank[0].calculatedClosing, report.bank[0].actualClosing, report.bank[0].difference,
      report.wallet.timeBasedEvidence, report.wallet.campaignEvidence, report.wallet.itemSale.amount, event("019").allocatedActivityEvidence,
      event("017").allocatedActivityEvidence, event("017").grossAttributedClosing, event("020").allocatedFundClosing,
      report.exceptions[0].unassignedExpense, report.exceptions[0].unresolvedIdentityIncome],
      ["1670108.00","1670108.00","0.00",wallet,"0.00","18.00",progress,"200000.00",time,standardNet,"10000.00","50000.00"]);
    assert.equal((await prisma.itemSaleConfig.findUniqueOrThrow({ where: { eventCodeChildId: sku.id } })).stockOnHand, 9);
  };
  await check("780051.00","150020.00","100051.00","200019.00");
  const sub = await prisma.memberEventSubscription.findFirstOrThrow({ where: { memberId: member.id } });
  const { createCarryTransfer, reverseCarryTransfer } = await import("../src/modules/member/time-based/member-carry-transfer.service.js");
  const transfer = await createCarryTransfer(member.id, sub.id, { destinationCampaignId: campaign.id, amount: "50000.00",
    reason: "Synthetic consent", idempotencyKey: randomUUID() }, maker.id);
  assert.equal(transfer.source.carryAfter, "17.00");
  await check("780051.00","150020.00","50051.00","250019.00");
  await reverseCarryTransfer(member.id, transfer.transfer.transferId, { reason: "Synthetic campaign reversal", idempotencyKey: randomUUID() }, maker.id);
  await check("780051.00","150020.00","100051.00","200019.00");
  const standardRequest = { destinationStandardEventId: standard.id, amount: "50000.00", reason: "Synthetic donor consent reference",
    idempotencyKey: randomUUID() };
  const standardTransfer = await createCarryTransfer(member.id, sub.id, standardRequest, maker.id);
  assert.equal(standardTransfer.source.carryAfter, "17.00");
  assert.equal((await createCarryTransfer(member.id, sub.id, standardRequest, maker.id)).transfer.transferId, standardTransfer.transfer.transferId);
  await check("780051.00","200020.00","50051.00","200019.00");
  await assert.rejects(createCarryTransfer(member.id, sub.id, { ...standardRequest, idempotencyKey: randomUUID(), amount: "18" }, maker.id), /cukup|enough/);
  await assert.rejects(createCarryTransfer(member.id, sub.id, { ...standardRequest, idempotencyKey: randomUUID(), amount: "1" }, checker.id), /permission/);
  const { getCarryTransfers } = await import("../src/modules/member/time-based/member-carry-transfer.service.js");
  const history = await getCarryTransfers(member.id, { page: 1, pageSize: 25 });
  assert.equal(history.rows.find(row => row.transferId === standardTransfer.transfer.transferId)?.isReversible, true);
  const concurrent = await Promise.allSettled([1,2].map(() => createCarryTransfer(member.id, sub.id,
    { ...standardRequest, amount: "17", idempotencyKey: randomUUID() }, maker.id)));
  assert.equal(concurrent.filter(row => row.status === "fulfilled").length, 1);
  const extra = concurrent.find(row => row.status === "fulfilled");
  assert.ok(extra && extra.status === "fulfilled");
  await reverseCarryTransfer(member.id, extra.value.transfer.transferId, { reason: "Reverse concurrency probe", idempotencyKey: randomUUID() }, maker.id);
  const { executeEditIncome } = await import("../src/modules/reconciliation/edit-income/edit-income.service.js");
  const { executeEditIncomeSchema } = await import("../src/modules/reconciliation/edit-income/edit-income.schema.js");
  await executeEditIncome(statementId, executeEditIncomeSchema.parse({ corrections: [{ action: "MODIFIED", transactionId: rows[7].id,
    eventCodeId: standard.id, eventCodeChildId: null, eventCampaignId: null, itemSaleQuantity: null, remark: "Correct expense" }] }), maker.id);
  await check("780051.00","200020.00","50051.00","200019.00");
  await approve();
  await check("800051.00","180020.00","50051.00","200019.00");
  await reverseCarryTransfer(member.id, standardTransfer.transfer.transferId, { reason: "Synthetic reversal", idempotencyKey: randomUUID() }, maker.id);
  await check("800051.00","130020.00","100051.00","200019.00");
  const duplicate = await uploadStatement({ file: { ...file, originalname: "renamed.csv" }, bankAccountId: bank.id, userId: maker.id });
  assert.equal(duplicate.uploadResult.duplicateTransactions, 9);
  assert.equal(await prisma.bankTransaction.count(), 9);
  await check("800051.00","130020.00","100051.00","200019.00");
});
