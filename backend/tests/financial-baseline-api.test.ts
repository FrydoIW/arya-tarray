import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import bcrypt from "bcryptjs";

const url = process.env.ARYA_FINANCIAL_TEST_URL;
test("isolated API: Maker submits and independent Checker approves financial baseline", { skip: !url }, async t => {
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

  const password = randomUUID();
  const hash = await bcrypt.hash(password, 4);
  const maker = await prisma.user.create({ data: { fullName: "Synthetic API Maker", email: "api-maker@example.invalid", passwordHash: hash } });
  const checker = await prisma.user.create({ data: { fullName: "Synthetic API Checker", email: "api-checker@example.invalid", passwordHash: hash } });
  const makerRole = await prisma.role.create({ data: { roleCode: "API_MAKER", roleName: "API Maker" } });
  const checkerRole = await prisma.role.create({ data: { roleCode: "API_CHECKER", roleName: "API Checker" } });
  await prisma.userRole.createMany({ data: [{ userId: maker.id, roleId: makerRole.id }, { userId: checker.id, roleId: checkerRole.id }] });
  for (const code of ["CONFIG_EVENT_CODE", "APPROVAL_SIGN", "RECON_STATEMENT_UPLOAD", "RECON_TRANSACTION_INQUIRY"]) {
    const menu = await prisma.menu.create({ data: { menuCode: code, menuName: code, menuType: "PAGE" } });
    if (code === "CONFIG_EVENT_CODE") await prisma.roleMenu.createMany({ data: [
      { roleId: makerRole.id, menuId: menu.id }, { roleId: checkerRole.id, menuId: menu.id }] });
    if (code === "APPROVAL_SIGN" || code === "RECON_TRANSACTION_INQUIRY")
      await prisma.roleMenu.create({ data: { roleId: checkerRole.id, menuId: menu.id } });
    if (code === "RECON_STATEMENT_UPLOAD") await prisma.approvalConfig.create({ data: { menuId: menu.id,
      approvers: { create: { approverUserId: checker.id } } } });
  }
  await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "Synthetic BCA", accountNo: "0123456789",
    accountName: "Synthetic", openingBalance: "1000000.00", openingBalanceDate: new Date("2026-12-12") } });
  await prisma.eventCode.create({ data: { code: "017", eventName: "Synthetic Time", eventType: "TIME_BASED",
    openingBalance: "500000.00", openingBalanceDate: new Date("2026-12-13"), openingBalanceRemark: "Synthetic evidence" } });

  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/api`;
  const login = async (email: string) => {
    const response = await fetch(`${base}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }) });
    assert.equal(response.status, 200);
    return (await response.json() as { token: string }).token;
  };
  const makerToken = await login(maker.email);
  const checkerToken = await login(checker.email);
  const endpoint = `${base}/configuration/event-codes/financial-baselines`;
  const input = { effectiveDate: "2026-12-13", currencyCode: "IDR", timeBasedWallet: "0", campaignWallet: "0",
    itemSaleWallet: "0", unallocated: "500000", unresolved: "0", unassignedExpensePolicy: "UNALLOCATED",
    evidenceReference: "Synthetic independent bank and event opening", remark: "Synthetic API verification", idempotencyKey: randomUUID() };
  const submit = await fetch(endpoint, { method: "POST", headers: { Authorization: `Bearer ${makerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(input) });
  assert.equal(submit.status, 201, submit.status === 201 ? undefined : await submit.text());
  const created = await submit.json() as { id: string; status: string; approverSnapshot: string[] };
  assert.equal(created.status, "PENDING");
  assert.deepEqual(created.approverSnapshot, [checker.id]);
  const decide = await fetch(`${endpoint}/${created.id}/decision`, { method: "POST",
    headers: { Authorization: `Bearer ${checkerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "APPROVED", reason: "Synthetic independent evidence checked" }) });
  assert.equal(decide.status, 200);
  const approved = await decide.json() as { status: string; decidedById: string };
  assert.deepEqual([approved.status, approved.decidedById], ["APPROVED", checker.id]);
  const { openingFinancialBaselineEvidence } = await import("../src/modules/configuration/financial-baseline/financial-baseline.service.js");
  assert.equal((await prisma.$transaction(tx => openingFinancialBaselineEvidence(tx, new Date("2026-12-13")))).status, "VERIFIED");

  // A later monthly closing can equal bank cash while the historical statement chain has a gap.
  for (const [from, to] of [[1, 7], [9, 31]]) {
    const periodFrom = new Date(`2027-01-${String(from).padStart(2, "0")}T00:00:00Z`);
    const periodTo = new Date(`2027-01-${String(to).padStart(2, "0")}T00:00:00Z`);
    const bank = await prisma.bankAccount.findFirstOrThrow();
    const statement = await prisma.bankStatementUpload.create({ data: { bankAccountId: bank.id,
      fileName: `synthetic-${from}-${to}.csv`, periodFrom, periodTo, totalTransaction: 0,
      totalCredit: "0", totalDebit: "0", status: "FINALIZED", uploadedById: maker.id } });
    await prisma.bankStatementUploadAttempt.create({ data: { bankAccountId: bank.id, statementUploadId: statement.id,
      fileName: statement.fileName, sourceFileFormat: "CSV", sourceTotalTransaction: 0,
      sourceTotalCredit: "0", sourceTotalDebit: "0", sourcePeriodFrom: periodFrom, sourcePeriodTo: periodTo,
      sourceCurrencyCode: "IDR", sourceOpeningBalance: "1000000", sourceClosingBalance: "1000000",
      importedTransactionCount: 0, duplicateTransactionCount: 0, uploadedById: maker.id } });
  }
  const { getFinancialIntegrityPreview } = await import("../src/modules/reconciliation/transaction-inquiry/financial-integrity.service.js");
  const report = await getFinancialIntegrityPreview({ periodMode: "MONTH", month: "2027-01", page: 1, pageSize: 25 });
  assert.equal(report.structuredBaseline.status, "VERIFIED");
  assert.deepEqual([report.bank[0].calculatedClosing, report.bank[0].actualClosing, report.bank[0].difference],
    ["1000000.00", "1000000.00", "0.00"]);
  assert.equal(report.bank[0].status, "INCOMPLETE");
  assert.equal(report.bank[0].closingEvidenceStatus, "OBSERVED");
  assert.match(report.bank[0].coverageReason ?? "", /missing date/);
  assert.equal(report.financialPartition.status, "UNVERIFIED");
  assert.ok(report.event.every(row => row.allocationStatus === "UNVERIFIED"));
});
