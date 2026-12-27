import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { Readable } from "node:stream";
import { test } from "node:test";
import ExcelJS from "exceljs";
import jwt from "jsonwebtoken";
import { SIGN_APPROVAL_MENU_CODE, STATEMENT_UPLOAD_APPROVAL_MENU_CODE } from "../src/constants/approval.js";
import { statementCsv } from "./statement-csv-fixture.js";

const testUrl = process.env.ARYA_STATEMENT_TEST_URL;

function uploadFile(originalname: string, buffer: Buffer): Express.Multer.File {
  return { originalname, buffer, size: buffer.length, fieldname: "file", encoding: "7bit", mimetype: "application/octet-stream",
    stream: Readable.from(buffer), destination: "", filename: "", path: "" };
}

test("isolated MySQL: upload, duplicate review, retry, withdrawal and approval", { skip: !testUrl }, async (t) => {
  const target = new URL(testUrl!);
  assert.equal(target.protocol, "mysql:");
  assert.equal(target.hostname, "127.0.0.1");
  assert.ok(target.port && target.port !== "3306");
  assert.match(target.pathname, /^\/arya_statement_csv_test(?:_\w+)?$/);
  process.env.DATABASE_URL = testUrl;
  process.env.JWT_SECRET = randomUUID();
  const { prisma } = await import("../src/lib/prisma.js");
  t.after(() => prisma.$disconnect());
  const [identity] = await prisma.$queryRaw<Array<{ currentDb: string; dataDir: string }>>`SELECT DATABASE() AS currentDb, @@datadir AS dataDir`;
  assert.equal(identity.currentDb, target.pathname.slice(1));
  assert.match(identity.dataDir, /[\\/]arya-csv-mysql-[^\\/]+[\\/]?$/);
  assert.equal(await prisma.user.count(), 0, "Use a freshly migrated isolated test database.");

  const operator = await prisma.user.create({ data: { fullName: "Test Operator", email: "operator@example.invalid", passwordHash: "unused" } });
  const approver = await prisma.user.create({ data: { fullName: "Test Approver", email: "approver@example.invalid", passwordHash: "unused" } });
  const account = await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "Test BCA", accountName: "Test Account", accountNo: "0123456789" } });
  const other = await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "Test BCA", accountName: "Other Account", accountNo: "0123456790" } });
  const service = await import("../src/modules/reconciliation/statement-upload/statement-upload.service.js");
  const upload = (name: string, bytes: Buffer, bankAccountId = account.id) => service.uploadStatement({ file: uploadFile(name, bytes), bankAccountId, userId: operator.id });
  const csv = statementCsv();

  await assert.rejects(upload("invalid.txt", csv), /Unsupported file format/);
  await assert.rejects(upload("spoof.csv", Buffer.from("not a bank statement")), /signature/);
  await assert.rejects(upload("spoof.xlsx", csv), /not a readable XLSX/);
  await assert.rejects(upload("wrong-account.csv", csv, other.id), /account number does not match/);
  await assert.rejects(upload("bad-balance.csv", statementCsv({ closing: "1,200.01" })), /Closing balance/);
  assert.equal(await prisma.bankStatementUploadAttempt.count(), 0);
  assert.equal(await prisma.bankTransaction.count(), 0);

  const concurrent = await Promise.all([upload("bad-balance.csv", csv), upload("concurrent.csv", csv)]);
  assert.deepEqual(concurrent.map(row => row.uploadResult.importedTransactions).sort(), [0, 3]);
  const initial = concurrent.find(row => row.statement)!;
  assert.equal(initial.uploadResult.balanceValidation, "PASSED");
  assert.equal(initial.transactions[0].sourceWorksheetRow, 8);
  assert.equal(initial.transactions[0].runningBalance, "1100.01");
  const renamed = await upload("renamed.csv", csv);
  assert.equal(renamed.uploadResult.duplicateTransactions, 3);
  assert.equal(renamed.uploadResult.sourceTotalCredit, "200.02");
  assert.equal(renamed.uploadResult.importedTotalCredit, "0.00");
  const attempt = await prisma.bankStatementUploadAttempt.findUniqueOrThrow({ where: { id: renamed.uploadResult.attemptId } });
  assert.equal(attempt.sourceClosingBalance?.toString(), "1200");
  assert.equal(attempt.statementUploadId, null);

  const overlap = statementCsv({ period: "02/01/2026 - 02/01/2026", opening: "1,200.02", rows: ['02/01,BIAYA ADM,0000,0.02 DB,"1,200.00"'], credit: '"Mutasi Kredit : 0.00",0' });
  assert.equal((await upload("overlap.csv", overlap)).uploadResult.duplicateTransactions, 1);
  assert.equal((await upload("other-account.csv", statementCsv({ account: other.accountNo }), other.id)).uploadResult.importedTransactions, 3);

  const book = new ExcelJS.Workbook();
  const ws = book.addWorksheet("Legacy");
  ws.addRows([["Informasi Rekening - Mutasi Rekening"], ["No. rekening", account.accountNo],
    ["Periode", "31/12/2025 - 31/12/2025"], ["Tanggal", "Keterangan", "Jumlah"], ["31/12", "BI-FAST CR", "100.01 CR"], [null, "TRANSFER DR 001 SAMPLE SENDER"]]);
  const cross = await upload("legacy.xlsx", Buffer.from(await book.xlsx.writeBuffer()));
  assert.equal(cross.uploadResult.possibleDuplicateTransactions, 1);
  assert.equal(cross.uploadResult.duplicateTransactions, 0);
  const review = cross.duplicates.find(row => row.matchType === "POSSIBLE")!;
  await assert.rejects(service.executeStatement(cross.statement!.id, operator.id), /POSSIBLE duplicate/);
  const resolved = await service.resolveDuplicate(cross.statement!.id, review.id, { decision: "DUPLICATE", reason: "Synthetic cross-format match" }, operator.id);
  assert.equal(resolved.statement?.totalTransaction, 0);
  assert.equal(resolved.duplicateSummary.resolvedDuplicate, 1);
  await service.withdrawStatement(cross.statement!.id, { reason: "Synthetic withdrawal" }, operator.id);
  await service.withdrawStatement(initial.statement!.id, { reason: "Synthetic withdrawal" }, operator.id);
  assert.equal((await upload("refreshed.csv", csv)).uploadResult.importedTransactions, 3);

  const uploadMenu = await prisma.menu.create({ data: { menuCode: STATEMENT_UPLOAD_APPROVAL_MENU_CODE, menuName: "Test Upload", menuType: "PAGE" } });
  const signMenu = await prisma.menu.create({ data: { menuCode: SIGN_APPROVAL_MENU_CODE, menuName: "Test Sign", menuType: "PAGE" } });
  const role = await prisma.role.create({ data: { roleCode: "TEST_SIGN", roleName: "Test Sign" } });
  await prisma.userRole.create({ data: { userId: approver.id, roleId: role.id } });
  await prisma.roleMenu.create({ data: { roleId: role.id, menuId: signMenu.id } });
  const uploadRole = await prisma.role.create({ data: { roleCode: "TEST_UPLOAD", roleName: "Test Upload" } });
  await prisma.userRole.create({ data: { userId: operator.id, roleId: uploadRole.id } });
  await prisma.roleMenu.create({ data: { roleId: uploadRole.id, menuId: uploadMenu.id } });
  await prisma.approvalConfig.create({ data: { menuId: uploadMenu.id, approvers: { create: { approverUserId: approver.id } } } });
  const event = await prisma.eventCode.create({ data: { code: "123", eventName: "Synthetic Donation" } });
  const flowCsv = statementCsv({ period: "03/01/2026 - 03/01/2026", opening: "0.00", closing: "2,246.00",
    rows: ['03/01,"TRSF E-BANKING CR 0301/FTSCY/AB123 1123.00 MEMO AND NAME",0042,"1,123.00 CR","1,123.00"',
      '03/01,"BI-FAST CR TRANSFER DR 001 TEST SENDER",0042,"1,123.00 CR","2,246.00"'],
    credit: '"Mutasi Kredit : 2,246.00",2', debit: '"Mutasi Debet : 0.00",0' });
  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const endpoint = `http://127.0.0.1:${address.port}/api/reconciliation/statement-upload/upload`;
  const authEndpoint = `http://127.0.0.1:${address.port}/api/auth`;
  const { env } = await import("../src/config/env.js");
  const password = `synthetic-${randomUUID()}`;
  const bcrypt = (await import("bcryptjs")).default;
  await prisma.user.update({ where: { id: operator.id }, data: { passwordHash: await bcrypt.hash(password, 4) } });
  const login = (remember: boolean) => fetch(`${authEndpoint}/login`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: env.frontendOrigin },
    body: JSON.stringify({ email: operator.email, password, remember })
  });
  const loginResponse = await login(false);
  assert.equal(loginResponse.status, 200);
  assert.equal(Object.hasOwn(await loginResponse.json(), "token"), false);
  const setCookie = loginResponse.headers.get("set-cookie")!;
  assert.match(setCookie, /HttpOnly; SameSite=Strict/i);
  assert.doesNotMatch(setCookie, /Max-Age/i);
  assert.match((await login(true)).headers.get("set-cookie")!, /Max-Age=\d+/i);
  const cookie = setCookie.split(";", 1)[0];
  assert.equal((await fetch(`${authEndpoint}/me`, { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await fetch(`${authEndpoint}/logout`, { method: "POST", headers: { Cookie: cookie } })).status, 403);
  assert.equal((await fetch(`${authEndpoint}/logout`, { method: "POST", headers: { Cookie: cookie, Origin: "https://other.example.invalid" } })).status, 403);
  const logoutResponse = await fetch(`${authEndpoint}/logout`, { method: "POST", headers: { Cookie: cookie, Origin: env.frontendOrigin } });
  assert.equal(logoutResponse.status, 200);
  assert.match(logoutResponse.headers.get("set-cookie")!, /^arya_session=;/);
  const auth = (sub: string) => ({ Authorization: `Bearer ${jwt.sign({ sub }, process.env.JWT_SECRET!)}` });
  const form = new FormData();
  form.append("bankAccountId", account.id);
  form.append("file", new Blob([new Uint8Array(flowCsv)], { type: "text/csv" }), "approval.csv");
  assert.equal((await fetch(endpoint, { method: "POST", body: form })).status, 401);
  assert.equal((await fetch(endpoint, { method: "POST", headers: auth(approver.id), body: form })).status, 403);
  const response = await fetch(endpoint, { method: "POST", headers: auth(operator.id), body: form });
  assert.equal(response.status, 201);
  const flow = await response.json() as Awaited<ReturnType<typeof upload>>;
  assert.equal(flow.uploadResult.importedTransactions, 2);
  const transaction = flow.transactions[0];
  const finalEventEndpoint = `http://127.0.0.1:${address.port}/api/reconciliation/statement-upload/${flow.statement!.id}/transactions/${transaction.id}/final-event`;
  const finalEventBody = JSON.stringify({ eventCodeId: event.id, remark: "Synthetic review" });
  assert.equal((await fetch(finalEventEndpoint, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: finalEventBody })).status, 401);
  assert.equal((await fetch(finalEventEndpoint, { method: "PATCH", headers: { ...auth(approver.id), "Content-Type": "application/json" }, body: finalEventBody })).status, 403);
  assert.equal(transaction.suggestedEventCodeId, event.id);
  assert.equal(transaction.senderName, null);
  await service.updateFinalEvent(flow.statement!.id, transaction.id, { eventCodeId: event.id, eventCodeChildId: null, eventCampaignId: null, remark: "Synthetic review" }, operator.id);
  await assert.rejects(service.executeStatement(flow.statement!.id, operator.id), /require a sender name/);
  await service.updateSenderName(flow.statement!.id, transaction.id,
    { senderName: "Synthetic Manual Sender", reason: "Verified by operator" }, operator.id);
  await service.executeStatement(flow.statement!.id, operator.id);
  const approval = await prisma.reconciliationApproval.findUniqueOrThrow({ where: { statementUploadId: flow.statement!.id }, include: { approvers: true } });
  assert.equal(approval.status, "PENDING");
  assert.equal(approval.approvers.length, 1);
  const { approveSignApproval } = await import("../src/modules/approval/sign-approval/sign-approval.service.js");
  await prisma.role.update({ where: { id: role.id }, data: { activeFlag: false } });
  await assert.rejects(approveSignApproval(approval.id, { remark: "Permission revoked" }, approver.id), /Access denied for menu APPROVAL_SIGN/);
  assert.equal((await prisma.reconciliationApproval.findUniqueOrThrow({ where: { id: approval.id } })).status, "PENDING");
  await prisma.role.update({ where: { id: role.id }, data: { activeFlag: true } });
  assert.equal((await approveSignApproval(approval.id, { remark: "Synthetic approval" }, approver.id)).status, "APPROVED");
  const finalized = await prisma.bankTransaction.findUniqueOrThrow({ where: { id: transaction.id } });
  assert.equal(finalized.status, "FINALIZED");
  assert.equal(finalized.senderName, null);
  assert.equal(finalized.operatorSenderName, "Synthetic Manual Sender");
  assert.ok(finalized.memberIdentityId);
  const discoveredSender = await prisma.memberIdentity.findUniqueOrThrow({ where: { id: finalized.memberIdentityId } });
  assert.equal(discoveredSender.verificationStatus, "UNVERIFIED");
  assert.equal(discoveredSender.memberId, null);
  const identified = await prisma.bankTransaction.findUniqueOrThrow({ where: { id: flow.transactions[1].id }, include: { memberIdentity: true } });
  assert.equal(identified.memberIdentity?.verificationStatus, "UNVERIFIED");
  assert.equal(identified.memberIdentity?.memberId, null);
  assert.equal(finalized.runningBalance?.toString(), "1123");
  assert.equal(finalized.description, transaction.description);
  const { getTransactionInquiryDetail } = await import("../src/modules/reconciliation/transaction-inquiry/transaction-inquiry.service.js");
  assert.ok(await getTransactionInquiryDetail(transaction.id));
  const { executeEditIncome, getEditIncomeDetail } = await import("../src/modules/reconciliation/edit-income/edit-income.service.js");
  assert.ok(await getEditIncomeDetail(flow.statement!.id));
  const { executeEditIncomeSchema } = await import("../src/modules/reconciliation/edit-income/edit-income.schema.js");
  const correction = executeEditIncomeSchema.parse({ corrections: [{ action: "MODIFIED", transactionId: transaction.id,
    eventCodeId: event.id, remark: "Corrected review note" }] });
  await executeEditIncome(flow.statement!.id, correction, operator.id);
  assert.equal((await approveSignApproval(approval.id, { remark: "Synthetic correction approval" }, approver.id)).status, "APPROVED");
  const corrected = await prisma.bankTransaction.findUniqueOrThrow({ where: { id: transaction.id } });
  assert.equal(corrected.remark, "Corrected review note");
  assert.equal(corrected.evidenceFingerprint, finalized.evidenceFingerprint);
  assert.equal(corrected.sourceWorksheetRow, finalized.sourceWorksheetRow);
  assert.equal(corrected.branchCode, finalized.branchCode);
  assert.equal(corrected.description, finalized.description);
  assert.equal(corrected.runningBalance?.toString(), finalized.runningBalance?.toString());

  const { getTimeBasedMonitoringWorkspace } = await import("../src/modules/monitoring/time-based/time-based-monitoring.service.js");
  const { getCampaignMonitoringWorkspace } = await import("../src/modules/monitoring/campaign/campaign-monitoring.service.js");
  assert.ok(await getTimeBasedMonitoringWorkspace({ timelinePage: 1, timelinePageSize: 10, timelineFilter: "ALL" }));
  assert.ok(await getCampaignMonitoringWorkspace({}));
});
