import { effectiveSenderName } from "../src/modules/reconciliation/sender-name.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "@prisma/client";
import { verifyStatementCoverage, emptyStatementRowStats, latestAvailableStatement } from "../src/modules/reconciliation/transaction-inquiry/bank-statement-coverage.js";
import { formatCurrency, formatMoney } from "../../frontend/src/lib/format.js";

test("money preserves decimals, large amounts, currency and sign", () => {
  const compact = (value: string) => value.replace(/\s/g, "");
  assert.equal(compact(formatMoney("100017.50")), "Rp100.017,50");
  assert.equal(compact(formatMoney("-20000.25")), "-Rp20.000,25");
  assert.equal(compact(formatMoney("9007199254740993.01")), "Rp9.007.199.254.740.993,01");
  assert.equal(compact(formatCurrency("100.00", "USD")), "US$100,00");
  assert.equal(compact(formatMoney("0")), "Rp0");
  assert.equal(compact(formatMoney("1.005")), "Rp1,005");
});

test("independent closing survives opening mismatch and incomplete coverage", () => {
  const d = (s: string) => new Prisma.Decimal(s);
  const from = new Date("2026-01-01"), to = new Date("2026-01-31");
  const statement = { id: "s", periodFrom: from, periodTo: to, status: "FINALIZED", correctionProposals: [] };
  const evidence = { statementUploadId: "s", sourcePeriodFrom: from, sourcePeriodTo: to,
    sourceOpeningBalance: d("1010000"), sourceClosingBalance: d("1680108"),
    sourceTotalTransaction: 9, sourceTotalCredit: d("700108"), sourceTotalDebit: d("30000"),
    importedTransactionCount: 9, duplicateTransactionCount: 0, sourceCurrencyCode: "IDR" };
  const rows = { ...emptyStatementRowStats("s"), bankRows: 9n, finalizedRows: 9n, credit: d("700108"), debit: d("30000") };
  const input = { from, to, currencyCode: "IDR", calculatedOpening: d("1000000"),
    attempts: [evidence], statements: [statement], rowStats: new Map([["s", rows]]) };
  const mismatch = verifyStatementCoverage(input);
  assert.equal(mismatch.complete, false);
  assert.equal(mismatch.actualClosing?.toFixed(2), "1680108.00");
  assert.equal(d("1670108").minus(mismatch.actualClosing!).toFixed(2), "-10000.00");
  assert.equal(verifyStatementCoverage({ ...input, rowStats: new Map() }).actualClosing?.toFixed(2), "1680108.00");
  assert.equal(verifyStatementCoverage({ ...input, to: new Date("2026-02-01") }).actualClosing, null);
  assert.equal(verifyStatementCoverage({ ...input, attempts: [{ ...evidence, sourceClosingBalance: d("1") }] }).actualClosing, null);
  assert.equal(verifyStatementCoverage({ ...input, currencyCode: "USD" }).actualClosing, null);
  assert.equal(verifyStatementCoverage({ ...input, attempts: [] }).actualClosing, null);
  assert.equal(verifyStatementCoverage({ ...input, attempts: [evidence, evidence] }).actualClosing, null);
});

