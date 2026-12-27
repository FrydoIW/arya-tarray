import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { prepareUploadedWorkbook } from "../src/lib/uploaded-workbook.js";
import { centsToDecimal } from "../src/lib/money.js";
import { classifyParsedTransaction } from "../src/modules/reconciliation/statement-upload/statement-upload.classifier.js";
import { parseBcaStatementCsv } from "../src/modules/reconciliation/statement-upload/statement-upload.csv.js";
import { canonicalDatabaseFingerprint, matchDuplicateTransactions, statementsHaveIdenticalContent } from "../src/modules/reconciliation/statement-upload/statement-upload.duplicate.js";
import { parseBcaStatementWorkbook } from "../src/modules/reconciliation/statement-upload/statement-upload.parser.js";
import { statementCsv } from "./statement-csv-fixture.js";
import { matchStatementDonors, uniqueDonor } from "../src/modules/reconciliation/statement-upload/statement-donor.js";

test("accepts XLSX formatting past column 256 and still limits data coordinates", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Statement");
  sheet.getCell("A1").value = "Bank statement";
  sheet.getColumn(257).width = 12;
  const checked = await prepareUploadedWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()));
  const loaded = new ExcelJS.Workbook();
  await loaded.xlsx.load(checked);
  assert.equal(loaded.getWorksheet("Statement")?.getCell("A1").value, "Bank statement");
  assert.equal(loaded.getWorksheet("Statement")?.getColumn(257).width, 12);

  sheet.getRow(1).getCell(257).value = "Outside the column limit";
  await assert.rejects(prepareUploadedWorkbook(Buffer.from(await workbook.xlsx.writeBuffer())), /worksheet complexity/);
  sheet.getRow(1).getCell(257).value = null;

  sheet.getCell("A25001").value = "Outside the row limit";
  await assert.rejects(prepareUploadedWorkbook(Buffer.from(await workbook.xlsx.writeBuffer())), /worksheet complexity/);
});

test("matches only one active donor for an exact normalized sender name", async () => {
  const alice = { id: "member-a", memberCode: "A", memberName: "Budi Mawar" };
  const bob = { id: "member-b", memberCode: "B", memberName: "Budi Mawar" };
  const client = {
    member: { findMany: async () => [alice, bob] },
    memberIdentity: { findMany: async () => [] }
  } as unknown as Parameters<typeof matchStatementDonors>[0];
  const matches = await matchStatementDonors(client, ["  budi  mawar "]);
  assert.equal(uniqueDonor(matches, "Budi Mawar"), null, "Ambiguous names need operator selection.");
  const one = new Map([["BUDI MAWAR", [alice]]]);
  assert.equal(uniqueDonor(one, " budi   mawar ")?.id, alice.id);
  assert.equal(uniqueDonor(one, "QRIS"), null);
});

test("reads decimal CR/DB, physical lines, multiline quotes, BOM and cross-year dates", () => {
  const input = "\uFEFF" + statementCsv().toString().replace("THANKS, SAMPLE NAME", 'THANKS, ""SAMPLE""\r\nNAME');
  const parsed = parseBcaStatementCsv(Buffer.from(input));
  assert.deepEqual(parsed.transactions.map(row => row.sourceRowNo), [8, 9, 11]);
  assert.deepEqual(parsed.transactions.map(row => row.transactionDate.toISOString().slice(0, 10)), ["2025-12-31", "2026-01-01", "2026-01-02"]);
  assert.deepEqual(parsed.transactions.map(row => row.amountCents), [10001n, 10001n, -2n]);
  assert.equal(parsed.transactions[0].senderName, "SAMPLE SENDER");
  assert.equal(parsed.transactions[1].senderName, null);
  assert.equal(parsed.transactions[1].description, 'TRSF E-BANKING CR 0101/FTSCY/AB123 100.01 THANKS, "SAMPLE"\r\nNAME');
  assert.equal(parsed.transactions[1].branchCode, "0042");
  assert.equal(parsed.csvEvidence?.closingBalanceCents, 120000n);
});

