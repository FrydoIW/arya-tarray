import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

const testUrl = process.env.ARYA_EVENT_PROFIT_TEST_URL;

test("isolated MySQL preserves historical event profit, bank cash, and PDF totals", { skip: !testUrl }, async (t) => {
  const target = new URL(testUrl!);
  assert.equal(target.protocol, "mysql:");
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.port, "33426");
  assert.match(target.pathname, /^\/arya_event_profit_test(?:_[0-9a-f]{8})?$/);
  process.env.DATABASE_URL = target.href;
  process.env.JWT_SECRET = randomUUID();
  const { prisma } = await import("../src/lib/prisma.js");
  t.after(() => prisma.$disconnect());
  const [identity] = await prisma.$queryRaw<Array<{ db: string; host: string; port: number; dataDir: string }>>`
    SELECT DATABASE() AS db, @@hostname AS host, @@port AS port, @@datadir AS dataDir`;
  assert.equal(identity.db, target.pathname.slice(1));
  assert.equal(Number(identity.port), 33426);
  assert.match(identity.dataDir, /arya-event-profit-mysql-[a-z0-9]+[\\/]data[\\/]?$/i);
  assert.equal(await prisma.user.count(), 0);
  assert.equal(await prisma.bankTransaction.count(), 0);
  assert.equal(await prisma.eventCode.count(), 0);
  const admin = await prisma.user.create({
    data: {
      email: "event-profit-test@example.test",
      fullName: "Event Profit Test",
      passwordHash: randomUUID(),
      userRoles: {
        create: {
          role: {
            create: {
              roleCode: "ADMIN",
              roleName: "Test administrator",
              roleMenus: {
                create: ["CONFIG_EVENT_CODE", "RECON_TRANSACTION_INQUIRY"].map((menuCode) => ({
                  menu: { create: { menuCode, menuName: menuCode, menuType: "PAGE" } }
                }))
              }
            }
          }
        }
      }
    }
  });
  const { executeEventCodeChanges } = await import("../src/modules/configuration/event-code/event-code.service.js");
  const { getEventProfitReport } = await import("../src/modules/reconciliation/transaction-inquiry/event-profit-report.service.js");
  const { buildEventProfitPdf } = await import("../src/modules/reconciliation/transaction-inquiry/event-profit-report.pdf.js");
  const { getBankAccountWorkspace } = await import("../src/modules/configuration/bank-account/bank-account.service.js");
  const { getFinancialIntegrityPreview } = await import("../src/modules/reconciliation/transaction-inquiry/financial-integrity.service.js");
  const priorCash = (await getBankAccountWorkspace()).accounts.map(row => [row.id, row.balance.reconciledBalance]);
  const code = (suffix: number) => String(900 + suffix);
  const eventIds: string[] = [];
  let bankId: string | undefined;
  let statementId: string | undefined;
  try {
    const created = await executeEventCodeChanges({ creates: [
      { code: code(1), eventName: "Synthetic Standard Profit", category: null, eventType: "STANDARD", description: null,
        initialAccumulatedProfit: "30.00", lastProfitCalculationDate: "2026-01-10", initialProfitRemark: "Synthetic historical close", activeFlag: true },
      { code: code(2), eventName: "Synthetic Deficit", category: null, eventType: "STANDARD", description: null,
        initialAccumulatedProfit: "-5.00", lastProfitCalculationDate: "2026-01-10", initialProfitRemark: "Synthetic deficit", activeFlag: true },
      { code: code(3), eventName: "Synthetic Zero", category: null, eventType: "STANDARD", description: null,
        initialAccumulatedProfit: "0.00", lastProfitCalculationDate: "2026-01-10", initialProfitRemark: "Synthetic zero", activeFlag: true }
    ], updates: [], deletes: [] }, admin.id);
    for (const suffix of [1, 2, 3]) eventIds.push(created.items.find(row => row.code === code(suffix))!.id);
    const event = await prisma.eventCode.findUniqueOrThrow({ where: { id: eventIds[0] } });
    assert.equal(await prisma.eventInitialProfitHistory.count({ where: { eventCodeId: event.id } }), 1);
    assert.deepEqual((await getBankAccountWorkspace()).accounts.map(row => [row.id, row.balance.reconciledBalance]), priorCash,
      "Configuring historical profit must not change bank cash");

    const bank = await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "Synthetic BCA",
      accountNo: `E6-${randomUUID().slice(0, 8)}`, accountName: "SYNTHETIC E6 REPORT", openingBalance: "1000.00",
      openingBalanceDate: new Date("2026-01-01T00:00:00.000Z"), createdById: admin.id } });
    bankId = bank.id;
    const statement = await prisma.bankStatementUpload.create({ data: { bankAccountId: bank.id, fileName: "synthetic-e6-only.csv",
      status: "FINALIZED", uploadedById: admin.id, finalizedById: admin.id, periodFrom: new Date("2026-01-15"),
      periodTo: new Date("2026-02-01"), totalTransaction: 3, totalCredit: "150.00", totalDebit: "20.00" } });
    statementId = statement.id;
    await prisma.bankTransaction.createMany({ data: [
      { statementUploadId: statement.id, rowNo: 1, transactionDate: new Date("2026-01-15"), originalAmount: "100.00", status: "FINALIZED", sourceType: "BANK", eventCodeId: event.id, senderName: "SYNTHETIC" },
      { statementUploadId: statement.id, rowNo: 2, transactionDate: new Date("2026-01-20"), originalAmount: "-20.00", status: "FINALIZED", sourceType: "BANK", eventCodeId: event.id },
      { statementUploadId: statement.id, rowNo: 3, transactionDate: new Date("2026-02-01"), originalAmount: "50.00", status: "FINALIZED", sourceType: "BANK", eventCodeId: event.id }
    ] });
    const january = await getEventProfitReport({ periodMode: "MONTH", month: "2026-01" });
    const jan = january.rows.find(row => row.eventCodeId === event.id)!;
    assert.deepEqual([jan.accumulatedProfitBeforePeriod, jan.periodAllocatedIncome, jan.periodExpense, jan.periodProfit, jan.accumulatedProfit, jan.status],
      [null, "100.00", "20.00", "80.00", "110.00", "PARTIAL_HISTORY"]);
    const february = await getEventProfitReport({ periodMode: "MONTH", month: "2026-02", eventCodeId: event.id });
    assert.deepEqual([february.rows[0].accumulatedProfitBeforePeriod, february.rows[0].periodAllocatedIncome,
      february.rows[0].periodExpense, february.rows[0].periodProfit, february.rows[0].accumulatedProfit, february.rows[0].status],
      ["110.00", "50.00", "0.00", "50.00", "160.00", "CALCULATED"]);
    const custom = await getEventProfitReport({ periodMode: "CUSTOM", from: "2026-01-15", to: "2026-02-01", eventCodeId: event.id });
    assert.deepEqual([custom.rows[0].periodAllocatedIncome, custom.rows[0].periodExpense, custom.rows[0].accumulatedProfit], ["150.00", "20.00", "160.00"]);
    const yearly = await getEventProfitReport({ periodMode: "YEAR", year: "2026", eventCodeId: event.id });
    assert.equal(yearly.rows[0].accumulatedProfit, "160.00");
    const allTime = await getEventProfitReport({ periodMode: "ALL_TIME", eventCodeId: event.id });
    assert.equal(allTime.rows[0].accumulatedProfit, "160.00");
    assert.equal(january.rows.find(row => row.eventCodeId === eventIds[1])?.accumulatedProfit, "-5.00");
    assert.equal(january.rows.find(row => row.eventCodeId === eventIds[2])?.accumulatedProfit, "0.00");
    const pdf = buildEventProfitPdf(february).toString("latin1");
    assert.ok(pdf.includes("(Rp50,00)"), "Event Profit PDF shows the selected period's profit");
    assert.ok(pdf.includes("(Rp160,00)"), "Event Profit PDF shows accumulated profit");
    const { app } = await import("../src/app.js");
    const jwt = (await import("jsonwebtoken")).default;
    const { env } = await import("../src/config/env.js");
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const base = `http://127.0.0.1:${address.port}`;
      const token = jwt.sign({}, env.jwtSecret, { subject: admin.id, expiresIn: "5m" });
      const headers = { Authorization: `Bearer ${token}` };
      assert.equal((await fetch(`${base}/api/reconciliation/transaction-inquiry/event-profit?periodMode=MONTH&month=2026-02`, { headers })).status, 200);
      const apiReport = await fetch(`${base}/api/reconciliation/transaction-inquiry/event-profit?periodMode=MONTH&month=2026-02&eventCodeId=${event.id}`, { headers });
      assert.equal((await apiReport.json()).rows[0].accumulatedProfit, "160.00");
      const apiPdf = await fetch(`${base}/api/reconciliation/transaction-inquiry/event-profit/report?periodMode=MONTH&month=2026-02&eventCodeId=${event.id}`, { headers });
      assert.equal(apiPdf.status, 200);
      assert.match(apiPdf.headers.get("content-type") ?? "", /application\/pdf/);
      const apiHistory = await fetch(`${base}/api/configuration/event-codes/${event.id}/initial-profit-history`, { headers });
      assert.equal((await apiHistory.json()).total, 1);
      assert.equal((await fetch(`${base}/api/reconciliation/transaction-inquiry/event-profit?periodMode=MONTH&month=2026-02`)).status, 401);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
    const workspace = await getBankAccountWorkspace();
    assert.equal(workspace.accounts.find(row => row.id === bank.id)?.balance.reconciledBalance, "1130.00");
    const evidence = await getFinancialIntegrityPreview({ periodMode: "MONTH", month: "2026-02", page: 1, pageSize: 25 });
    assert.notEqual(evidence.bank.find(row => row.bankAccountId === bank.id)?.status, "MATCHED", "No independent statement footer was supplied");
    assert.equal(evidence.businessMovement.status, "UNRESOLVED", "Arithmetic equality alone must not verify missing statement evidence");
    assert.equal(evidence.businessMovement.difference, "0.00");
    assert.equal(evidence.eventProfit.rows.find(row => row.eventCodeId === event.id)?.accumulatedProfit, "160.00");
    const integrityPdf = (await import("../src/modules/reconciliation/transaction-inquiry/financial-integrity.pdf.js"))
      .buildFinancialIntegrityPdf(evidence).toString("latin1");
    assert.ok(integrityPdf.includes("(EVENT PROFIT)"), "Financial Integrity PDF includes the Event Profit section");
    assert.equal(await prisma.bankTransaction.count({ where: { statementUploadId: statement.id } }), 3);
    await assert.rejects(executeEventCodeChanges({ creates: [], deletes: [], updates: [{ id: event.id,
      input: { code: event.code, eventName: event.eventName, category: event.category, eventType: "STANDARD", description: event.description,
        initialAccumulatedProfit: "31.00", lastProfitCalculationDate: "2026-01-10", initialProfitRemark: "Forbidden after movement", activeFlag: true } }] }, admin.id), /Initial profit cannot change/);
    const febRow = await prisma.bankTransaction.findFirstOrThrow({ where: { statementUploadId: statement.id, rowNo: 3 } });
    await prisma.bankTransaction.update({ where: { id: febRow.id }, data: { eventCodeId: eventIds[1] } });
    const restated = await getEventProfitReport({ periodMode: "MONTH", month: "2026-02" });
    assert.equal(restated.rows.find(row => row.eventCodeId === event.id)?.accumulatedProfit, "110.00");
    assert.equal(restated.rows.find(row => row.eventCodeId === eventIds[1])?.accumulatedProfit, "45.00");
    assert.equal((await getBankAccountWorkspace()).accounts.find(row => row.id === bank.id)?.balance.reconciledBalance, "1130.00",
      "Event reclassification must not change bank cash");
  } finally {
    if (statementId) {
      await prisma.bankTransaction.deleteMany({ where: { statementUploadId: statementId } });
      await prisma.bankStatementUpload.delete({ where: { id: statementId } });
    }
    if (bankId) await prisma.bankAccount.delete({ where: { id: bankId } });
    if (eventIds.length) {
      await prisma.eventInitialProfitHistory.deleteMany({ where: { eventCodeId: { in: eventIds } } });
      await prisma.eventCode.deleteMany({ where: { id: { in: eventIds } } });
    }
  }
});