test("latest statement comparison stays dated and separate from full-period verification", () => {
  const d = (value: string) => new Prisma.Decimal(value);
  const from = new Date("2026-12-01"), to = new Date("2026-12-31");
  const statementFrom = new Date("2026-12-17"), statementTo = new Date("2026-12-20");
  const statement = { id: "current", periodFrom: statementFrom, periodTo: statementTo,
    status: "FINALIZED", correctionProposals: [] };
  const evidence = { statementUploadId: "current", sourcePeriodFrom: statementFrom, sourcePeriodTo: statementTo,
    sourceOpeningBalance: d("1000000"), sourceClosingBalance: d("2265039"), sourceTotalTransaction: 12,
    sourceTotalCredit: d("1300039"), sourceTotalDebit: d("35000"), importedTransactionCount: 12,
    duplicateTransactionCount: 0, sourceCurrencyCode: "IDR" };
  const rows = { ...emptyStatementRowStats("current"), bankRows: 12n, finalizedRows: 12n,
    credit: d("1300039"), debit: d("35000") };
  const input = { from, to, currencyCode: "IDR", attempts: [evidence], statements: [statement],
    rowStats: new Map([["current", rows]]) };
  assert.deepEqual(latestAvailableStatement(input), { from: "2026-12-17", to: "2026-12-20",
    calculatedClosing: "2265039.00", statementClosing: "2265039.00", difference: "0.00" });
  assert.equal(verifyStatementCoverage({ ...input, calculatedOpening: null }).complete, false);
  assert.equal(latestAvailableStatement({ ...input, rowStats: new Map() })?.difference, null);
  assert.equal(latestAvailableStatement({ ...input, attempts: [{ ...evidence, sourceClosingBalance: d("1") }] }), null);
  assert.equal(latestAvailableStatement({ ...input, statements: [{ ...statement, status: "WITHDRAWN" }] }), null);
});

test("effective sender uses valid operator evidence and preserves original fallback", () => {
  assert.equal(effectiveSenderName({ senderName: "Bank Original", operatorSenderName: "Reviewed Donor" }), "Reviewed Donor");
  assert.equal(effectiveSenderName({ senderName: "Bank Original", operatorSenderName: " " }), "Bank Original");
  assert.equal(effectiveSenderName({ senderName: null, operatorSenderName: "UNKNOWN" }), null);
});

test("partial statement uses full independent running balance and exact daily boundaries", () => {
  const d = (amount: string) => new Prisma.Decimal(amount);
  const from = new Date("2026-01-01"), to = new Date("2026-01-31");
  const statement = { id: "slice", periodFrom: from, periodTo: to, status: "FINALIZED", correctionProposals: [] };
  const evidence = { statementUploadId: "slice", sourcePeriodFrom: from, sourcePeriodTo: to,
    sourceOpeningBalance: d("1000"), sourceClosingBalance: d("1125"), sourceTotalTransaction: 4,
    sourceTotalCredit: d("130"), sourceTotalDebit: d("5"), importedTransactionCount: 4, duplicateTransactionCount: 0, sourceCurrencyCode: "IDR" };
  const rows = [["2026-01-01","10","1010"],["2026-01-02","20","1030"],["2026-01-02","-5","1025"],["2026-01-04","100","1125"]]
    .map(([date,amount,balance], index) => ({ statementUploadId: "slice", rowNo: index+1, transactionDate: new Date(date),
      originalAmount: d(amount), runningBalance: d(balance), sourceType: "BANK", status: "FINALIZED", reconciliationExcludedAt: null, exclusionCategory: null }));
  const input = { from: new Date("2026-01-02"), to: new Date("2026-01-02"), currencyCode: "IDR",
    calculatedOpening: d("1010"), attempts: [evidence], statements: [statement], rowStats: new Map(), boundaryRows: rows };
  const result = verifyStatementCoverage(input);
  assert.equal(result.complete, true);
  assert.equal(result.actualClosing?.toFixed(2), "1025.00");
  assert.equal(result.coveredRowCount, 2);
  const empty = verifyStatementCoverage({ ...input, from: new Date("2026-01-03"), to: new Date("2026-01-03"), calculatedOpening: d("1025") });
  assert.equal(empty.complete, true);
  assert.equal(empty.actualClosing?.toFixed(2), "1025.00");
  assert.equal(empty.coveredRowCount, 0);
  assert.equal(verifyStatementCoverage({ ...input, boundaryRows: rows.map(row => ({ ...row, runningBalance: null })) }).complete, false);
  assert.equal(verifyStatementCoverage({ ...input, statements: [{ ...statement, periodTo: new Date("2026-02-01") }] }).complete, false);
});
