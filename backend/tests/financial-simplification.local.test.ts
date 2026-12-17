import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

const optIn = process.env.ARYA_E6_LOCAL_PROD_TEST === "arya_tarray_prod@127.0.0.1:3306";

test("authorized local database: historical event profit, bank cash, and PDF", { skip: !optIn }, async () => {
  const target = new URL(process.env.DATABASE_URL!);
  assert.equal(target.protocol, "mysql:");
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.port, "3306");
  assert.equal(target.pathname, "/arya_tarray_prod");
  const { prisma } = await import("../src/lib/prisma.js");
  const [identity] = await prisma.$queryRaw<Array<{ db: string; host: string; port: number; dataDir: string }>>`
    SELECT DATABASE() AS db, @@hostname AS host, @@port AS port, @@datadir AS dataDir`;
  assert.equal(identity.db, "arya_tarray_prod");
  assert.equal(identity.host, "LAPTOP-133EO855");
  assert.equal(Number(identity.port), 3306);
  assert.match(identity.dataDir, /MySQL Server 8\.0[\\/]Data[\\/]?$/);
  assert.equal(await prisma.bankTransaction.count(), 0);
  assert.equal(await prisma.eventCode.count(), 0);
  const admin = await prisma.user.findFirstOrThrow({ where: { email: "developer@gmail.com" } });
  assert.equal(admin.status, "ACTIVE");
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
    assert.equal(event.openingBalance, null, "Historical profit must not populate legacy opening fund");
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
    assert.match(pdf, /110\.00/); assert.match(pdf, /160\.00/); assert.match(pdf, /50\.00/);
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
    assert.match((await import("../src/modules/reconciliation/transaction-inquiry/financial-integrity.pdf.js"))
      .buildFinancialIntegrityPdf(evidence).toString("latin1"), /EVENT PROFIT REPORT/);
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
    await prisma.$disconnect();
  }
});
