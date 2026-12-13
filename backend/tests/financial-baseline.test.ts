import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import jwt from "jsonwebtoken";
import { test } from "node:test";

const url = process.env.ARYA_FINANCIAL_TEST_URL;
test("structured baseline: approval, evidence, locking, idempotency and read-only reporting", { skip: !url }, async t => {
  const target = new URL(url!);
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.port, "33426");
  assert.match(target.pathname, /^\/arya_financial_test_\w+$/);
  process.env.DATABASE_URL = url;
  process.env.JWT_SECRET = randomUUID();
  const { prisma } = await import("../src/lib/prisma.js");
  t.after(() => prisma.$disconnect());
  const [identity] = await prisma.$queryRawUnsafe<Array<{ db: string; dir: string }>>("SELECT DATABASE() AS db, @@datadir AS dir");
  assert.equal(identity.db, target.pathname.slice(1));
  assert.match(identity.dir, /arya-csv-mysql-/);
  assert.equal(await prisma.user.count(), 0, "Use a freshly migrated isolated database.");
  const maker = await prisma.user.create({ data: { fullName: "Synthetic baseline maker", email: "baseline-maker@example.invalid", passwordHash: "unused" } });
  const checker = await prisma.user.create({ data: { fullName: "Synthetic baseline checker", email: "baseline-checker@example.invalid", passwordHash: "unused" } });
  const outsider = await prisma.user.create({ data: { fullName: "Synthetic outsider", email: "baseline-outside@example.invalid", passwordHash: "unused" } });
  const role = await prisma.role.create({ data: { roleCode: "BASELINE", roleName: "Baseline testing" } });
  for (const menuCode of ["CONFIG_EVENT_CODE", "APPROVAL_SIGN", "RECON_TRANSACTION_INQUIRY"]) {
    const menu = await prisma.menu.create({ data: { menuCode, menuName: menuCode, menuType: "PAGE" } });
    await prisma.roleMenu.create({ data: { roleId: role.id, menuId: menu.id } });
  }
  for (const userId of [maker.id, checker.id]) await prisma.userRole.create({ data: { userId, roleId: role.id } });
  const uploadMenu = await prisma.menu.create({ data: { menuCode: "RECON_STATEMENT_UPLOAD", menuName: "Statement Upload", menuType: "PAGE" } });
  const config = await prisma.approvalConfig.create({ data: { menuId: uploadMenu.id,
    approvers: { create: { approverUserId: checker.id } } } });
  const bank = await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "Synthetic",
    accountNo: "0123456789", accountName: "Synthetic account", openingBalance: "1000000",
    openingBalanceDate: new Date("2026-12-12") } });
  const event = await prisma.eventCode.create({ data: { code: "017", eventName: "Synthetic Time",
    eventType: "TIME_BASED", openingBalance: "500000", openingBalanceDate: new Date("2026-12-13"), openingBalanceRemark: "Synthetic opening evidence" } });
  const { createFinancialBaseline, decideFinancialBaseline, openingFinancialBaselineEvidence } =
    await import("../src/modules/configuration/financial-baseline/financial-baseline.service.js");
  const { baselineCreateSchema } = await import("../src/modules/configuration/financial-baseline/financial-baseline.schema.js");
  const readEvidence = () => prisma.$transaction(tx => openingFinancialBaselineEvidence(tx, new Date("2026-12-13")));
  const input = { effectiveDate: "2026-12-13", currencyCode: "IDR" as const, timeBasedWallet: "0",
    campaignWallet: "0", itemSaleWallet: "0", unallocated: "500000", unresolved: "0",
    evidenceReference: "SYNTHETIC OPENING EVIDENCE", remark: "Independently verified empty wallets and unallocated funds",
    idempotencyKey: randomUUID() };
  assert.equal((await readEvidence()).reasonCode, "BASELINE_MISSING");
  assert.equal(baselineCreateSchema.safeParse({ ...input, effectiveDate: "2026-02-30" }).success, false);
  assert.equal(baselineCreateSchema.safeParse({ ...input, unallocated: "1.005" }).success, false);
  await assert.rejects(createFinancialBaseline(input, outsider.id), /permission/);
  await assert.rejects(createFinancialBaseline({ ...input, unallocated: "499999" }, maker.id), /must equal/);
  await assert.rejects(createFinancialBaseline({ ...input, effectiveDate: "2026-12-14" }, maker.id), /preceding day/);
  const first = await createFinancialBaseline(input, maker.id);
  assert.equal((await createFinancialBaseline({ ...input, unallocated: "500000.00" }, maker.id)).id, first.id);
  await assert.rejects(createFinancialBaseline({ ...input, remark: "Different payload" }, maker.id), /idempotency/);
  const reject = { decision: "REJECTED" as const, reason: "Incorrect evidence" };
  await assert.rejects(decideFinancialBaseline(first.id, reject, maker.id), /maker/);
  await decideFinancialBaseline(first.id, reject, checker.id);
  assert.equal((await readEvidence()).reasonCode, "BASELINE_MISSING");
  assert.equal((await prisma.financialBaselineAudit.count()), 2);
  const discrepancyCase = process.env.ARYA_BASELINE_CLAIM_CASE === "DISCREPANCY";
  const unknown = await createFinancialBaseline({ ...input, unallocated: "499900",
    timeBasedWallet: discrepancyCase ? "0" : "100", unresolved: discrepancyCase ? "100" : "0",
    idempotencyKey: randomUUID() }, maker.id);
  assert.equal(await prisma.memberEventBalanceLedger.count(), 0, "Claims must not mint spendable wallet.");
  if (process.env.ARYA_BASELINE_CLAIM_CASE) {
    await decideFinancialBaseline(unknown.id, { decision: "APPROVED", reason: "Acknowledge incomplete opening evidence" }, checker.id);
    const claim = await readEvidence();
    assert.equal(claim.status, "UNVERIFIED");
    assert.equal(claim.reasonCode, discrepancyCase ? "UNRESOLVED_OPENING_DISCREPANCY" : "WALLET_SOURCE_IMPORT_REQUIRED");
    assert.equal(await prisma.memberEventBalanceLedger.count(), 0);
    assert.equal(await prisma.memberEventCampaignWalletLedger.count(), 0);
    assert.equal(await prisma.itemSaleFundLedger.count(), 0);
    const competing = await createFinancialBaseline({ ...input, idempotencyKey: randomUUID() }, maker.id);
    await assert.rejects(decideFinancialBaseline(competing.id, { decision: "APPROVED", reason: "Competing composition" }, checker.id), /already has an approved/);
    assert.equal(await prisma.bankTransaction.count(), 0);
    return;
  }
  await decideFinancialBaseline(unknown.id, reject, checker.id);

  // Changing source configuration after submission invalidates approval without partial locks.
  const stale = await createFinancialBaseline({ ...input, idempotencyKey: randomUUID() }, maker.id);
  await prisma.eventCode.update({ where: { id: event.id }, data: { openingBalance: "400000" } });
  await assert.rejects(decideFinancialBaseline(stale.id, { decision: "APPROVED", reason: "Review" }, checker.id), /sources changed/);
  assert.equal((await prisma.bankAccount.findUniqueOrThrow({ where: { id: bank.id } })).openingBalanceLockedAt, null);
  await decideFinancialBaseline(stale.id, reject, checker.id);
  await prisma.eventCode.update({ where: { id: event.id }, data: { openingBalance: "500000" } });

  const validInput = { ...input, idempotencyKey: randomUUID() };
  const duplicates = await Promise.allSettled([createFinancialBaseline(validInput, maker.id), createFinancialBaseline(validInput, maker.id)]);
  assert.ok(duplicates.some(row => row.status === "fulfilled"));
  const valid = await createFinancialBaseline(validInput, maker.id);
  // Later configuration edits do not rewrite the submitted checker snapshot.
  await prisma.approvalConfigApprover.deleteMany({ where: { approvalConfigId: config.id } });
  const race = await Promise.allSettled([1, 2].map(() =>
    decideFinancialBaseline(valid.id, { decision: "APPROVED" as const, reason: "Verified original evidence" }, checker.id)));
  assert.equal(race.filter(row => row.status === "fulfilled").length, 1);
  const evidence = await readEvidence();
  assert.equal(evidence.status, "VERIFIED");
  assert.equal(evidence.reasonCode, "COMPLETE_OPENING_COMPOSITION");
  assert.equal(evidence.baseline?.lines.find(row => row.kind === "UNALLOCATED")?.amount.toFixed(2), "500000.00");
  assert.ok((await prisma.bankAccount.findUniqueOrThrow({ where: { id: bank.id } })).openingBalanceLockedAt);
  assert.ok((await prisma.eventCode.findUniqueOrThrow({ where: { id: event.id } })).openingBalanceLockedAt);
  const { applyBankAccountChangesAtomic } = await import("../src/modules/configuration/bank-account/bank-account.repository.js");
  await assert.rejects(applyBankAccountChangesAtomic({ creates: [], updates: [{ id: bank.id,
    input: { accountName: "Synthetic account", activeFlag: true, openingBalance: "1", openingBalanceDate: new Date("2026-12-12"), openingBalanceChanged: true } }], userId: maker.id }), /can no longer/);
  const draft = await prisma.bankStatementUpload.create({ data: { bankAccountId: bank.id, fileName: "synthetic-draft",
    totalTransaction: 0, totalCredit: "0", totalDebit: "0", status: "RAW", uploadedById: maker.id } });
  const { withdrawStatementAtomic } = await import("../src/modules/reconciliation/statement-upload/statement-upload.repository.js");
  const withdrawn = await withdrawStatementAtomic({ statementId: draft.id, reason: "Synthetic withdrawal", userId: maker.id });
  assert.equal(withdrawn.openingBalanceUnlocked, false);
  assert.ok((await prisma.bankAccount.findUniqueOrThrow({ where: { id: bank.id } })).openingBalanceLockedAt);
  const before = await prisma.financialBaselineAudit.count();
  const { getFinancialIntegrityPreview } = await import("../src/modules/reconciliation/transaction-inquiry/financial-integrity.service.js");
  const query = { periodMode: "DAY" as const, date: "2026-12-13", page: 1, pageSize: 25 };
  const report = await getFinancialIntegrityPreview(query);
  assert.equal(report.structuredBaseline.status, "VERIFIED");
  assert.equal(report.openingDiscrepancy.amount, "0.00");
  assert.equal(report.openingDiscrepancy.verifiedUnallocatedOpening, "500000.00");
  const { buildFinancialIntegrityPdf } = await import("../src/modules/reconciliation/transaction-inquiry/financial-integrity.pdf.js");
  const pdf = buildFinancialIntegrityPdf(report);
  assert.match(Buffer.from(pdf).toString("latin1"), /COMPLETE_OPENING_COMPOSITION/);
  assert.equal(await prisma.financialBaselineAudit.count(), before);
  assert.equal(await prisma.bankTransaction.count(), 0);
  assert.equal(await prisma.memberEventBalanceLedger.count(), 0);

  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const endpoint = "http://127.0.0.1:" + address.port + "/api/configuration/event-codes/financial-baselines";
  const auth = (sub: string) => ({ Authorization: "Bearer " + jwt.sign({ sub }, process.env.JWT_SECRET!) });
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(endpoint, { headers: auth(outsider.id) })).status, 403);
  assert.equal((await fetch(endpoint, { headers: auth(checker.id) })).status, 200);

  // A late historical source invalidates the report claim, even if its amount was never imported.
  const old = await prisma.bankStatementUpload.create({ data: { bankAccountId: bank.id, fileName: "synthetic-history",
    totalTransaction: 1, totalCredit: "100", totalDebit: "0", status: "FINALIZED", uploadedById: maker.id } });
  await prisma.bankTransaction.create({ data: { statementUploadId: old.id, eventCodeId: event.id,
    transactionDate: new Date("2026-12-11"), transactionType: "CR", originalAmount: "100", status: "FINALIZED" } });
  assert.equal((await readEvidence()).reasonCode, "BASELINE_SOURCES_CHANGED");
  assert.equal((await readEvidence()).status, "UNVERIFIED");
});
