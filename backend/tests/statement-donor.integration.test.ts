import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { test } from "node:test";
import { SIGN_APPROVAL_MENU_CODE, STATEMENT_UPLOAD_APPROVAL_MENU_CODE } from "../src/constants/approval.js";
import { statementCsv } from "./statement-csv-fixture.js";

const testUrl = process.env.ARYA_STATEMENT_DONOR_TEST_URL;

test("isolated MySQL: donor suggestion, manual choice, resubmission and inquiry ownership", { skip: !testUrl }, async (t) => {
  const target = new URL(testUrl!);
  assert.equal(target.protocol, "mysql:");
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.port, "33426");
  assert.equal(target.pathname, "/arya_statement_csv_test_donor");
  process.env.DATABASE_URL = testUrl;
  process.env.JWT_SECRET = randomUUID();
  const { prisma } = await import("../src/lib/prisma.js");
  t.after(() => prisma.$disconnect());
  const [identity] = await prisma.$queryRaw<Array<{ db: string; dir: string }>>`SELECT DATABASE() AS db, @@datadir AS dir`;
  assert.equal(identity.db, "arya_statement_csv_test_donor");
  assert.match(identity.dir, /[\\/]arya-csv-mysql-donor-[^\\/]+[\\/]?$/);
  assert.equal(await prisma.user.count(), 0);

  const maker = await prisma.user.create({ data: { fullName: "Maker", email: "donor-maker@example.invalid", passwordHash: "unused" } });
  const checker = await prisma.user.create({ data: { fullName: "Checker", email: "donor-checker@example.invalid", passwordHash: "unused" } });
  const alice = await prisma.member.create({ data: { memberCode: "ALICE", memberName: "TEST DONOR ALICE" } });
  const bob = await prisma.member.create({ data: { memberCode: "BOB", memberName: "OTHER MEMBER" } });
  const account = await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "BCA", accountName: "Synthetic", accountNo: "0123456789" } });
  const event = await prisma.eventCode.create({ data: { code: "101", eventName: "Synthetic STANDARD", eventType: "STANDARD" } });
  const uploadMenu = await prisma.menu.create({ data: { menuCode: STATEMENT_UPLOAD_APPROVAL_MENU_CODE, menuName: "Upload", menuType: "PAGE" } });
  const signMenu = await prisma.menu.create({ data: { menuCode: SIGN_APPROVAL_MENU_CODE, menuName: "Sign", menuType: "PAGE" } });
  const makerRole = await prisma.role.create({ data: { roleCode: "DONOR_MAKER", roleName: "Maker" } });
  const checkerRole = await prisma.role.create({ data: { roleCode: "DONOR_CHECKER", roleName: "Checker" } });
  await prisma.userRole.createMany({ data: [{ userId: maker.id, roleId: makerRole.id }, { userId: checker.id, roleId: checkerRole.id }] });
  await prisma.roleMenu.createMany({ data: [{ roleId: makerRole.id, menuId: uploadMenu.id },
    { roleId: makerRole.id, menuId: signMenu.id }, { roleId: checkerRole.id, menuId: signMenu.id }] });
  await prisma.approvalConfig.create({ data: { menuId: uploadMenu.id, approvers: { create: [
    { approverUserId: maker.id }, { approverUserId: checker.id }
  ] } } });

  const csv = statementCsv({ period: "04/01/2026 - 04/01/2026", opening: "0.00",
    rows: [
      '04/01,"BI-FAST CR TRANSFER DR 001 TEST DONOR ALICE",0042,100.00 CR,100.00',
      '04/01,"BI-FAST CR TRANSFER DR 001 SECOND PAYER",0042,100.00 CR,200.00',
      '04/01,"BI-FAST CR TRANSFER DR 001 THIRD PAYER",0042,100.00 CR,300.00'
    ], credit: '"Mutasi Kredit : 300.00",3', debit: '"Mutasi Debet : 0.00",0', closing: "300.00" });
  const file: Express.Multer.File = { originalname: "donor.csv", buffer: csv, size: csv.length, fieldname: "file",
    encoding: "7bit", mimetype: "text/csv", stream: Readable.from(csv), destination: "", filename: "", path: "" };
  const service = await import("../src/modules/reconciliation/statement-upload/statement-upload.service.js");
  const uploaded = await service.uploadStatement({ file, bankAccountId: account.id, userId: maker.id });
  const statementId = uploaded.statement!.id;
  assert.equal(uploaded.transactions.length, 3);
  assert.equal(uploaded.transactions[0].donor?.id, alice.id);
  assert.equal(uploaded.transactions[0].donorSource, "AUTO");
  assert.equal(uploaded.transactions[1].donor, null);
  assert.equal((await service.updateDonor(statementId, uploaded.transactions[1].id, bob.id, maker.id)).transactions[1].donorSource, "MANUAL");
  for (const row of uploaded.transactions) await service.updateFinalEvent(statementId, row.id, { eventCodeId: event.id }, maker.id);
  await service.executeStatement(statementId, maker.id);
  const rows = await prisma.bankTransaction.findMany({ where: { statementUploadId: statementId },
    orderBy: { rowNo: "asc" }, include: { memberIdentity: true } });
  assert.deepEqual(rows.map(row => row.memberIdentity?.memberId), [alice.id, bob.id, null]);
  assert.deepEqual(rows.map(row => row.memberIdentity?.verificationStatus), ["VERIFIED", "VERIFIED", "UNVERIFIED"]);
  const approval = await prisma.reconciliationApproval.findUniqueOrThrow({ where: { statementUploadId: statementId } });
  const { rejectSignApproval, approveSignApproval } = await import("../src/modules/approval/sign-approval/sign-approval.service.js");
  assert.equal((await rejectSignApproval(approval.id, { remark: "Review donor choice" }, checker.id)).status, "REJECTED");
  await service.updateDonor(statementId, rows[1].id, alice.id, maker.id);
  await service.executeStatement(statementId, maker.id);
  assert.equal((await prisma.memberIdentity.findUniqueOrThrow({ where: { id: rows[1].memberIdentityId! } })).memberId, alice.id);
  assert.equal(await prisma.memberIdentityHistory.count({ where: { memberIdentityId: rows[1].memberIdentityId!, action: "MOVE" } }), 1);
  assert.equal((await approveSignApproval(approval.id, { remark: "Approved donor review" }, checker.id)).status, "APPROVED");
  const { getTransactionInquiryDetail } = await import("../src/modules/reconciliation/transaction-inquiry/transaction-inquiry.service.js");
  const detail = await getTransactionInquiryDetail(rows[0].id);
  assert.equal(detail.transaction.member?.memberId, alice.id);
  assert.equal((await getTransactionInquiryDetail(rows[2].id)).transaction.member, null);
  assert.equal(await prisma.bankTransaction.count({ where: { statementUploadId: statementId, status: "FINALIZED" } }), 3);
});