test("accepts a genuine zero-movement CSV only with consistent bank footers", () => {
  const empty = statementCsv({ period: "01/01/2026 - 07/01/2026", rows: [],
    debit: '"Mutasi Debet : 0.00",0', credit: '"Mutasi Kredit : 0.00",0', closing: "1,000.00" });
  const parsed = parseBcaStatementCsv(empty);
  assert.equal(parsed.transactions.length, 0);
  assert.equal(parsed.csvEvidence?.openingBalanceCents, 100000n);
  assert.equal(parsed.csvEvidence?.closingBalanceCents, 100000n);
  assert.throws(() => parseBcaStatementCsv(Buffer.from(empty.toString().replace("Saldo Akhir : 1,000.00", "Saldo Akhir : 1,001.00"))), /Closing balance/);
  assert.throws(() => parseBcaStatementCsv(Buffer.from(empty.toString().replace('"Mutasi Kredit : 0.00",0', '"Mutasi Kredit : 1.00",0'))), /Credit total/);
});

test("keeps the current-date nine-row synthetic fixture separate from history", async () => {
  const fixture = await readFile(new URL("./fixtures/financial-integrity-nine-rows-20261210.csv", import.meta.url));
  const parsed = parseBcaStatementCsv(fixture);
  assert.equal(parsed.periodFrom.toISOString().slice(0, 10), "2026-12-10");
  assert.equal(parsed.transactions.length, 9);
  assert.equal(parsed.csvEvidence?.closingBalanceCents, 167010800n);
});

