import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

const url = process.env.ARYA_FINANCIAL_TEST_URL;
test("isolated financial completion: recovery, versioning, exclusions and ledger-backed opening", { skip: !url }, async t => {
  const target = new URL(url!); assert.equal(target.hostname, "127.0.0.1"); assert.equal(target.port, "33426");
  assert.match(target.pathname, /^\/arya_financial_test_\w+$/);
  process.env.DATABASE_URL = url; process.env.JWT_SECRET = randomUUID();
  const { prisma } = await import("../src/lib/prisma.js");
  t.after(() => prisma.$disconnect());
  const [identity] = await prisma.$queryRawUnsafe<Array<{ dir: string }>>("SELECT @@datadir AS dir");
  assert.match(identity.dir, /arya-csv-mysql-/); assert.equal(await prisma.user.count(), 0);
  const { currentBusinessDayValue } = await import("../src/lib/business-time.js");
  const today = new Date(currentBusinessDayValue());
  const nonzero = process.env.ARYA_COMPLETION_CASE === "NONZERO";
  const baselineDate = new Date(today.getTime() + (nonzero ? 86400000 : 0));
  const date = baselineDate.toISOString().slice(0,10);
  const users = await Promise.all(["maker","checker","recovery","outsider"].map(name =>
    prisma.user.create({ data: { fullName: "Synthetic " + name, email: name + "@example.invalid", passwordHash: "unused" } })));
  const [maker, checker, admin, outsider] = users;
  const role = await prisma.role.create({ data: { roleCode: "COMPLETE", roleName: "Synthetic completion" } });
  await prisma.userRole.createMany({ data: users.slice(0,3).map(user => ({ userId: user.id, roleId: role.id })) });
  const menus = new Map<string,string>();
  for (const menuCode of ["CONFIG_EVENT_CODE","CONFIG_APPROVAL","APPROVAL_SIGN","RECON_STATEMENT_UPLOAD","RECON_EDIT_INCOME","MEMBER_DATA","RECON_TRANSACTION_INQUIRY"]) {
    const menu = await prisma.menu.create({ data: { menuCode, menuName: menuCode, menuType: "PAGE" } });
    menus.set(menuCode, menu.id); await prisma.roleMenu.create({ data: { roleId: role.id, menuId: menu.id } });
  }
  const config = await prisma.approvalConfig.create({ data: { menuId: menus.get("RECON_STATEMENT_UPLOAD")!,
    approvers: { create: [{ approverUserId: maker.id }, { approverUserId: checker.id }] } } });
  const bank = await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "Synthetic", accountNo: "0123456789",
    accountName: "Synthetic", openingBalance: "1000000", openingBalanceDate: new Date(baselineDate.getTime()-86400000) } });
  const time = await prisma.eventCode.create({ data: { code: "017", eventType: "TIME_BASED", eventName: "Synthetic Time",
    openingBalance: "500000", openingBalanceDate: baselineDate, openingBalanceRemark: "Synthetic source" } });
  const standard = await prisma.eventCode.create({ data: { code: "020", eventType: "STANDARD", eventName: "Synthetic Standard",
    openingBalance: "0", openingBalanceDate: baselineDate, openingBalanceRemark: "Synthetic source" } });
  await prisma.eventTimeRule.create({ data: { eventCodeId: time.id, unitAmount: "100000", durationMonths: 1 } });
  const { createFinancialBaseline, decideFinancialBaseline, openingFinancialBaselineEvidence } =
    await import("../src/modules/configuration/financial-baseline/financial-baseline.service.js");
  let wallet = "0", unallocated = "500000";
  if (nonzero) {
    const member = await prisma.member.create({ data: { memberCode: "SYN-OPEN", memberName: "Synthetic opening donor" } });
    const payer = await prisma.memberIdentity.create({ data: { memberId: member.id, accountName: "Synthetic opening donor",
      normalizedName: "SYNTHETIC OPENING DONOR", identityKey: randomUUID(), verificationStatus: "VERIFIED" } });
    const statement = await prisma.bankStatementUpload.create({ data: { bankAccountId: bank.id, fileName: "synthetic-prior-receipt",
      status: "FINALIZED", totalTransaction: 1, totalCredit: "150017", totalDebit: "0", uploadedById: maker.id } });
    const receipt = await prisma.bankTransaction.create({ data: { statementUploadId: statement.id, transactionDate: today,
      originalAmount: "150017", transactionType: "CR", senderName: "Synthetic opening donor", eventCodeId: time.id,
      memberIdentityId: payer.id, status: "FINALIZED" } });
    const { synchronizeTimeBasedTransaction } = await import("../src/modules/member/time-based/member-time-based.service.js");
    await prisma.$transaction(tx => synchronizeTimeBasedTransaction(tx, receipt.id, maker.id));
    wallet = "50017"; unallocated = "449983";
  }
  const input = { effectiveDate: date, currencyCode: "IDR" as const, unassignedExpensePolicy: "UNALLOCATED" as const,
    timeBasedWallet: wallet, campaignWallet: "0", itemSaleWallet: "0", unallocated, unresolved: "0",
    evidenceReference: "Synthetic independently calculated source", remark: "Testing approved opening composition", idempotencyKey: randomUUID() };
  const beforeLedger = await prisma.memberEventBalanceLedger.count();
  const baseline = await createFinancialBaseline(input, maker.id);
  await decideFinancialBaseline(baseline.id, { decision: "APPROVED", reason: "Checked synthetic composition" }, checker.id);
  const evidence = () => prisma.$transaction(tx => openingFinancialBaselineEvidence(tx, baselineDate));
  assert.equal((await evidence()).status, "VERIFIED");
  assert.equal(await prisma.memberEventBalanceLedger.count(), beforeLedger);
  if (nonzero) {
    assert.equal((await evidence()).baseline?.lines.find(row => row.kind === "TIME_BASED_WALLET")?.amount.toFixed(2), "50017.00");
    return;
  }
  const revision = await createFinancialBaseline({ ...input, supersedesId: baseline.id, remark: "Evidence version two", idempotencyKey: randomUUID() }, maker.id);
  await decideFinancialBaseline(revision.id, { decision: "APPROVED", reason: "Reviewed replacement evidence" }, checker.id);
  assert.equal((await evidence()).baseline?.id, revision.id);
  const old = await prisma.financialBaseline.findUniqueOrThrow({ where: { id: baseline.id }, include: { audit: true, lines: true } });
  assert.equal(old.approvedScope, null); assert.equal(old.lines.find(row => row.kind === "EVENT" && row.eventCodeId === time.id)?.amount.toFixed(2), "500000.00");
  assert.ok(old.audit.some(row => row.action === "SUPERSEDED"));
  const competing = await createFinancialBaseline({ ...input, supersedesId: baseline.id, idempotencyKey: randomUUID() }, maker.id);
  await assert.rejects(decideFinancialBaseline(competing.id, { decision: "APPROVED", reason: "Stale superseding pointer" }, checker.id), /superseding/);

  const statement = await prisma.bankStatementUpload.create({ data: { bankAccountId: bank.id, fileName: "synthetic-recovery",
    periodFrom: today, periodTo: today, totalTransaction: 1, totalCredit: "10", totalDebit: "0", status: "RAW", uploadedById: maker.id } });
  const row = await prisma.bankTransaction.create({ data: { statementUploadId: statement.id, rowNo: 1, transactionDate: today,
    originalAmount: "10", transactionType: "CR", senderName: "Synthetic recovery donor", eventCodeId: standard.id, status: "RAW" } });
  const { executeStatement } = await import("../src/modules/reconciliation/statement-upload/statement-upload.service.js");
  await executeStatement(statement.id, maker.id);
  const approval = await prisma.reconciliationApproval.findUniqueOrThrow({ where: { statementUploadId: statement.id } });
  const { recoverPendingApproval } = await import("../src/modules/approval/sign-approval/approval-recovery.service.js");
  const recovery = { approvalId: approval.id, newCheckerId: checker.id, reason: "Recover original maker-only fixture", idempotencyKey: randomUUID() };
  await assert.rejects(recoverPendingApproval(recovery, outsider.id), /permissions/);
  await assert.rejects(recoverPendingApproval(recovery, admin.id), /already exists/);
  await prisma.reconciliationApprovalApprover.deleteMany({ where: { approvalId: approval.id, userId: checker.id } });
  await assert.rejects(recoverPendingApproval(recovery, maker.id), /maker-checker/);
  const recovered = await recoverPendingApproval(recovery, admin.id);
  assert.deepEqual(recovered.originalSnapshot, [maker.id]);
  assert.equal((await recoverPendingApproval(recovery, admin.id)).id, recovered.id);
  assert.equal(await prisma.reconciliationApprovalApprover.count({ where: { approvalId: approval.id } }), 2);
  assert.equal(await prisma.bankTransaction.count(), 1);
  const { approveSignApproval, getSignApprovalDetail } = await import("../src/modules/approval/sign-approval/sign-approval.service.js");
  assert.equal((await getSignApprovalDetail(approval.id, maker.id)).approval.canDecide, true);
  await approveSignApproval(approval.id, {}, checker.id);
  assert.equal((await prisma.bankTransaction.findUniqueOrThrow({ where: { id: row.id } })).status, "FINALIZED");

  const { executeEditIncome } = await import("../src/modules/reconciliation/edit-income/edit-income.service.js");
  const { executeEditIncomeSchema } = await import("../src/modules/reconciliation/edit-income/edit-income.schema.js");
  const exclude = async (category: string) => {
    await executeEditIncome(statement.id, executeEditIncomeSchema.parse({ corrections: [{ action: "EXCLUDED",
      transactionId: row.id, exclusionCategory: category, reason: "Synthetic reviewed evidence classification" }] }), maker.id);
    await approveSignApproval(approval.id, {}, checker.id);
  };
  await exclude("UNRESOLVED");
  const originalDate = (await prisma.bankTransaction.findUniqueOrThrow({ where: { id: row.id } })).reconciliationExcludedAt;
  const { getFinancialIntegrityPreview } = await import("../src/modules/reconciliation/transaction-inquiry/financial-integrity.service.js");
  const query = { periodMode: "DAY" as const, date: today.toISOString().slice(0,10), page: 1, pageSize: 25 };
  assert.equal((await getFinancialIntegrityPreview(query)).bank[0].calculatedClosing, "1000000.00");
  await exclude("VALID_BANK_ALLOCATION_EXCLUDED");
  const valid = await getFinancialIntegrityPreview(query);
  assert.equal(valid.bank[0].calculatedClosing, "1000010.00");
  assert.equal(valid.financialPartition.unallocatedFund, "500010.00");
  assert.equal((await prisma.bankTransaction.findUniqueOrThrow({ where: { id: row.id } })).reconciliationExcludedAt?.getTime(), originalDate?.getTime());
  await exclude("INVALID_DUPLICATE");
  const invalid = await getFinancialIntegrityPreview(query);
  assert.equal(invalid.bank[0].calculatedClosing, "1000000.00");
  assert.equal(invalid.bank[0].observedNet, "0.00");
  await exclude("INVALID_EVIDENCE");
  const invalidEvidence = await getFinancialIntegrityPreview(query);
  assert.equal(invalidEvidence.bank[0].calculatedClosing, "1000000.00");
  assert.equal(invalidEvidence.bank[0].observedNet, "0.00");
  assert.equal((await prisma.bankTransaction.findUniqueOrThrow({ where: { id: row.id } })).exclusionCategory, "INVALID_EVIDENCE");
  assert.equal(await prisma.bankTransactionHistory.count({ where: { bankTransactionId: row.id, fieldName: "exclusion_category" } }), 4);
  const { getBankAccountWorkspace } = await import("../src/modules/configuration/bank-account/bank-account.service.js");
  assert.equal((await getBankAccountWorkspace()).accounts[0].balance.reconciledBalance, invalid.bank[0].calculatedClosing);
});
