import assert from "node:assert/strict";
import { test } from "node:test";
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import { STATEMENT_UPLOAD_APPROVAL_MENU_CODE, SIGN_APPROVAL_MENU_CODE } from "../src/constants/approval.js";
import { statementCsv } from "./statement-csv-fixture.js";

const testUrl = process.env.ARYA_STATEMENT_TEST_URL;

test("isolated MySQL: CSV posts all event types and reverses effects after correction", { skip: !testUrl }, async (t) => {
  const target = new URL(testUrl!);
  assert.equal(target.protocol, "mysql:");
  assert.equal(target.hostname, "127.0.0.1");
  assert.ok(target.port && target.port !== "3306");
  assert.match(target.pathname, /^\/arya_statement_csv_test_\w+$/);
  process.env.DATABASE_URL = testUrl;
  process.env.JWT_SECRET = randomUUID();
  const { prisma } = await import("../src/lib/prisma.js");
  t.after(() => prisma.$disconnect());
  const [identity] = await prisma.$queryRaw<Array<{ currentDb: string; dataDir: string }>>`SELECT DATABASE() AS currentDb, @@datadir AS dataDir`;
  assert.equal(identity.currentDb, target.pathname.slice(1));
  assert.match(identity.dataDir, /[\\/]arya-csv-mysql-[^\\/]+[\\/]?$/);
  assert.equal(await prisma.user.count(), 0, "Use a fresh isolated test database.");

  const operator = await prisma.user.create({ data: { fullName: "Posting Operator", email: "posting-operator@example.invalid", passwordHash: "unused" } });
  const approver = await prisma.user.create({ data: { fullName: "Posting Approver", email: "posting-approver@example.invalid", passwordHash: "unused" } });
  const member = await prisma.member.create({ data: { memberCode: "SYNTHETIC-1", memberName: "Synthetic Member" } });
  const bank = await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "Test BCA", accountName: "Synthetic Account", accountNo: "0123456789" } });
  const uploadMenu = await prisma.menu.create({ data: { menuCode: STATEMENT_UPLOAD_APPROVAL_MENU_CODE, menuName: "Test Upload", menuType: "PAGE" } });
  const signMenu = await prisma.menu.create({ data: { menuCode: SIGN_APPROVAL_MENU_CODE, menuName: "Test Sign", menuType: "PAGE" } });
  const operatorRole = await prisma.role.create({ data: { roleCode: "POST_OP", roleName: "Posting Operator" } });
  const approverRole = await prisma.role.create({ data: { roleCode: "POST_SIGN", roleName: "Posting Signer" } });
  await prisma.userRole.createMany({ data: [{ userId: operator.id, roleId: operatorRole.id }, { userId: approver.id, roleId: approverRole.id }] });
  await prisma.roleMenu.createMany({ data: [{ roleId: operatorRole.id, menuId: uploadMenu.id },
    { roleId: operatorRole.id, menuId: signMenu.id }, { roleId: approverRole.id, menuId: signMenu.id }] });
  await prisma.approvalConfig.create({ data: { menuId: uploadMenu.id, approvers: { create: [
    { approverUserId: operator.id }, { approverUserId: approver.id }
  ] } } });

  const events = {} as Record<"TIME_BASED" | "CAMPAIGN" | "ITEM_SALE" | "STANDARD", { id: string }>;
  for (const [code, eventType] of [["101", "TIME_BASED"], ["102", "CAMPAIGN"], ["103", "ITEM_SALE"], ["104", "STANDARD"]] as const) {
    events[eventType] = await prisma.eventCode.create({ data: { code, eventName: `Synthetic ${eventType}`, eventType } });
  }
  const timeChild = await prisma.eventCodeChild.create({ data: { eventCodeId: events.TIME_BASED.id, childCode: "TIME", childName: "Synthetic Time", capacity: 5, unitAmount: "100.00", durationMonths: 1 } });
  const itemChild = await prisma.eventCodeChild.create({ data: { eventCodeId: events.ITEM_SALE.id, childCode: "ITEM", childName: "Synthetic Item" } });
  const campaign = await prisma.eventCampaign.create({ data: { eventCodeId: events.CAMPAIGN.id, campaignName: "Synthetic Campaign", targetAmount: "50.00" } });
  const { configureItemSale } = await import("../src/modules/item-sale/item-sale.service.js");
  await configureItemSale(itemChild.id, { unitPrice: "100.00", openingStock: 5, reason: "Synthetic opening stock", idempotencyKey: randomUUID() }, operator.id);

  const rows = ["TIME", "CAMPAIGN", "ITEM", "STANDARD"].map((kind, index) =>
    `04/01,"BI-FAST CR TRANSFER DR 001 TEST DONOR ${kind}",0042,100.00 CR,${(index + 1) * 100}.00`);
  rows.push('04/01,"TRSF E-BANKING CR 0401/FTSCY/ABC123 100.00 MEMO AND NAME",0042,100.00 CR,500.00');
  for (const [index, kind] of ["TIME_BASED", "CAMPAIGN", "ITEM_SALE", "STANDARD"].entries()) {
    rows.push(`04/01,"BIAYA ADM EXPENSE ${kind}",0042,10.00 DB,${490 - index * 10}.00`);
  }
  const csv = statementCsv({ period: "04/01/2026 - 04/01/2026", opening: "0.00", rows,
    credit: '"Mutasi Kredit : 500.00",5', debit: '"Mutasi Debet : 40.00",4', closing: "460.00" });
  const { uploadStatement, updateFinalEvent, updateSenderName, executeStatement } = await import("../src/modules/reconciliation/statement-upload/statement-upload.service.js");
  const file: Express.Multer.File = { originalname: "posting.csv", buffer: csv, size: csv.length, fieldname: "file",
    encoding: "7bit", mimetype: "text/csv", stream: Readable.from(csv), destination: "", filename: "", path: "" };
  const uploaded = await uploadStatement({ file, bankAccountId: bank.id, userId: operator.id });
  assert.equal(uploaded.uploadResult.importedTransactions, 9);
  const statementId = uploaded.statement!.id;
  const transactions = uploaded.transactions;
  const kindById = new Map(transactions.slice(0, 5).map((row, index) => [row.id, ["TIME_BASED", "CAMPAIGN", "ITEM_SALE", "STANDARD", "AMBIGUOUS"][index]]));
  assert.equal(transactions.filter(row => row.direction === "DB" && row.eventCodeId === null && row.suggestedEventCodeId === null).length, 4);
  for (const row of transactions.slice(0, 5)) {
    const kind = kindById.get(row.id)!;
    const event = events[kind === "AMBIGUOUS" ? "STANDARD" : kind as keyof typeof events];
    await updateFinalEvent(statementId, row.id, { eventCodeId: event.id,
      eventCodeChildId: kind === "TIME_BASED" ? timeChild.id : kind === "ITEM_SALE" ? itemChild.id : null,
      eventCampaignId: kind === "CAMPAIGN" ? campaign.id : null,
      itemSaleQuantity: kind === "ITEM_SALE" ? 1 : null,
      remark: "Synthetic classification" }, operator.id);
  }
  const { storedTransactionNeedsFinalEvent } = await import("../src/modules/reconciliation/reconciliation-classification.js");
  assert.equal(transactions.slice(5).filter(storedTransactionNeedsFinalEvent).length, 0,
    "A bank debit without Final Event remains a valid unallocated expense.");
  await assert.rejects(updateFinalEvent(statementId, transactions[5].id, { eventCodeId: randomUUID(), remark: "Invalid" }, operator.id), /inactive or no longer available/);
  await assert.rejects(updateFinalEvent(statementId, transactions[5].id, { eventCodeId: events.TIME_BASED.id, eventCodeChildId: timeChild.id }, operator.id), /only a Final Event and remark/);
  await assert.rejects(updateFinalEvent(statementId, transactions[6].id, { eventCodeId: events.CAMPAIGN.id, eventCampaignId: campaign.id }, operator.id), /only a Final Event and remark/);
  await assert.rejects(updateFinalEvent(statementId, transactions[7].id, { eventCodeId: events.ITEM_SALE.id, itemSaleQuantity: 1 }, operator.id), /only a Final Event and remark/);
  for (const [index, kind] of ["TIME_BASED", "CAMPAIGN", "ITEM_SALE", "STANDARD"].entries()) {
    const row = transactions[index + 5];
    const updated = await updateFinalEvent(statementId, row.id, { eventCodeId: events[kind as keyof typeof events].id,
      remark: `Expense purpose ${kind}` }, operator.id);
    assert.equal(updated.transaction.eventCodeId, events[kind as keyof typeof events].id);
    assert.equal(updated.transaction.remark, `Expense purpose ${kind}`);
    assert.equal(updated.transaction.eventCodeChildId, null);
    assert.equal(updated.transaction.eventCampaignId, null);
  }
  const review = await prisma.bankTransaction.findMany({ where: { statementUploadId: statementId, originalAmount: { lt: 0 } }, include: { history: true } });
  assert.equal(review.length, 4);
  assert.ok(review.every(row => row.history.some(change => change.fieldName === "event_code_id") && row.history.some(change => change.fieldName === "remark")));
  await assert.rejects(executeStatement(statementId, operator.id), /require a sender name/);
  await updateSenderName(statementId, transactions[4].id, { senderName: "Synthetic QRIS Donor", reason: "Operator verified source details" }, operator.id);
  const reviewedSender = await prisma.bankTransaction.findUniqueOrThrow({ where: { id: transactions[4].id }, include: { history: true } });
  assert.equal(reviewedSender.senderName, null, "Original parsed bank sender remains untouched.");
  assert.equal(reviewedSender.operatorSenderName, "Synthetic QRIS Donor");
  assert.ok(reviewedSender.history.some(row => row.fieldName === "operator_sender_name" && row.remark === "Operator verified source details"));
  await executeStatement(statementId, operator.id);
  const discovered = await prisma.bankTransaction.findMany({ where: { statementUploadId: statementId }, orderBy: { rowNo: "asc" }, include: { memberIdentity: true } });
  assert.equal(discovered.length, 9);
  assert.equal(discovered[4].senderName, null);
  assert.equal(discovered[4].operatorSenderName, "Synthetic QRIS Donor");
  assert.ok(discovered[4].memberIdentityId);
  assert.equal((await prisma.memberIdentity.findUniqueOrThrow({ where: { id: discovered[4].memberIdentityId! } })).memberId, null);
  assert.ok(discovered.slice(5).every(row => row.memberIdentityId === null && row.originalAmount.toString() === "-10" && row.transactionType === "BIAYA ADM"));
  const { attach } = await import("../src/modules/member/data/member-data.service.js");
  for (const row of discovered.slice(0, 4)) {
    assert.ok(row.memberIdentityId);
    await attach(member.id, row.memberIdentityId, operator.id);
  }
  const approval = await prisma.reconciliationApproval.findUniqueOrThrow({ where: { statementUploadId: statementId } });
  const { approveSignApproval, rejectSignApproval } = await import("../src/modules/approval/sign-approval/sign-approval.service.js");
  const { getSignApprovalDetail } = await import("../src/modules/approval/sign-approval/sign-approval.service.js");
  assert.equal((await getSignApprovalDetail(approval.id, operator.id)).approval.canDecide, false);
  await assert.rejects(approveSignApproval(approval.id, { remark: "Self approval" }, operator.id), /request maker cannot approve or reject/);
  await assert.rejects(rejectSignApproval(approval.id, { remark: "Self rejection" }, operator.id), /request maker cannot approve or reject/);
  assert.equal((await prisma.reconciliationApproval.findUniqueOrThrow({ where: { id: approval.id } })).status, "PENDING");
  assert.equal((await rejectSignApproval(approval.id, { remark: "Synthetic review rejection" }, approver.id)).status, "REJECTED");
  assert.equal(await prisma.bankTransaction.count({ where: { statementUploadId: statementId, status: "FINALIZED" } }), 0);
  await executeStatement(statementId, operator.id);
  assert.equal((await prisma.reconciliationApproval.findUniqueOrThrow({ where: { id: approval.id } })).status, "PENDING");
  await assert.rejects(approveSignApproval(approval.id, { remark: "Self approval after resubmission" }, operator.id), /request maker cannot approve or reject/);
  assert.equal((await approveSignApproval(approval.id, { remark: "Synthetic posting approval" }, approver.id)).status, "APPROVED");
  assert.equal(await prisma.bankTransaction.count({ where: { statementUploadId: statementId, status: "FINALIZED" } }), 9);
  assert.equal(await prisma.memberEventBalanceLedger.count({ where: { bankTransactionId: discovered[0].id, entryType: "PAYMENT", entryStatus: "ACTIVE" } }), 1);
  assert.equal(await prisma.memberEventCoverage.count({ where: { bankTransactionId: discovered[0].id, coverageStatus: "ACTIVE" } }), 1);
  const allocations = await prisma.memberEventCampaignAllocation.findMany({ where: { bankTransactionId: discovered[1].id, allocationStatus: "ACTIVE" } });
  assert.equal(allocations.reduce((sum, row) => sum + Number(row.amountDelta), 0), 50);
  const wallet = await prisma.memberEventCampaignWalletLedger.findMany({ where: { bankTransactionId: discovered[1].id, entryStatus: "ACTIVE" } });
  assert.equal(wallet.reduce((sum, row) => sum + Number(row.amountDelta), 0), 50);
  const purchase = await prisma.itemSalePurchase.findUniqueOrThrow({ where: { bankTransactionId: discovered[2].id } });
  assert.equal(purchase.status, "CONFIRMED");
  assert.equal((await prisma.itemSaleConfig.findUniqueOrThrow({ where: { eventCodeChildId: itemChild.id } })).stockOnHand, 4);
  const saleFund = await prisma.itemSaleFund.findUniqueOrThrow({ where: { bankTransactionId: discovered[2].id }, include: { entries: true } });
  assert.deepEqual([saleFund.originalAmount.toString(), saleFund.allocatedSaleAmount.toString(), saleFund.unallocatedAmount.toString()], ["100", "100", "0"]);
  assert.equal(saleFund.entries.reduce((sum, entry) => sum + Number(entry.amountDelta), 0), 0);
  const saleMovements = await prisma.itemSaleInventoryMovement.findMany({ where: { eventCodeChildId: itemChild.id } });
  assert.equal(saleMovements.reduce((sum, movement) => sum + movement.quantityDelta, 0), 4);
  assert.equal(saleMovements.filter(movement => movement.movementType === "SALE").length, 1);
  assert.equal(await prisma.memberEventBalanceLedger.count({ where: { bankTransactionId: discovered[3].id } }), 0);
  assert.equal(await prisma.memberEventCampaignAllocation.count({ where: { bankTransactionId: discovered[3].id } }), 0);
  assert.equal(await prisma.itemSalePurchase.count({ where: { bankTransactionId: discovered[3].id } }), 0);
  for (const row of discovered.slice(5)) {
    assert.equal(await prisma.memberEventBalanceLedger.count({ where: { bankTransactionId: row.id } }), 0);
    assert.equal(await prisma.memberEventCoverage.count({ where: { bankTransactionId: row.id } }), 0);
    assert.equal(await prisma.memberEventCampaignAllocation.count({ where: { bankTransactionId: row.id } }), 0);
    assert.equal(await prisma.memberEventCampaignWalletLedger.count({ where: { bankTransactionId: row.id } }), 0);
    assert.equal(await prisma.itemSalePurchase.count({ where: { bankTransactionId: row.id } }), 0);
    assert.equal(await prisma.itemSaleFund.count({ where: { bankTransactionId: row.id } }), 0);
  }
  const { getTransactionInquiryWorkspace, getTransactionInquiryDetail } = await import("../src/modules/reconciliation/transaction-inquiry/transaction-inquiry.service.js");
  const { transactionInquiryWorkspaceQuerySchema } = await import("../src/modules/reconciliation/transaction-inquiry/transaction-inquiry.schema.js");
  const inquiry = await getTransactionInquiryWorkspace(transactionInquiryWorkspaceQuerySchema.parse({ periodMode: "MONTH", month: "2026-01", pageSize: 20 }));
  assert.equal(inquiry.summary.totalCredit, "500");
  assert.equal(inquiry.summary.totalDebit, "40.00");
  assert.equal(inquiry.transactions.filter(row => Number(row.originalAmount) < 0).length, 4);
  for (const row of discovered.slice(5)) {
    const detail = await getTransactionInquiryDetail(row.id);
    assert.equal(detail.transaction.finalEvent?.id, row.eventCodeId);
    assert.equal(detail.transaction.remark, row.remark);
  }
  const byEvent = await getTransactionInquiryWorkspace(transactionInquiryWorkspaceQuerySchema.parse({ periodMode: "MONTH", month: "2026-01", finalEventId: events.TIME_BASED.id }));
  assert.ok(byEvent.transactions.some(row => row.id === discovered[5].id));
  assert.ok(byEvent.transactions.some(row => row.id === discovered[0].id));
  await prisma.bankTransaction.update({ where: { id: discovered[8].id }, data: { eventCodeId: null } });
  const historicalExpense = await getTransactionInquiryDetail(discovered[8].id);
  assert.equal(historicalExpense.transaction.finalEvent, null);
  await prisma.bankTransaction.update({ where: { id: discovered[8].id }, data: { eventCodeId: events.STANDARD.id } });
  assert.equal(await prisma.memberIdentity.count({ where: { memberId: member.id, verificationStatus: "VERIFIED" } }), 4);
  const { getTimeBasedMonitoringWorkspace } = await import("../src/modules/monitoring/time-based/time-based-monitoring.service.js");
  const { getCampaignMonitoringWorkspace } = await import("../src/modules/monitoring/campaign/campaign-monitoring.service.js");
  const timeMonitoring = await getTimeBasedMonitoringWorkspace({ timelinePage: 1, timelinePageSize: 10, timelineFilter: "ALL" });
  assert.equal(timeMonitoring.summary.activePrograms, 1);
  const campaignMonitoring = await getCampaignMonitoringWorkspace({});
  assert.equal(campaignMonitoring.summary.totalTargetApplied, "50.00");
  assert.equal(campaignMonitoring.summary.outstandingCampaignCarry, "50.00");

  const before = discovered.slice(0, 3).map(row => ({ id: row.id, fingerprint: row.evidenceFingerprint, description: row.description, balance: row.runningBalance?.toString() }));
  const { executeEditIncome } = await import("../src/modules/reconciliation/edit-income/edit-income.service.js");
  const { executeEditIncomeSchema } = await import("../src/modules/reconciliation/edit-income/edit-income.schema.js");
  const forbiddenSaleCorrection = executeEditIncomeSchema.parse({ corrections: [{
    action: "MODIFIED", transactionId: discovered[2].id, eventCodeId: events.STANDARD.id,
    eventCodeChildId: null, eventCampaignId: null, itemSaleQuantity: null, remark: "Forbidden sale reversal"
  }] });
  await assert.rejects(executeEditIncome(statementId, forbiddenSaleCorrection, operator.id), /verified physical return/);
  assert.equal((await prisma.itemSaleConfig.findUniqueOrThrow({ where: { eventCodeChildId: itemChild.id } })).stockOnHand, 4);
  const correction = executeEditIncomeSchema.parse({ corrections: [...discovered.slice(0, 2).map(row => ({
    action: "MODIFIED", transactionId: row.id, eventCodeId: events.STANDARD.id,
    eventCodeChildId: null, eventCampaignId: null, itemSaleQuantity: null, remark: "Corrected to standard"
  })), { action: "MODIFIED", transactionId: discovered[5].id, eventCodeId: events.CAMPAIGN.id,
    eventCodeChildId: null, eventCampaignId: null, itemSaleQuantity: null, remark: "Expense corrected to campaign" },
  { action: "MODIFIED", transactionId: discovered[8].id, eventCodeId: null,
    eventCodeChildId: null, eventCampaignId: null, itemSaleQuantity: null, remark: "Unallocated expense" },
  { action: "ADDED", clientId: randomUUID(), direction: "OUTGOING", transactionDate: "2026-01-04",
    description: "Synthetic manual business adjustment", amount: "7.25", eventCodeId: null,
    eventCodeChildId: null, eventCampaignId: null, itemSaleQuantity: null,
    remark: "Unallocated business adjustment", reason: "Reconcile manual expense" }] });
  await executeEditIncome(statementId, correction, operator.id);
  assert.equal((await approveSignApproval(approval.id, { remark: "Synthetic correction approval" }, approver.id)).status, "APPROVED");
  for (const item of before.slice(0, 2)) {
    const row = await prisma.bankTransaction.findUniqueOrThrow({ where: { id: item.id } });
    assert.equal(row.eventCodeId, events.STANDARD.id);
    assert.equal(row.evidenceFingerprint, item.fingerprint);
    assert.equal(row.description, item.description);
    assert.equal(row.runningBalance?.toString(), item.balance);
  }
  const saleAfter = await prisma.bankTransaction.findUniqueOrThrow({ where: { id: before[2].id } });
  assert.equal(saleAfter.eventCodeId, events.ITEM_SALE.id);
  assert.equal(saleAfter.evidenceFingerprint, before[2].fingerprint);
  assert.equal(saleAfter.description, before[2].description);
  assert.equal(saleAfter.runningBalance?.toString(), before[2].balance);
  assert.equal((await prisma.itemSaleConfig.findUniqueOrThrow({ where: { eventCodeChildId: itemChild.id } })).stockOnHand, 4);
  assert.equal((await prisma.itemSalePurchase.findUniqueOrThrow({ where: { bankTransactionId: discovered[2].id } })).status, "CONFIRMED");
  assert.equal(await prisma.itemSaleInventoryMovement.count({ where: { eventCodeChildId: itemChild.id } }), 2);
  assert.equal(await prisma.memberEventBalanceLedger.count({ where: { bankTransactionId: discovered[0].id, entryType: "PAYMENT", entryStatus: "ACTIVE" } }), 0);
  assert.equal(await prisma.memberEventCoverage.count({ where: { bankTransactionId: discovered[0].id, coverageStatus: "ACTIVE" } }), 0);
  assert.equal(await prisma.memberEventCampaignAllocation.count({ where: { bankTransactionId: discovered[1].id, allocationStatus: "ACTIVE" } }), 0);
  assert.equal(await prisma.memberEventCampaignWalletLedger.count({ where: { bankTransactionId: discovered[1].id, entryStatus: "ACTIVE" } }), 0);
  const correctedExpense = await prisma.bankTransaction.findUniqueOrThrow({ where: { id: discovered[5].id }, include: { history: true } });
  assert.equal(correctedExpense.eventCodeId, events.CAMPAIGN.id);
  assert.equal((await prisma.bankTransaction.findUniqueOrThrow({ where: { id: discovered[8].id } })).eventCodeId, null);
  const manualExpense = await prisma.bankTransaction.findFirstOrThrow({ where: { statementUploadId: statementId, sourceType: "MANUAL" } });
  assert.equal(manualExpense.eventCodeId, null);
  assert.equal(manualExpense.originalAmount.toFixed(2), "-7.25");
  assert.equal(correctedExpense.remark, "Expense corrected to campaign");
  assert.equal(correctedExpense.originalAmount.toString(), "-10");
  assert.equal(correctedExpense.transactionType, "BIAYA ADM");
  assert.equal(correctedExpense.evidenceFingerprint, discovered[5].evidenceFingerprint);
  assert.ok(correctedExpense.history.some(row => row.fieldName === "event_code_id" && row.newValue === events.CAMPAIGN.id));
  assert.equal(await prisma.memberEventCampaignAllocation.count({ where: { bankTransactionId: discovered[5].id } }), 0);
  const timeMonitoringAfter = await getTimeBasedMonitoringWorkspace({ timelinePage: 1, timelinePageSize: 10, timelineFilter: "ALL" });
  assert.equal(timeMonitoringAfter.summary.activePrograms, 1);
  const campaignMonitoringAfter = await getCampaignMonitoringWorkspace({});
  assert.equal(campaignMonitoringAfter.summary.totalTargetApplied, "0.00");
  assert.equal(campaignMonitoringAfter.summary.outstandingCampaignCarry, "0.00");
  const renamed = await uploadStatement({ file: { ...file, originalname: "posting-after-correction.csv" }, bankAccountId: bank.id, userId: operator.id });
  assert.equal(renamed.uploadResult.importedTransactions, 0);
  assert.equal(renamed.uploadResult.duplicateTransactions, 9);
  assert.equal(await prisma.bankTransaction.count({ where: { statementUploadId: statementId, sourceType: "BANK" } }), 9);
  assert.equal(await prisma.bankTransaction.count({ where: { statementUploadId: statementId, sourceType: "MANUAL" } }), 1);

  const unallocatedCsv = statementCsv({ period: "05/01/2026 - 05/01/2026", opening: "460.00",
    rows: ['05/01,"BIAYA ADM UNALLOCATED TEST",0042,10.00 DB,450.00'],
    debit: '"Mutasi Debet : 10.00",1', credit: '"Mutasi Kredit : 0.00",0', closing: "450.00" });
  const unallocatedFile: Express.Multer.File = { ...file, originalname: "unallocated-expense.csv",
    buffer: unallocatedCsv, size: unallocatedCsv.length, stream: Readable.from(unallocatedCsv) };
  const unallocated = await uploadStatement({ file: unallocatedFile, bankAccountId: bank.id, userId: operator.id });
  assert.equal(unallocated.uploadResult.importedTransactions, 1);
  const unallocatedStatementId = unallocated.statement!.id;
  await executeStatement(unallocatedStatementId, operator.id);
  const unallocatedApproval = await prisma.reconciliationApproval.findUniqueOrThrow({ where: { statementUploadId: unallocatedStatementId } });
  assert.equal((await approveSignApproval(unallocatedApproval.id, { remark: "Unallocated expense is valid" }, approver.id)).status, "APPROVED");
  const expenseWithoutEvent = await prisma.bankTransaction.findFirstOrThrow({ where: { statementUploadId: unallocatedStatementId } });
  assert.equal(expenseWithoutEvent.eventCodeId, null);
  assert.equal(expenseWithoutEvent.originalAmount.toString(), "-10");
  assert.equal(expenseWithoutEvent.status, "FINALIZED");

  const emptyCsv = statementCsv({ period: "06/01/2026 - 07/01/2026", opening: "450.00",
    rows: [], debit: '"Mutasi Debet : 0.00",0', credit: '"Mutasi Kredit : 0.00",0', closing: "450.00" });
  const emptyFile: Express.Multer.File = { ...file, originalname: "empty-bank-evidence.csv",
    buffer: emptyCsv, size: emptyCsv.length, stream: Readable.from(emptyCsv) };
  const emptyUpload = await uploadStatement({ file: emptyFile, bankAccountId: bank.id, userId: operator.id });
  assert.equal(emptyUpload.uploadResult.importedTransactions, 0);
  const emptyStatementId = emptyUpload.statement!.id;
  await executeStatement(emptyStatementId, operator.id);
  const emptyApproval = await prisma.reconciliationApproval.findUniqueOrThrow({ where: { statementUploadId: emptyStatementId } });
  assert.equal((await approveSignApproval(emptyApproval.id, { remark: "Verified empty statement" }, approver.id)).status, "APPROVED");
  assert.equal(await prisma.bankTransaction.count({ where: { statementUploadId: emptyStatementId } }), 0);
  const emptyReupload = await uploadStatement({ file: { ...emptyFile, originalname: "empty-bank-evidence-renamed.csv" },
    bankAccountId: bank.id, userId: operator.id });
  assert.equal(emptyReupload.uploadResult.importedTransactions, 0);
  assert.equal(await prisma.bankStatementUpload.count({ where: { bankAccountId: bank.id, totalTransaction: 0 } }), 1);
});
