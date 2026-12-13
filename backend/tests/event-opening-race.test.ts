import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

const testUrl = process.env.ARYA_EVENT_OPENING_TEST_URL;

test("isolated MySQL: opening edit races against approval posting and STANDARD carry transfer", { skip: !testUrl }, async t => {
  const target = new URL(testUrl!);
  assert.equal(target.protocol, "mysql:");
  assert.equal(target.hostname, "127.0.0.1");
  assert.ok(target.port && target.port !== "3306");
  assert.match(target.pathname, /^\/arya_event_opening_test_\w+$/);
  process.env.DATABASE_URL = testUrl;
  process.env.JWT_SECRET = randomUUID();
  const { prisma } = await import("../src/lib/prisma.js");
  t.after(() => prisma.$disconnect());
  const [identity] = await prisma.$queryRaw<Array<{ currentDb: string; dataDir: string }>>`SELECT DATABASE() AS currentDb, @@datadir AS dataDir`;
  assert.equal(identity.currentDb, target.pathname.slice(1));
  assert.match(identity.dataDir, /[\\/]arya-csv-mysql-[^\\/]+[\\/]?$/);
  assert.equal(await prisma.user.count(), 0, "Use a freshly migrated isolated test database.");

  const { currentBusinessDayValue } = await import("../src/lib/business-time.js");
  const today = currentBusinessDayValue();
  const day = (text: string) => new Date(`${text}T00:00:00.000Z`);
  const operator = await prisma.user.create({ data: { fullName: "Race Operator", email: "race-operator@example.invalid", passwordHash: "unused" } });
  const approver = await prisma.user.create({ data: { fullName: "Race Approver", email: "race-approver@example.invalid", passwordHash: "unused" } });
  const bank = await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "Synthetic Bank", accountName: "Synthetic Account", accountNo: "1234567890", openingBalance: "777.00", openingBalanceDate: day("2026-12-31") } });
  const { eventCodeExecuteSchema } = await import("../src/modules/configuration/event-code/event-code.schema.js");
  const { executeEventCodeChanges } = await import("../src/modules/configuration/event-code/event-code.service.js");
  const { loadEventFinancialBalances } = await import("../src/modules/configuration/event-code/event-opening-balance.js");
  const { approveSignApproval } = await import("../src/modules/approval/sign-approval/sign-approval.service.js");
  const value = (code: string, openingBalance: string, openingBalanceDate: string) => ({ code, eventName: `Synthetic ${code}`,
    category: null, eventType: "STANDARD", description: null, activeFlag: true, openingBalance,
    openingBalanceDate, openingBalanceRemark: "Synthetic opening evidence" });

  // Scenario A: an opening edit races the approval that finalizes movements and locks the opening.
  const eventA = (await executeEventCodeChanges(eventCodeExecuteSchema.parse({ creates: [value("910", "1000.00", "2027-01-01")] }), operator.id)).items.find(row => row.code === "910")!;
  const statement = await prisma.bankStatementUpload.create({ data: { bankAccountId: bank.id, fileName: "race-approval.csv", uploadedById: operator.id,
    periodFrom: day("2027-01-01"), periodTo: day("2027-01-31"), status: "CHECK" } });
  const row = await prisma.bankTransaction.create({ data: { statementUploadId: statement.id, rowNo: 1,
    transactionDate: day("2027-01-01"), transactionType: "DB", originalAmount: "-10.00", eventCodeId: eventA.id, status: "CHECK" } });
  const approval = await prisma.reconciliationApproval.create({ data: { statementUploadId: statement.id, submittedById: operator.id,
    approvers: { create: { userId: approver.id } } } });
  const editA = () => executeEventCodeChanges(eventCodeExecuteSchema.parse({ updates: [{ id: eventA.id,
    input: { ...value("910", "2000.00", "2027-01-01"), openingBalanceRemark: "Race corrected prior books" } }] }), operator.id);
  const [editResult, approveResult] = await Promise.allSettled([editA(), approveSignApproval(approval.id, { remark: "Approve synthetic race expense" }, approver.id)]);
  assert.equal(approveResult.status, "fulfilled", `Approval posting must survive the race through its retry wrapper. Reason: ${approveResult.status === "rejected" ? String(approveResult.reason) : "none"}`);
  if (approveResult.status === "fulfilled") assert.equal(approveResult.value.status, "APPROVED");
  assert.equal((await prisma.bankTransaction.findUniqueOrThrow({ where: { id: row.id } })).status, "FINALIZED");
  const afterA = await prisma.eventCode.findUniqueOrThrow({ where: { id: eventA.id } });
  assert.ok(afterA.openingBalanceLockedAt, "The used opening must be locked after posting regardless of race order.");
  if (editResult.status === "fulfilled") {
    assert.equal(afterA.openingBalance?.toFixed(2), "2000.00");
    assert.equal(await prisma.eventOpeningBalanceHistory.count({ where: { eventCodeId: eventA.id } }), 2);
  } else {
    assert.equal(afterA.openingBalance?.toFixed(2), "1000.00");
    assert.match(String(editResult.reason), /locked|finalized event transactions/);
  }
  const [balanceA] = await loadEventFinancialBalances(prisma, [eventA.id], day("2027-01-01"), day("2027-01-31"));
  assert.equal(balanceA.closingBalance, afterA.openingBalance!.minus(10).toFixed(2));
  await assert.rejects(executeEventCodeChanges(eventCodeExecuteSchema.parse({ updates: [{ id: eventA.id,
    input: { ...value("910", "3000.00", "2027-01-01"), openingBalanceRemark: "Post-lock change attempt" } }] }), operator.id), /locked/);

  // Scenario B: an opening edit races a STANDARD Carry Transfer that locks the same opening.
  const { createCarryTransfer } = await import("../src/modules/member/time-based/member-carry-transfer.service.js");
  const memberMenu = await prisma.menu.create({ data: { menuCode: "MEMBER_DATA", menuName: "Member Data", menuType: "PAGE" } });
  const memberRole = await prisma.role.create({ data: { roleCode: "RACE_MEMBER", roleName: "Race Member" } });
  await prisma.userRole.create({ data: { userId: operator.id, roleId: memberRole.id } });
  await prisma.roleMenu.create({ data: { roleId: memberRole.id, menuId: memberMenu.id } });
  const timeEvent = await prisma.eventCode.create({ data: { code: "911", eventName: "Synthetic Race Time", eventType: "TIME_BASED",
    openingBalance: "0.00", openingBalanceDate: day(today), openingBalanceRemark: "Synthetic opening" } });
  const eventB = (await executeEventCodeChanges(eventCodeExecuteSchema.parse({ creates: [value("912", "500.00", today)] }), operator.id)).items.find(row => row.code === "912")!;
  const member = await prisma.member.create({ data: { memberCode: "SYN-RACE", memberName: "Synthetic Race Donor" } });
  const subscription = await prisma.memberEventSubscription.create({ data: { memberId: member.id, eventCodeId: timeEvent.id } });
  await prisma.memberEventBalanceLedger.create({ data: { subscriptionId: subscription.id, entryType: "PAYMENT", entryStatus: "ACTIVE",
    amountDelta: "100000.00", effectiveDate: day(today), postingSequence: 1n, createdById: operator.id, remark: "Synthetic carry funding" } });
  const editB = () => executeEventCodeChanges(eventCodeExecuteSchema.parse({ updates: [{ id: eventB.id,
    input: { ...value("912", "600.00", today), openingBalanceRemark: "Race corrected STANDARD opening" } }] }), operator.id);
  const transferB = () => createCarryTransfer(member.id, subscription.id, { destinationStandardEventId: eventB.id, amount: "50000.00",
    reason: "Synthetic donor consent reference", idempotencyKey: randomUUID() }, operator.id);
  const [editBResult, transferResult] = await Promise.allSettled([editB(), transferB()]);
  assert.equal(transferResult.status, "fulfilled", `The internal movement must survive the race through its retry wrapper. Reason: ${transferResult.status === "rejected" ? String(transferResult.reason) : "none"}`);
  const afterB = await prisma.eventCode.findUniqueOrThrow({ where: { id: eventB.id } });
  assert.ok(afterB.openingBalanceLockedAt, "A posted internal movement must lock the destination opening.");
  if (editBResult.status === "fulfilled") assert.equal(afterB.openingBalance?.toFixed(2), "600.00");
  else {
    assert.equal(afterB.openingBalance?.toFixed(2), "500.00");
    assert.match(String(editBResult.reason), /locked|finalized event transactions/);
  }
  if (transferResult.status === "fulfilled") {
    assert.equal(transferResult.value.source.carryAfter, "50000.00");
    const allocation = await prisma.standardFundAllocation.findUniqueOrThrow({ where: { carryTransferId: transferResult.value.transfer.transferId } });
    assert.equal(allocation.amountDelta.toFixed(2), "50000.00");
    assert.equal(await prisma.bankTransaction.count(), 1, "Internal movement must never create a bank transaction.");
  }
  await assert.rejects(executeEventCodeChanges(eventCodeExecuteSchema.parse({ updates: [{ id: eventB.id,
    input: { ...value("912", "700.00", today), openingBalanceRemark: "Post-lock change attempt" } }] }), operator.id), /locked/);
  const { getCarryTransfers } = await import("../src/modules/member/time-based/member-carry-transfer.service.js");
  const history = await getCarryTransfers(member.id, { page: 1, pageSize: 25 });
  assert.equal(history.rows[0].isReversible, true);
});