import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { once } from "node:events";
import jwt from "jsonwebtoken";
import { centsToDecimal } from "../src/lib/money.js";
import { currentBusinessMonthValue } from "../src/lib/business-time.js";
import { parseBcaStatementCsv } from "../src/modules/reconciliation/statement-upload/statement-upload.csv.js";

const url = process.env.ARYA_FINANCIAL_TEST_URL;
test("isolated MySQL: financial evidence is conservative, precise and read-only", { skip: !url }, async t => {
  const target = new URL(url!);
  assert.equal(target.protocol, "mysql:");
  assert.equal(target.hostname, "127.0.0.1");
  assert.ok(target.port && target.port !== "3306");
  assert.match(target.pathname, /^\/arya_financial_test_\w+$/);
  process.env.DATABASE_URL = url;
  process.env.JWT_SECRET = randomUUID();
  const { prisma } = await import("../src/lib/prisma.js");
  t.after(() => prisma.$disconnect());
  const [identity] = await prisma.$queryRaw<Array<{ currentDb: string; dataDir: string }>>`SELECT DATABASE() AS currentDb, @@datadir AS dataDir`;
  assert.equal(identity.currentDb, target.pathname.slice(1));
  assert.match(identity.dataDir, /[\\/]arya-csv-mysql-[^\\/]+[\\/]?$/);
  assert.equal(await prisma.user.count(), 0, "Use a freshly migrated isolated test database.");

  const fixture = readFileSync(new URL("./fixtures/financial-integrity-nine-rows.csv", import.meta.url));
  const parsed = parseBcaStatementCsv(fixture);
  assert.equal(parsed.transactions.length, 9);
  assert.equal(parsed.csvEvidence?.openingBalanceCents, 100_000_000n);
  assert.equal(parsed.csvEvidence?.closingBalanceCents, 167_010_800n);
  const user = await prisma.user.create({ data: { fullName: "Synthetic Finance Operator", email: "finance@example.invalid", passwordHash: "unused" } });
  const bank = await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "Synthetic BCA", accountNo: parsed.accountNo,
    accountName: parsed.accountName!, openingBalance: "1000000.00", openingBalanceDate: new Date("2025-12-31T00:00:00Z") } });
  const eventCodes = ["017", "018", "019", "020"] as const;
  const eventTypes = ["TIME_BASED", "ITEM_SALE", "CAMPAIGN", "STANDARD"] as const;
  const events = await Promise.all(eventCodes.map((code, index) => prisma.eventCode.create({ data: {
    code, eventName: `Synthetic ${eventTypes[index]}`, eventType: eventTypes[index],
    openingBalance: index === 0 ? "500000.00" : "0.00", openingBalanceDate: new Date("2026-01-01T00:00:00Z"),
    openingBalanceRemark: "Synthetic test baseline" } })));
  const statement = await prisma.bankStatementUpload.create({ data: { bankAccountId: bank.id,
    fileName: "financial-integrity-nine-rows.csv", periodFrom: parsed.periodFrom, periodTo: parsed.periodTo,
    totalTransaction: 9, totalCredit: "700108.00", totalDebit: "30000.00", status: "FINALIZED", uploadedById: user.id } });
  await prisma.bankStatementUploadAttempt.create({ data: { bankAccountId: bank.id, statementUploadId: statement.id,
    fileName: statement.fileName, sourceTotalTransaction: 9, sourceTotalCredit: "700108.00",
    sourceTotalDebit: "30000.00", sourceFileFormat: "CSV", sourcePeriodFrom: parsed.periodFrom,
    sourcePeriodTo: parsed.periodTo, sourceCurrencyCode: "IDR", sourceOpeningBalance: "1000000.00",
    sourceClosingBalance: "1670108.00", importedTransactionCount: 9, duplicateTransactionCount: 0,
    uploadedById: user.id } });
  for (const [index, row] of parsed.transactions.entries()) {
    await prisma.bankTransaction.create({ data: { statementUploadId: statement.id, rowNo: index + 1,
      transactionDate: row.transactionDate, transactionType: row.transactionType, description: row.description,
      originalAmount: centsToDecimal(row.amountCents), suffixCode: index < 3 ? "017" : index === 4 ? "018" : index === 5 ? "019" : index === 6 ? "020" : null,
      eventCodeId: index < 3 || index === 7 ? events[0].id : index === 4 ? events[1].id : index === 5 ? events[2].id : index === 6 ? events[3].id : null,
      status: "FINALIZED", sourceType: "BANK" } });
  }
  const { getFinancialIntegrityPreview } = await import("../src/modules/reconciliation/transaction-inquiry/financial-integrity.service.js");
  const query = { periodMode: "DAY" as const, date: "2026-01-01", month: "2026-01", page: 1, pageSize: 25 };
  const before = await prisma.bankTransaction.findMany({ select: { id: true, originalAmount: true, status: true, eventCodeId: true }, orderBy: { id: "asc" } });
  const report = await getFinancialIntegrityPreview(query);
  const { getBankAccountWorkspace } = await import("../src/modules/configuration/bank-account/bank-account.service.js");
  const initialBankWorkspace = await getBankAccountWorkspace();
  assert.equal(initialBankWorkspace.accounts[0].balance.reconciledBalance, report.bank[0].calculatedClosing);
  assert.equal(initialBankWorkspace.accounts[0].balance.observedMovement, "670108.00");
  assert.deepEqual([report.bank[0].status, report.bank[0].periodOpening, report.bank[0].credit, report.bank[0].debit,
    report.bank[0].calculatedClosing, report.bank[0].actualClosing, report.bank[0].difference],
    ["MATCHED", "1000000.00", "700108.00", "30000.00", "1670108.00", "1670108.00", "0.00"]);
  const qris = await prisma.bankTransaction.findFirstOrThrow({ where: { statementUploadId: statement.id, rowNo: 4 } });
  await prisma.bankTransaction.update({ where: { id: qris.id }, data: { operatorSenderName: "Synthetic QRIS Donor" } });
  const { getTransactionInquiryWorkspace, getTransactionInquiryDetail } = await import("../src/modules/reconciliation/transaction-inquiry/transaction-inquiry.service.js");
  const { transactionInquiryWorkspaceQuerySchema } = await import("../src/modules/reconciliation/transaction-inquiry/transaction-inquiry.schema.js");
  const workspaceQuery = transactionInquiryWorkspaceQuerySchema.parse({ periodMode: "DAY", date: "2026-01-01", search: "Synthetic QRIS Donor" });
  const searched = await getTransactionInquiryWorkspace(workspaceQuery);
  assert.equal(searched.transactions.length, 1);
  assert.equal(searched.transactions[0].senderName, "Synthetic QRIS Donor");
  assert.equal(searched.transactions[0].originalSenderName, null);
  assert.equal(searched.transactions[0].member, null);
  const senderDetail = await getTransactionInquiryDetail(qris.id);
  assert.equal(senderDetail.transaction.senderName, "Synthetic QRIS Donor");
  assert.equal(senderDetail.transaction.originalSenderName, null);
  const rupang = report.event.find(row => row.code === "017")!;
  assert.deepEqual([rupang.openingBalance, rupang.grossBankCredit, rupang.grossBankDebit,
    rupang.grossAttributedClosing, rupang.allocatedFundClosing], ["500000.00", "300051.00", "20000.00", "780051.00", null]);
  assert.deepEqual([report.exceptions[0].currencyCode, report.exceptions[0].unassignedIncome,
    report.exceptions[0].unassignedExpense], ["IDR", "50000.00", "10000.00"]);
  assert.equal(report.wallet.status, "PARTIAL");
  assert.equal(report.wallet.itemSale.status, "UNVERIFIED");
  assert.equal(report.wallet.itemSale.sourceTimingGapCount, 1);
  assert.equal(report.openingDiscrepancy.amount, "500000.00");
  assert.equal(rupang.allocatedActivityEvidence, "0.00");
  const standard = report.event.find(row => row.code === "020")!;
  assert.deepEqual([standard.allocatedFundClosing, standard.allocationStatus], ["100020.00", "VERIFIED"]);
  assert.equal(report.detail.total, 9);
  assert.deepEqual(await prisma.bankTransaction.findMany({ select: { id: true, originalAmount: true, status: true, eventCodeId: true }, orderBy: { id: "asc" } }), before);
  assert.equal(await prisma.memberEventBalanceLedger.count(), 0);

  // Posting-time ITEM_SALE evidence is independent of the current fund position.
  // Legacy or incomplete fund ledgers remain UNVERIFIED above.
  const itemReceipt = await prisma.bankTransaction.findFirstOrThrow({ where: { statementUploadId: statement.id, rowNo: 5 } });
  const postedAt = new Date("2026-01-01T10:00:00Z");
  const itemFund = await prisma.itemSaleFund.create({ data: { bankTransactionId: itemReceipt.id,
    originalAmount: "50018.00", allocatedSaleAmount: "50000.00", otherAllocatedAmount: "0.00",
    unallocatedAmount: "18.00", createdById: user.id, updatedById: user.id, createdAt: postedAt } });
  await prisma.itemSaleFundLedger.createMany({ data: [
    { fundId: itemFund.id, entryType: "SOURCE_RECEIPT", amountDelta: "50018.00", balanceAfter: "50018.00",
      idempotencyKey: `TEST_SOURCE:${itemFund.id}`, reason: "Synthetic posting", createdAt: postedAt, createdById: user.id },
    { fundId: itemFund.id, entryType: "SALE_ALLOCATION", amountDelta: "-50000.00", balanceAfter: "18.00",
      idempotencyKey: `TEST_SALE:${itemFund.id}`, reason: "Synthetic posting", createdAt: new Date("2026-01-01T10:00:01Z"), createdById: user.id }
  ] });
  const postedItem = await getFinancialIntegrityPreview(query);
  assert.deepEqual([postedItem.wallet.itemSale.status, postedItem.wallet.itemSale.amount], ["LEDGER_CONSISTENT", "18.00"]);
  assert.equal(postedItem.wallet.itemSale.sourceTimingGapCount, 0);

  // Equal source counts cannot validate a ledger tied to the wrong bank receipt.
  const otherReceipt = await prisma.bankTransaction.findFirstOrThrow({ where: { statementUploadId: statement.id, rowNo: 1 } });
  await prisma.itemSaleFund.update({ where: { id: itemFund.id }, data: { bankTransactionId: otherReceipt.id } });
  const mismatchedSource = await getFinancialIntegrityPreview(query);
  assert.equal(mismatchedSource.wallet.itemSale.status, "UNVERIFIED");
  assert.equal(mismatchedSource.wallet.itemSale.sourceTimingGapCount, 1);
  await prisma.itemSaleFund.update({ where: { id: itemFund.id }, data: { bankTransactionId: itemReceipt.id } });

  const fullJanuary = await getFinancialIntegrityPreview({ ...query, periodMode: "MONTH" });
  assert.deepEqual([fullJanuary.bank[0].status, fullJanuary.bank[0].actualClosing], ["INCOMPLETE", null]);

  const february = await getFinancialIntegrityPreview({ ...query, periodMode: "MONTH", month: "2026-02" });
  assert.deepEqual([february.bank[0].periodOpening, february.bank[0].calculatedClosing, february.bank[0].status],
    ["1670108.00", "1670108.00", "UNAVAILABLE"]);
  assert.equal(february.event.find(row => row.code === "017")?.grossAttributedClosing, "780051.00");

  await prisma.bankTransaction.create({ data: { statementUploadId: statement.id, transactionDate: parsed.periodFrom,
    transactionType: "CR", description: "Approved manual adjustment without bank evidence", originalAmount: "5000.00",
    eventCodeId: events[0].id, sourceType: "MANUAL", status: "FINALIZED" } });
  const withManual = await getFinancialIntegrityPreview(query);
  const manualBankWorkspace = await getBankAccountWorkspace();
  assert.equal(manualBankWorkspace.accounts[0].balance.reconciledBalance, withManual.bank[0].calculatedClosing);
  assert.equal(manualBankWorkspace.accounts[0].balance.manualMovement, "5000.00");
  assert.deepEqual([withManual.bank[0].status, withManual.bank[0].credit, withManual.bank[0].calculatedClosing,
    withManual.event.find(row => row.code === "017")?.manualCredit,
    withManual.event.find(row => row.code === "017")?.grossAttributedClosing],
    ["INCOMPLETE", "700108.00", "1670108.00", "5000.00", "785051.00"]);

  const member = await prisma.member.create({ data: { memberCode: "SYN-CITRA", memberName: "Synthetic Citra" } });
  const subscription = await prisma.memberEventSubscription.create({ data: { memberId: member.id, eventCodeId: events[0].id,
    startDate: parsed.periodFrom } });
  const citra = await prisma.bankTransaction.findFirstOrThrow({ where: { statementUploadId: statement.id, rowNo: 3 } });
  const coverage = await prisma.memberEventCoverage.create({ data: { subscriptionId: subscription.id,
    bankTransactionId: citra.id, coverageSource: "TRANSACTION", coverageStatus: "ACTIVE", grantedUnits: 1,
    unitAmountSnapshot: "100000.00", durationMonthsSnapshot: 1, amountApplied: "100000.00",
    coverageFrom: parsed.periodFrom, coverageTo: new Date("2026-01-31T00:00:00Z") } });
  await prisma.memberEventBalanceLedger.createMany({ data: [
    { subscriptionId: subscription.id, bankTransactionId: citra.id, entryType: "PAYMENT", entryStatus: "ACTIVE",
      amountDelta: "150017.00", effectiveDate: parsed.periodFrom, postingSequence: 1n, createdById: user.id },
    { subscriptionId: subscription.id, bankTransactionId: citra.id, coverageId: coverage.id,
      entryType: "COVERAGE_USE", entryStatus: "ACTIVE", amountDelta: "-100000.00",
      effectiveDate: parsed.periodFrom, postingSequence: 2n, createdById: user.id }
  ] });
  const campaign = await prisma.eventCampaign.create({ data: { eventCodeId: events[2].id,
    campaignName: "Synthetic Campaign", targetAmount: "1000000.00" } });
  const bankRowsBeforeTransfer = await prisma.bankTransaction.count();
  const { createCarryTransfer, reverseCarryTransfer } = await import("../src/modules/member/time-based/member-carry-transfer.service.js");
  const forward = await createCarryTransfer(member.id, subscription.id, { destinationCampaignId: campaign.id,
    amount: "50000.00", reason: "Synthetic donor consent", idempotencyKey: randomUUID() }, user.id);
  assert.equal(forward.source.carryAfter, "17.00");
  assert.equal(await prisma.bankTransaction.count(), bankRowsBeforeTransfer);
  assert.equal((await prisma.memberEventCampaignAllocation.aggregate({ where: { eventCampaignId: campaign.id,
    allocationStatus: "ACTIVE" }, _sum: { amountDelta: true } }))._sum.amountDelta?.toFixed(2), "50000.00");
  const { assertRebuildHasNoActiveTransferRelation } = await import("../src/modules/member/time-based/member-carry-transfer.foundation.js");
  await assert.rejects(prisma.$transaction(tx => assertRebuildHasNoActiveTransferRelation(tx, subscription.id)), /active Carry Transfer dependencies/);
  const duringTransfer = await getFinancialIntegrityPreview(query);
  assert.equal(duringTransfer.bank[0].calculatedClosing, "1670108.00");
  assert.equal(duringTransfer.event.find(row => row.code === "017")?.grossAttributedClosing, "785051.00");
  const reversed = await reverseCarryTransfer(member.id, forward.transfer.transferId,
    { reason: "Synthetic reversal", idempotencyKey: randomUUID() }, user.id);
  assert.equal(reversed.restoringDestination.carryAfter, "50017.00");
  assert.equal(await prisma.bankTransaction.count(), bankRowsBeforeTransfer);
  assert.equal((await prisma.memberEventCampaignAllocation.aggregate({ where: { eventCampaignId: campaign.id,
    allocationStatus: "ACTIVE" }, _sum: { amountDelta: true } }))._sum.amountDelta?.toFixed(2), "0.00");
  const transferPeriod = await getFinancialIntegrityPreview({ periodMode: "MONTH", month: currentBusinessMonthValue(),
    page: 1, pageSize: 25 });
  assert.equal(transferPeriod.carryTransfers.total, 2);
  assert.deepEqual(new Set(transferPeriod.carryTransfers.items.map(row => `${row.source?.code}-${row.destination?.code}-${row.amount}`)),
    new Set(["017-019-50000.00", "019-017-50000.00"]));
  assert.ok(transferPeriod.carryTransfers.items.some(row => row.reversalOfTransferId === forward.transfer.transferId));
  const secondTransferPage = await getFinancialIntegrityPreview({ periodMode: "MONTH", month: currentBusinessMonthValue(),
    page: 1, pageSize: 1, transferPage: 2 });
  assert.equal(secondTransferPage.detail.page, 1);
  assert.equal(secondTransferPage.carryTransfers.page, 2);
  assert.equal(secondTransferPage.carryTransfers.items.length, 1);

  // A submitted correction leaves the official FINALIZED rows untouched. Once
  // approved, the Event attribution moves without changing bank cash.
  await prisma.bankStatementUpload.update({ where: { id: statement.id }, data: { status: "CHECK" } });
  const pendingCorrection = await getFinancialIntegrityPreview(query);
  assert.equal(pendingCorrection.event.find(row => row.code === "017")?.grossAttributedClosing, "785051.00");
  await prisma.bankStatementUpload.update({ where: { id: statement.id }, data: { status: "FINALIZED" } });
  const classifiedExpense = await prisma.bankTransaction.findFirstOrThrow({ where: { statementUploadId: statement.id, rowNo: 8 } });
  await prisma.bankTransaction.update({ where: { id: classifiedExpense.id }, data: { eventCodeId: events[3].id } });
  const corrected = await getFinancialIntegrityPreview(query);
  assert.equal(corrected.bank[0].calculatedClosing, "1670108.00");
  assert.equal(corrected.event.find(row => row.code === "017")?.grossAttributedClosing, "805051.00");
  assert.equal(corrected.event.find(row => row.code === "020")?.grossAttributedClosing, "80020.00");

  const unallocatedExpense = await prisma.bankTransaction.findFirstOrThrow({ where: { statementUploadId: statement.id, rowNo: 9 } });
  await prisma.bankTransaction.update({ where: { id: unallocatedExpense.id },
    data: { reconciliationExcludedAt: new Date(), reconciliationExclusionReason: "Synthetic invalid source row" } });
  const excluded = await getFinancialIntegrityPreview(query);
  const excludedBankWorkspace = await getBankAccountWorkspace();
  assert.equal(excludedBankWorkspace.accounts[0].balance.reconciledBalance, excluded.bank[0].calculatedClosing);
  assert.equal(excludedBankWorkspace.accounts[0].balance.excludedMovement, "-10000.00");
  assert.deepEqual([excluded.bank[0].status, excluded.bank[0].calculatedClosing,
    excluded.bank[0].observedNet, excluded.exceptions[0].unassignedExpense],
    ["INCOMPLETE", "1680108.00", "670108.00", "0.00"]);

  const usdBank = await prisma.bankAccount.create({ data: { bankCode: "ZZZ", bankName: "Synthetic USD Bank",
    accountNo: "USD-TEST", accountName: "Foreign currency test", currencyCode: "USD",
    openingBalance: "100.00", openingBalanceDate: new Date("2025-12-31T00:00:00Z") } });
  const usdStatement = await prisma.bankStatementUpload.create({ data: { bankAccountId: usdBank.id,
    fileName: "synthetic-usd.csv", periodFrom: parsed.periodFrom, periodTo: parsed.periodTo,
    totalTransaction: 1, totalCredit: "10.50", totalDebit: "0.00", status: "FINALIZED", uploadedById: user.id } });
  await prisma.bankTransaction.create({ data: { statementUploadId: usdStatement.id,
    transactionDate: parsed.periodFrom, transactionType: "CR", description: "Synthetic foreign credit",
    originalAmount: "10.50", sourceType: "BANK", status: "FINALIZED" } });
  const mixedInquiry = await getTransactionInquiryWorkspace(transactionInquiryWorkspaceQuerySchema.parse({ periodMode: "DAY", date: "2026-01-01" }));
  assert.equal(mixedInquiry.summary.totalCredit, null);
  assert.equal(mixedInquiry.summary.totalDebit, null);
  assert.deepEqual(mixedInquiry.summary.currencyTotals.map(row => row.currencyCode), ["IDR", "USD"]);
  const mixedCurrency = await getFinancialIntegrityPreview(query);
  assert.equal(mixedCurrency.bank.length, 2);
  assert.equal(mixedCurrency.bank[1].currencyCode, "USD");
  assert.equal(mixedCurrency.event[0].openingStatus, "UNVERIFIED_CURRENCY");
  assert.equal(mixedCurrency.event[0].grossBankCredit, null);
  assert.equal(mixedCurrency.event[0].grossAttributedClosing, null);
  const { generateTransactionInquiryReport, formatReportMoney } = await import("../src/modules/reconciliation/transaction-inquiry/transaction-inquiry.service.js");
  const { transactionInquiryReportQuerySchema } = await import("../src/modules/reconciliation/transaction-inquiry/transaction-inquiry.schema.js");
  assert.equal(formatReportMoney("100.50", "USD"), "USD 100,50");
  const reportQuery = transactionInquiryReportQuerySchema.parse({ periodMode: "DAY", date: "2026-01-01" });
  await assert.rejects(generateTransactionInquiryReport(reportQuery, user.id), /multiple currencies/);
  const usdPdf = await generateTransactionInquiryReport({ ...reportQuery, bankAccountId: usdBank.id }, user.id);
  assert.match(usdPdf.buffer.toString("latin1"), /USD 10,50/);

  const outsider = await prisma.user.create({ data: { fullName: "No Inquiry Access", email: "outside-finance@example.invalid", passwordHash: "unused" } });
  const menu = await prisma.menu.create({ data: { menuCode: "RECON_TRANSACTION_INQUIRY", menuName: "Transaction Inquiry", menuType: "PAGE" } });
  const role = await prisma.role.create({ data: { roleCode: "FINANCE_VIEW", roleName: "Financial Inquiry" } });
  await prisma.userRole.create({ data: { userId: user.id, roleId: role.id } });
  await prisma.roleMenu.create({ data: { roleId: role.id, menuId: menu.id } });
  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const endpoint = `http://127.0.0.1:${address.port}/api/reconciliation/transaction-inquiry/financial-integrity?periodMode=DAY&date=2026-01-01`;
  const auth = (userId: string) => ({ Authorization: `Bearer ${jwt.sign({ sub: userId }, process.env.JWT_SECRET!)}` });
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(endpoint, { headers: auth(outsider.id) })).status, 403);
  const authorized = await fetch(endpoint, { headers: auth(user.id) });
  assert.equal(authorized.status, 200);
  assert.equal((await authorized.json() as { bank: Array<{ calculatedClosing: string }> }).bank[0].calculatedClosing, "1680108.00");
  const pdfResponse = await fetch(`${endpoint.replace("/financial-integrity?", "/financial-integrity/report?")}`, { headers: auth(user.id) });
  const pdfEndpoint = endpoint.replace("/financial-integrity?", "/financial-integrity/report?");
  assert.equal((await fetch(pdfEndpoint)).status, 401);
  assert.equal((await fetch(pdfEndpoint, { headers: auth(outsider.id) })).status, 403);
  assert.equal(pdfResponse.status, 200);
  assert.match(pdfResponse.headers.get("content-type") ?? "", /application\/pdf/);
  const pdfText = Buffer.from(await pdfResponse.arrayBuffer()).toString("latin1");
  assert.match(pdfText, /^%PDF-1\.4/);
  assert.match(pdfText, /1680108\.00/);
  assert.match(pdfText, /PARTIAL \/ NOT AUDITED/);

  for (const url of [endpoint, pdfEndpoint]) {
    const expired = jwt.sign({ sub: user.id }, process.env.JWT_SECRET!, { expiresIn: -1 });
    assert.equal((await fetch(url, { headers: { Authorization: "Bearer " + expired } })).status, 401);
    const forged = jwt.sign({ sub: user.id }, randomUUID());
    assert.equal((await fetch(url, { headers: { Authorization: "Bearer " + forged } })).status, 401);
  }
  await prisma.user.update({ where: { id: user.id }, data: { status: "INACTIVE" } });
  assert.equal((await fetch(endpoint, { headers: auth(user.id) })).status, 401);
  await prisma.user.update({ where: { id: user.id }, data: { status: "ACTIVE" } });
  await prisma.userRole.deleteMany({ where: { userId: user.id, roleId: role.id } });
  assert.equal((await fetch(endpoint, { headers: auth(user.id) })).status, 403);
  assert.equal((await fetch(pdfEndpoint, { headers: auth(user.id) })).status, 403);
  await prisma.userRole.create({ data: { userId: user.id, roleId: role.id } });

  const chainedBank = await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "Synthetic chained BCA",
    accountNo: "777-0000000", accountName: "Synthetic empty periods", currencyCode: "IDR",
    openingBalance: "1000.00", openingBalanceDate: new Date("2025-12-31T00:00:00Z") } });
  const chainedAttemptIds: string[] = [];
  for (const [from, to] of [[1, 7], [8, 14], [15, 21], [22, 31]]) {
    const periodFrom = new Date(`2026-01-${String(from).padStart(2, "0")}T00:00:00Z`);
    const periodTo = new Date(`2026-01-${String(to).padStart(2, "0")}T00:00:00Z`);
    const part = await prisma.bankStatementUpload.create({ data: { bankAccountId: chainedBank.id,
      fileName: `empty-${from}-${to}.csv`, periodFrom, periodTo, totalTransaction: 0,
      totalCredit: "0.00", totalDebit: "0.00", status: "FINALIZED", uploadedById: user.id } });
    const attempt = await prisma.bankStatementUploadAttempt.create({ data: { bankAccountId: chainedBank.id,
      statementUploadId: part.id, fileName: part.fileName, sourceFileFormat: "CSV", sourceTotalTransaction: 0,
      sourceTotalCredit: "0.00", sourceTotalDebit: "0.00", sourcePeriodFrom: periodFrom, sourcePeriodTo: periodTo,
      sourceCurrencyCode: "IDR", sourceOpeningBalance: "1000.00", sourceClosingBalance: "1000.00",
      importedTransactionCount: 0, duplicateTransactionCount: 0, uploadedById: user.id } });
    chainedAttemptIds.push(attempt.id);
  }
  const monthQuery = { ...query, periodMode: "MONTH" as const, month: "2026-01" };
  const chain = await getFinancialIntegrityPreview(monthQuery);
  assert.deepEqual([chain.bank.find(row => row.bankAccountId === chainedBank.id)?.status,
    chain.bank.find(row => row.bankAccountId === chainedBank.id)?.actualClosing], ["MATCHED", "1000.00"]);
  await prisma.bankStatementUploadAttempt.update({ where: { id: chainedAttemptIds[1] },
    data: { sourcePeriodFrom: new Date("2026-01-09T00:00:00Z") } });
  assert.match((await getFinancialIntegrityPreview(monthQuery)).bank.find(row => row.bankAccountId === chainedBank.id)?.coverageReason ?? "", /missing date/);
  await prisma.bankStatementUploadAttempt.update({ where: { id: chainedAttemptIds[1] },
    data: { sourcePeriodFrom: new Date("2026-01-07T00:00:00Z") } });
  assert.match((await getFinancialIntegrityPreview(monthQuery)).bank.find(row => row.bankAccountId === chainedBank.id)?.coverageReason ?? "", /overlap/);
});