test("rejects malformed CSV, wrong signature, incorrect metadata and broken financial evidence", () => {
  const valid = statementCsv().toString();
  for (const [input, reason] of [
    [valid.replace("Informasi Rekening", "Other Statement"), /row 1.*signature/],
    [valid.replace("0123456789", "01234X6789"), /row 3.*account number/],
    [valid.replace("31/12/2025", "32/12/2025"), /row 5.*period/],
    [valid.replace("01/01,", "31/02,"), /row 9.*date/],
    [valid.replace("01/01,", "03/01,"), /row 9.*period/],
    [valid.replace('SENDER  "', 'SENDER  '), /row \d+.*Malformed/],
    [valid.replace("100.01 CR", "1,00.01 CR"), /row 8.*expected|row 8.*Expected|row 8.*Invalid/],
    [valid.replace("100.01 CR", "100.01 DB"), /row 8.*direction/],
    [valid.replace("1,100.01", "1,100.00"), /row 8.*Running balance/],
    [valid.replace("1,000.00", "1,000.01"), /row 8.*opening balance/],
    [valid.replace(/01\/01,"TRSF.*\r\n/, ""), /row 9.*Running balance/],
    [valid.replace('"Mutasi Kredit : 200.02",2', '"Mutasi Kredit : 200.02",3'), /row 13.*Credit total or count/],
    [valid.replace('"Mutasi Debet : 0.02",1', '"Mutasi Debet : 0.03",1'), /row 12.*Debit total or count/],
    [valid.replace("Saldo Akhir : 1,200.00", "Saldo Akhir : 1,200.01"), /row 14.*Closing balance/]
  ] as const) assert.throws(() => parseBcaStatementCsv(Buffer.from(input)), reason);
});

test("requires manual Event classification for fractional donation credit without truncating its suffix", () => {
  const events = new Map([["123", { id: "event-123", code: "123" }]]);
  for (const row of [
    { direction: "CR", transactionType: "BUNGA", amountCents: 112300n },
    { direction: "DB", transactionType: "PAJAK BUNGA", amountCents: -112300n }
  ] as const) assert.equal(classifyParsedTransaction(row, events).suggestedEventCodeId, null);
  const fractional = classifyParsedTransaction({ direction: "CR", transactionType: "BI-FAST CR", amountCents: 112350n }, events);
  assert.deepEqual(fractional, { requiresClassification: true, suffixCode: null,
    suggestedEventCodeId: null, eventCodeId: null, baseAmount: "1123.50" });
  assert.equal(classifyParsedTransaction({ direction: "CR", transactionType: "BI-FAST CR", amountCents: 112300n }, events).suggestedEventCodeId, "event-123");
});

test("uses account-scoped fingerprints, CSV balances and multiset matching", () => {
  const csv = { rowNo: 8, transactionDate: new Date("2026-01-01"), transactionType: "BI-FAST CR", referenceNo: null,
    senderName: null, originalAmount: "100.01", description: "BANK MEMO", branchCode: "0042", runningBalance: "1100.01" };
  const later = { ...csv, rowNo: 9, runningBalance: "1200.02" };
  const existing = { ...csv, id: "txn-1", statementUploadId: "statement-1" };
  assert.equal(matchDuplicateTransactions([csv, later], []).possibleDuplicates.length, 0);
  const result = matchDuplicateTransactions([csv, later, csv], [existing]);
  assert.deepEqual(result.newRows, [later, csv]);
  assert.equal(result.exactDuplicates.length, 1);
  assert.equal(result.possibleDuplicates.length, 1);
  assert.equal(statementsHaveIdenticalContent([csv], [{ ...csv, runningBalance: "1100.010" }]), true);
  assert.equal(statementsHaveIdenticalContent([csv], [{ ...later, rowNo: csv.rowNo }]), false);
  assert.notEqual(canonicalDatabaseFingerprint("one", csv), canonicalDatabaseFingerprint("two", csv));
  const xlsx = { ...existing, runningBalance: null, branchCode: null, description: "DIFFERENT MEMO LAYOUT" };
  const cross = matchDuplicateTransactions([csv], [xlsx]);
  assert.equal(cross.exactDuplicates.length, 0);
  assert.equal(cross.possibleDuplicates.length, 1);
  assert.equal(matchDuplicateTransactions([xlsx], [existing]).possibleDuplicates.length, 1);
  assert.equal(matchDuplicateTransactions([xlsx], [xlsx]).exactDuplicates.length, 1);
});

const samples = process.env.ARYA_STATEMENT_SAMPLES;
test("checks the private BCA and XLSX references without copying them into the repo", { skip: !samples }, async () => {
  const csv = parseBcaStatementCsv(await readFile(join(samples!, "Contoh Laporan Keuangan.csv")));
  assert.equal(csv.periodFrom.toISOString().slice(0, 10), "2026-10-01");
  assert.equal(csv.periodTo.toISOString().slice(0, 10), "2026-10-31");
  assert.equal(csv.csvEvidence?.openingBalanceCents, 20567642414n);
  assert.equal(csv.csvEvidence?.closingBalanceCents, 10689903327n);
  const credit = csv.transactions.filter(row => row.direction === "CR");
  const debit = csv.transactions.filter(row => row.direction === "DB");
  assert.deepEqual([csv.transactions.length, credit.length, debit.length], [427, 399, 28]);
  assert.equal(credit.reduce((sum, row) => sum + row.amountCents, 0n), 25740835841n);
  assert.equal(debit.reduce((sum, row) => sum - row.amountCents, 0n), 35618574928n);
  const evidence = csv.transactions.map(row => ({ ...row, originalAmount: centsToDecimal(row.amountCents),
    runningBalance: centsToDecimal(row.runningBalanceCents!) }));
  const first = matchDuplicateTransactions(evidence, []);
  assert.equal(first.newRows.length, 427);
  const reupload = matchDuplicateTransactions(evidence, evidence.map((row, index) => ({ ...row, id: `${index}`, statementUploadId: "first" })));
  assert.equal(reupload.exactDuplicates.length, 427);
  assert.equal(reupload.newRows.length, 0);
  for (const [name, expected] of [["24 November.xlsx", [35, 30, 5]], ["30 November.xlsx", [6, 6, 0]]] as const) {
    const xlsx = await parseBcaStatementWorkbook(await readFile(join(samples!, name)));
    assert.deepEqual([xlsx.transactions.length, xlsx.transactions.filter(x => x.direction === "CR").length,
      xlsx.transactions.filter(x => x.direction === "DB").length], expected);
  }
});
