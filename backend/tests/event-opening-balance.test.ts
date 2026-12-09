import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import jwt from "jsonwebtoken";

const testUrl = process.env.ARYA_EVENT_OPENING_TEST_URL;

test("isolated MySQL: event opening configuration, audit, locking, balances and permissions", { skip: !testUrl }, async t => {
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

  const operator = await prisma.user.create({ data: { fullName: "Opening Operator", email: "opening-operator@example.invalid", passwordHash: "unused" } });
  const outsider = await prisma.user.create({ data: { fullName: "No Permission", email: "opening-outsider@example.invalid", passwordHash: "unused" } });
  const approver = await prisma.user.create({ data: { fullName: "Opening Approver", email: "opening-approver@example.invalid", passwordHash: "unused" } });
  const bank = await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "Synthetic Bank", accountName: "Synthetic Account", accountNo: "1234567890", openingBalance: "777.00", openingBalanceDate: new Date("2026-01-01T00:00:00Z") } });
  const { eventCodeExecuteSchema } = await import("../src/modules/configuration/event-code/event-code.schema.js");
  const { executeEventCodeChanges, listEventCodes, getEventOpeningBalanceHistory } = await import("../src/modules/configuration/event-code/event-code.service.js");
  const value = (code: string, eventType: string, openingBalance?: string | null) => ({ code, eventName: `Synthetic ${eventType} ${code}`,
    category: null, eventType, description: null, activeFlag: true, openingBalance: openingBalance ?? null,
    openingBalanceDate: openingBalance == null ? null : "2027-01-01", openingBalanceRemark: openingBalance == null ? null : "Imported prior books" });
  assert.throws(() => eventCodeExecuteSchema.parse({ creates: [value("901", "STANDARD", "123456789012345678.00")] }), /Opening Balance/);
  await assert.rejects(executeEventCodeChanges(eventCodeExecuteSchema.parse({ creates: [{ ...value("901", "STANDARD", "1.00"), openingBalanceDate: null }] }), operator.id), /supplied together/);
  await assert.rejects(executeEventCodeChanges(eventCodeExecuteSchema.parse({ creates: [{ ...value("901", "STANDARD", "1.00"), openingBalanceRemark: null }] }), operator.id), /Remark is required/);
  const created = await executeEventCodeChanges(eventCodeExecuteSchema.parse({ creates: [
    value("901", "STANDARD", "1000.25"), value("902", "TIME_BASED", "0"),
    value("903", "CAMPAIGN", "-50.05"), value("904", "ITEM_SALE", "500.00"), value("905", "STANDARD")
  ] }), operator.id);
  const byCode = new Map(created.items.map(row => [row.code, row]));
  const standard = byCode.get("901")!, time = byCode.get("902")!, campaign = byCode.get("903")!, item = byCode.get("904")!, unconfigured = byCode.get("905")!;
  assert.equal(time.openingBalance, "0.00");
  assert.equal(campaign.openingBalance, "-50.05");
  assert.equal(unconfigured.openingBalance, null);
  assert.equal(await prisma.eventOpeningBalanceHistory.count(), 4);
  await assert.rejects(executeEventCodeChanges(eventCodeExecuteSchema.parse({ updates: [{ id: standard.id,
    input: { ...value("901", "STANDARD", "1100.25"), openingBalanceRemark: undefined } }] }), operator.id), /Remark must be supplied/);
  const updated = await executeEventCodeChanges(eventCodeExecuteSchema.parse({ updates: [{ id: standard.id,
    input: { ...value("901", "STANDARD", "1200.25"), openingBalanceRemark: "Corrected prior books" } }] }), operator.id);
  assert.equal(updated.items.find(row => row.id === standard.id)?.openingBalance, "1200.25");
  const audit = await getEventOpeningBalanceHistory(standard.id, 1);
  assert.equal(audit.total, 2);
  assert.deepEqual([audit.items[0].beforeBalance, audit.items[0].afterBalance, audit.items[0].changedBy.id], ["1000.25", "1200.25", operator.id]);

  const { loadEventFinancialBalances } = await import("../src/modules/configuration/event-code/event-opening-balance.js");
  const day = (text: string) => new Date(`${text}T00:00:00.000Z`);
  const ids = [standard.id, time.id, campaign.id, item.id, unconfigured.id];
  const balance = async (from: string, to: string) => new Map((await loadEventFinancialBalances(prisma, ids, day(from), day(to))).map(row => [row.eventCodeId, row]));
  const empty = await balance("2027-01-01", "2027-01-31");
  assert.deepEqual([empty.get(standard.id)?.periodOpening, empty.get(standard.id)?.closingBalance], ["1200.25", "1200.25"]);
  assert.equal(empty.get(time.id)?.closingBalance, "0.00");
  assert.equal(empty.get(unconfigured.id)?.status, "UNCONFIGURED");
  assert.equal((await balance("2026-12-01", "2026-12-31")).get(standard.id)?.status, "NOT_STARTED");

  const statement = await prisma.bankStatementUpload.create({ data: { bankAccountId: bank.id, fileName: "opening-approval.csv", uploadedById: operator.id,
    periodFrom: day("2027-01-01"), periodTo: day("2027-01-31"), status: "CHECK" } });
  for (const [index, event] of [standard, time, campaign, item].entries()) {
    await prisma.bankTransaction.create({ data: { statementUploadId: statement.id, rowNo: index + 1,
      transactionDate: day("2027-01-01"), transactionType: "DB", originalAmount: "-10.00", eventCodeId: event.id, status: "CHECK" } });
  }
  const approval = await prisma.reconciliationApproval.create({ data: { statementUploadId: statement.id, submittedById: operator.id,
    approvers: { create: { userId: approver.id } } } });
  const { approveSignApproval } = await import("../src/modules/approval/sign-approval/sign-approval.service.js");
  assert.equal((await approveSignApproval(approval.id, { remark: "Approve synthetic expenses" }, approver.id)).status, "APPROVED");
  assert.equal(await prisma.eventCode.count({ where: { id: { in: ids.slice(0, 4) }, openingBalanceLockedAt: { not: null } } }), 4);
  await assert.rejects(executeEventCodeChanges(eventCodeExecuteSchema.parse({ updates: [{ id: standard.id,
    input: { ...value("901", "STANDARD", "1300.25"), openingBalanceRemark: "Forbidden change" } }] }), operator.id), /locked/);
  assert.equal(await prisma.bankAccount.findUniqueOrThrow({ where: { id: bank.id } }).then(row => row.openingBalance?.toFixed(2)), "777.00");
  assert.equal(await prisma.memberEventSubscription.count(), 0);
  assert.equal(await prisma.memberEventCoverage.count(), 0);
  assert.equal(await prisma.memberEventCampaignAllocation.count(), 0);
  assert.equal(await prisma.itemSalePurchase.count(), 0);
  assert.equal(await prisma.itemSaleInventoryMovement.count(), 0);

  const otherStatement = await prisma.bankStatementUpload.create({ data: { bankAccountId: bank.id, fileName: "opening-movements.csv", uploadedById: operator.id, status: "FINALIZED" } });
  const add = (eventCodeId: string, date: string, amount: string, status = "FINALIZED", excluded = false) =>
    prisma.bankTransaction.create({ data: { statementUploadId: otherStatement.id, transactionDate: day(date), transactionType: amount.startsWith("-") ? "DB" : "CR",
      originalAmount: amount, eventCodeId, status, reconciliationExcludedAt: excluded ? new Date() : null } });
  await add(standard.id, "2026-12-31", "100.00");
  await add(standard.id, "2027-01-01", "500.00");
  const moved = await add(standard.id, "2027-01-05", "-20.00");
  await add(standard.id, "2027-01-06", "-40.00");
  await add(standard.id, "2027-01-07", "999.00", "CHECK");
  await add(standard.id, "2027-01-08", "-100.00", "FINALIZED", true);
  await add(standard.id, "2027-02-01", "100.00");
  await add(standard.id, "2027-02-03", "-40.00");
  const withdrawn = await prisma.bankStatementUpload.create({ data: { bankAccountId: bank.id, fileName: "withdrawn.csv", uploadedById: operator.id, status: "WITHDRAWN" } });
  await prisma.bankTransaction.create({ data: { statementUploadId: withdrawn.id, transactionDate: day("2027-01-10"), transactionType: "CR",
    originalAmount: "1000.00", eventCodeId: standard.id, status: "FINALIZED" } });
  const january = await balance("2027-01-01", "2027-01-31");
  assert.deepEqual([january.get(standard.id)?.periodOpening, january.get(standard.id)?.income, january.get(standard.id)?.expense, january.get(standard.id)?.closingBalance],
    ["1200.25", "500.00", "70.00", "1630.25"]);
  assert.equal(january.get(time.id)?.closingBalance, "-10.00");
  const partial = (await balance("2026-12-01", "2027-01-31")).get(standard.id);
  assert.equal(partial?.status, "PARTIAL_PERIOD");
  assert.equal(partial?.periodOpening, null);
  assert.equal(partial?.closingBalance, "1630.25");
  await prisma.bankStatementUpload.update({ where: { id: otherStatement.id }, data: { status: "CHECK" } });
  assert.equal((await balance("2027-01-01", "2027-01-31")).get(standard.id)?.closingBalance, "1630.25");
  await prisma.bankStatementUpload.update({ where: { id: otherStatement.id }, data: { status: "FINALIZED" } });
  const february = await balance("2027-02-01", "2027-02-28");
  assert.deepEqual([february.get(standard.id)?.periodOpening, february.get(standard.id)?.income, february.get(standard.id)?.expense, february.get(standard.id)?.closingBalance],
    ["1630.25", "100.00", "40.00", "1690.25"]);
  await prisma.bankTransaction.update({ where: { id: moved.id }, data: { eventCodeId: campaign.id } });
  const corrected = await balance("2027-01-01", "2027-01-31");
  assert.equal(corrected.get(standard.id)?.closingBalance, "1650.25");
  assert.equal(corrected.get(campaign.id)?.closingBalance, "-80.05");
  await add(unconfigured.id, "2027-01-10", "-5.00");
  assert.equal((await balance("2027-01-01", "2027-01-31")).get(unconfigured.id)?.status, "UNCONFIGURED");
  await assert.rejects(executeEventCodeChanges(eventCodeExecuteSchema.parse({ updates: [{ id: unconfigured.id,
    input: { ...value("905", "STANDARD", "50.00"), openingBalanceDate: "2027-01-01" } }] }), operator.id), /finalized event transactions/);
  const laterBaseline = await executeEventCodeChanges(eventCodeExecuteSchema.parse({ updates: [{ id: unconfigured.id,
    input: { ...value("905", "STANDARD", "50.00"), openingBalanceDate: "2027-02-01" } }] }), operator.id);
  assert.equal(laterBaseline.items.find(row => row.id === unconfigured.id)?.openingBalance, "50.00");
  assert.equal((await balance("2027-02-01", "2027-02-28")).get(unconfigured.id)?.closingBalance, "50.00");
  assert.equal((await listEventCodes()).find(row => row.id === standard.id)?.openingBalanceLockedAt != null, true);

  const menu = await prisma.menu.create({ data: { menuCode: "CONFIG_EVENT_CODE", menuName: "Event Codes", menuType: "PAGE" } });
  const role = await prisma.role.create({ data: { roleCode: "OPENING_CONFIG", roleName: "Opening Config" } });
  await prisma.userRole.create({ data: { userId: operator.id, roleId: role.id } });
  await prisma.roleMenu.create({ data: { roleId: role.id, menuId: menu.id } });
  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const endpoint = `http://127.0.0.1:${address.port}/api/configuration/event-codes`;
  const auth = (userId: string) => ({ Authorization: `Bearer ${jwt.sign({ sub: userId }, process.env.JWT_SECRET!)}` });
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(`${endpoint}/execute`, { method: "POST", headers: { ...auth(outsider.id), "Content-Type": "application/json" }, body: JSON.stringify({ creates: [value("999", "STANDARD", "1")] }) })).status, 403);
  const historyResponse = await fetch(`${endpoint}/${standard.id}/opening-balance-history`, { headers: auth(operator.id) });
  assert.equal(historyResponse.status, 200);
  assert.equal((await historyResponse.json() as { total: number }).total, 2);
});
