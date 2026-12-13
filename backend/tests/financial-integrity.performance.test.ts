import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { test } from "node:test";

const url = process.env.ARYA_FINANCIAL_TEST_URL;
test("isolated MySQL: financial preview scale and explicit ledger limit", { skip: !url }, async t => {
  const target = new URL(url!);
  assert.equal(target.hostname, "127.0.0.1");
  assert.ok(target.port && target.port !== "3306");
  assert.match(target.pathname, /^\/arya_financial_test_\w+$/);
  process.env.DATABASE_URL = url;
  const { prisma } = await import("../src/lib/prisma.js");
  t.after(() => prisma.$disconnect());
  const [identity] = await prisma.$queryRaw<Array<{ currentDb: string; dataDir: string }>>`SELECT DATABASE() AS currentDb, @@datadir AS dataDir`;
  assert.equal(identity.currentDb, target.pathname.slice(1));
  assert.match(identity.dataDir, /[\\/]arya-csv-mysql-[^\\/]+[\\/]?$/);
  assert.equal(await prisma.user.count(), 0, "Use a fresh isolated database.");

  const date = new Date("2026-12-10T00:00:00Z");
  const user = await prisma.user.create({ data: { fullName: "Synthetic Performance", email: "performance@example.invalid", passwordHash: "unused" } });
  const bank = await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "Synthetic performance bank",
    accountNo: "999-0000000", accountName: "Synthetic performance", currencyCode: "IDR",
    openingBalance: "1000.00", openingBalanceDate: new Date("2026-12-09T00:00:00Z") } });
  const standard = await prisma.eventCode.create({ data: { code: "020", eventName: "Synthetic Standard",
    eventType: "STANDARD", openingBalance: "0.00", openingBalanceDate: date,
    openingBalanceRemark: "Synthetic zero allocated opening" } });
  const statement = await prisma.bankStatementUpload.create({ data: { bankAccountId: bank.id,
    fileName: "synthetic-scale.csv", periodFrom: date, periodTo: date, totalTransaction: 9,
    totalCredit: "9.00", totalDebit: "0.00", status: "FINALIZED", uploadedById: user.id } });
  const attempt = await prisma.bankStatementUploadAttempt.create({ data: { bankAccountId: bank.id,
    statementUploadId: statement.id, fileName: statement.fileName, sourceFileFormat: "CSV",
    sourcePeriodFrom: date, sourcePeriodTo: date, sourceCurrencyCode: "IDR",
    sourceOpeningBalance: "1000.00", sourceClosingBalance: "1009.00",
    sourceTotalTransaction: 9, sourceTotalCredit: "9.00", sourceTotalDebit: "0.00",
    importedTransactionCount: 9, duplicateTransactionCount: 0, uploadedById: user.id } });
  const createRows = async (from: number, to: number) => {
    for (let start = from; start <= to; start += 1000) {
      const end = Math.min(to, start + 999);
      await prisma.bankTransaction.createMany({ data: Array.from({ length: end - start + 1 }, (_, offset) => ({
        statementUploadId: statement.id, rowNo: start + offset, transactionDate: date,
        transactionType: "CR", description: `Synthetic scale ${start + offset}`,
        originalAmount: "1.00", eventCodeId: standard.id, status: "FINALIZED", sourceType: "BANK"
      })) });
    }
  };
  const updateFooter = async (count: number) => {
    await prisma.bankStatementUpload.update({ where: { id: statement.id }, data: {
      totalTransaction: count, totalCredit: `${count}.00` } });
    await prisma.bankStatementUploadAttempt.update({ where: { id: attempt.id }, data: {
      sourceTotalTransaction: count, importedTransactionCount: count,
      sourceTotalCredit: `${count}.00`, sourceClosingBalance: `${1000 + count}.00` } });
  };
  const { getFinancialIntegrityPreview } = await import("../src/modules/reconciliation/transaction-inquiry/financial-integrity.service.js");
  const query = { periodMode: "DAY" as const, date: "2026-12-10", page: 1, pageSize: 25 };
  for (const count of [9, 1000, 10000]) {
    await createRows(count === 9 ? 1 : count === 1000 ? 10 : 1001, count);
    if (count !== 9) await updateFooter(count);
    for (let repetition = 1; repetition <= 3; repetition++) {
      const before = performance.now();
      const result = await getFinancialIntegrityPreview(query);
      const elapsed = performance.now() - before;
      assert.equal(result.bank[0].status, "MATCHED");
      assert.equal(result.bank[0].calculatedClosing, `${1000 + count}.00`);
      assert.equal(result.event[0].allocatedFundClosing, `${count}.00`);
      assert.equal(result.detail.total, count);
      t.diagnostic(`${count} transactions: ${elapsed.toFixed(1)} ms; RSS ${(process.memoryUsage().rss / 1024 / 1024).toFixed(1)} MiB`);
    }
  }

  const source = await prisma.bankTransaction.findFirstOrThrow({ where: { statementUploadId: statement.id, rowNo: 1 } });
  const fund = await prisma.itemSaleFund.create({ data: { bankTransactionId: source.id, originalAmount: "1.00",
    unallocatedAmount: "1.00", createdById: user.id, updatedById: user.id } });
  await prisma.itemSaleFundLedger.create({ data: { fundId: fund.id, entryType: "SOURCE_RECEIPT",
    amountDelta: "1.00", balanceAfter: "1.00", idempotencyKey: randomUUID(),
    reason: "Synthetic boundary", createdById: user.id } });
  for (let start = 1; start <= 20000; start += 1000) {
    await prisma.itemSaleFundLedger.createMany({ data: Array.from({ length: 1000 }, (_, index) => ({
      fundId: fund.id, entryType: "OWNERSHIP_UPDATE", amountDelta: "0.00", balanceAfter: "1.00",
      idempotencyKey: `SYNTHETIC_BOUNDARY_${start + index}`, reason: "Synthetic processing limit",
      createdById: user.id
    })) });
  }
  const beforeLimit = performance.now();
  const limited = await getFinancialIntegrityPreview(query);
  t.diagnostic(`>20,000 item ledger entries: ${(performance.now() - beforeLimit).toFixed(1)} ms; RSS ${(process.memoryUsage().rss / 1024 / 1024).toFixed(1)} MiB`);
  assert.equal(limited.bank[0].status, "MATCHED");
  assert.equal(limited.wallet.itemSale.processingLimitExceeded, true);
  assert.equal(limited.wallet.itemSale.amount, null);
  assert.equal(limited.wallet.itemSale.status, "UNVERIFIED");
});
