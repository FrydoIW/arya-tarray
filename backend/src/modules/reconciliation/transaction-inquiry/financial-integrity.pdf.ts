import { PdfDocument, type PdfPage } from "./transaction-inquiry.pdf.js";
import type { getFinancialIntegrityPreview } from "./financial-integrity.service.js";
import { drawBrandedReportFooter, drawBrandedReportHeader, drawReportSection, drawReportTableRow, REPORT_COLORS, reportMoney, reportTableRowHeight } from "./report-table.pdf.js";

type Report = Awaited<ReturnType<typeof getFinancialIntegrityPreview>>;

export function buildFinancialIntegrityPdf(report: Report) {
  const document = new PdfDocument();
  let page: PdfPage = document.addPage();
  const subtitle = `${report.period.from} to ${report.period.to}  |  Evidence snapshot  |  IDR`;
  let top = drawBrandedReportHeader(document, page, "Financial Integrity", subtitle);
  const newPage = () => {
    page = document.addPage();
    top = drawBrandedReportHeader(document, page, "Financial Integrity", `${subtitle}  |  Continued`);
  };
  const line = (value: string, bold = false) => {
    for (const part of value.replace(/\s+/g, " ").match(/.{1,96}(?:\s|$)|.{96}/g) ?? []) {
      if (top > 530) newPage();
      page.coloredText(36, top, part, bold ? 8.5 : 7.5, bold, bold ? REPORT_COLORS.ink : REPORT_COLORS.muted);
      top += bold ? 16 : 12;
    }
  };
  const section = (title: string, detail?: string) => {
    if (top + 75 > 540) newPage();
    top = drawReportSection(page, top + 10, title, detail);
  };
  const table = (widths: number[], headers: string[], rows: string[][],
    rowKind?: (index: number) => "group" | "child" | undefined, compact = false) => {
    const header = () => { top += drawReportTableRow(page, top, widths, headers, true); };
    if (top + 60 > 540) newPage();
    header();
    for (const [index, cells] of rows.entries()) {
      const height = reportTableRowHeight(widths, cells, compact);
      if (top + height > 540) { newPage(); header(); }
      const kind = rowKind?.(index);
      top += drawReportTableRow(page, top, widths, cells, false, {
        group: kind === "group", child: kind === "child", alternate: index % 2 === 1, compact
      });
    }
    top += 11;
  };
  const bankAmount = (value: string | null, currency: string) => value == null ? "Unavailable"
    : currency === "IDR" ? reportMoney(value) : `${currency} ${value}`;
  const shortDate = (value: string) => new Intl.DateTimeFormat("en-GB", {
    day: "2-digit", month: "short", year: "numeric", timeZone: "UTC"
  }).format(new Date(`${value}T00:00:00.000Z`));
  const localTime = (value: string) => `${new Date(value).toLocaleString("en-GB", { timeZone: "Asia/Jakarta" })} WIB`;
  page.fillRect(36, top, 770, 39, REPORT_COLORS.group);
  page.fillRect(36, top, 4, 39, REPORT_COLORS.gold);
  page.coloredText(50, top + 16, "EVIDENCE REPORT  /  PARTIAL, NOT AUDITED", 8, true, REPORT_COLORS.navy);
  page.coloredText(50, top + 31, `Generated ${localTime(report.generatedAt)}  |  Snapshot ${localTime(report.dataCutoff)}  |  Bank ${report.bankAccountFilter ?? "ALL"}`, 7, false, REPORT_COLORS.muted);
  top += 48;
  section("Bank reconciliation", "Statement balances and movement evidence by account.");
  table([100, 85, 75, 75, 85, 85, 85, 180], ["Bank account", "Opening / date", "Period credit", "Period debit", "Recorded close", "Statement close", "Difference", "Evidence / status"], report.bank.map(row => {
    const latest = row.latestStatement;
    const opening = row.periodOpening ?? row.configuredOpening;
    const postedClose = row.calculatedClosing ?? latest?.calculatedClosing ?? null;
    const statementClose = row.actualClosing ?? latest?.statementClosing ?? null;
    const difference = row.difference ?? latest?.difference ?? null;
    const initialDate = row.periodOpening == null && row.configuredOpening != null && row.openingDate
      ? ` / ${shortDate(row.openingDate)}` : "";
    const observedDate = row.status !== "MATCHED" && latest ? ` / ${shortDate(latest.to!)}` : "";
    const status = latest && row.status !== "MATCHED"
      ? `INCOMPLETE for full period ${report.period.from} to ${report.period.to}. Credit/debit cover the selected period. Closing balances and difference use only the latest finalized statement (${latest.from} to ${latest.to}); full-period reconciliation is not verified. ${row.coverageReason ?? ""}`
      : `${row.status}. ${row.coverageReason ?? "Complete evidence"}. Statement: ${row.closingEvidenceStatus}.`;
    return [
      `${row.bankCode} ${row.accountNo} ${row.currencyCode}`,
      `${bankAmount(opening, row.currencyCode)}${initialDate}`,
      bankAmount(row.credit, row.currencyCode), bankAmount(row.debit, row.currencyCode),
      `${bankAmount(postedClose, row.currencyCode)}${postedClose ? observedDate : ""}`,
      `${bankAmount(statementClose, row.currencyCode)}${statementClose ? observedDate : ""}`,
      `${bankAmount(difference, row.currencyCode)}${difference ? observedDate : ""}`,
      status
    ];
  }));
  section("Event profit", "Historical reporting value; separate from bank cash.");
  line("Parent totals include child values; child rows are details.");
  table([130, 85, 75, 75, 75, 85, 85, 160], ["Event / scope", "Initial / cutoff", "Before period", "Income", "Expense", "Period profit", "Accumulated", "Status / reason"], report.eventProfit.rows.map(row => [
    `${row.code}${row.scope === "CHILD" && row.code.split(" / ").slice(1).join(" / ").toLocaleLowerCase() === row.eventName.toLocaleLowerCase() ? "" : ` ${row.eventName}`} (${row.scope === "PARENT_TOTAL" ? "Parent total" : row.scope === "CHILD" ? "Child" : row.eventType})`,
    `${reportMoney(row.initialAccumulatedProfit)} / ${row.lastProfitCalculationDate ?? "Unavailable"}`, reportMoney(row.accumulatedProfitBeforePeriod), reportMoney(row.periodAllocatedIncome), reportMoney(row.periodExpense), reportMoney(row.periodProfit), reportMoney(row.accumulatedProfit), `${row.status}: ${row.reason}`
  ]), index => report.eventProfit.rows[index].scope === "PARENT_TOTAL" ? "group" : report.eventProfit.rows[index].scope === "CHILD" ? "child" : undefined);
  section("Business movement reconciliation");
  table([170, 110, 490], ["Movement", "Amount (IDR)", "Evidence"], [
    ["Bank net", reportMoney(report.businessMovement.bankNetMovement), report.businessMovement.status],
    ["Classified event movement", reportMoney(report.businessMovement.classifiedEventMovement), ""],
    ["Wallet movement", reportMoney(report.businessMovement.netWalletMovement), ""],
    ["Other evidenced movement", reportMoney(report.businessMovement.otherEvidencedBankMovement), ""],
    ["Difference", reportMoney(report.businessMovement.difference), report.businessMovement.reason]
  ]);
  section("Event fund and wallet", "Global IDR evidence and allocation status.");
  table([120, 90, 90, 90, 90, 290], ["Event", "Opening", "Bank credit", "Bank expense", "Allocated closing", "Evidence / status"], report.event.map(row => [
    `${row.code} ${row.eventName} (${row.eventType})`, reportMoney(row.openingBalance), reportMoney(row.grossBankCredit), reportMoney(row.grossBankDebit), reportMoney(row.allocatedFundClosing),
    `${row.allocationStatus}: ${row.allocationReason}. Gross attributed ${reportMoney(row.grossAttributedClosing)}; allocation evidence ${reportMoney(row.allocatedActivityEvidence)}. ${"allocatedIncome" in row ? `Allocated income ${row.allocatedIncome}; expense ${row.expense}; wallet ${row.wallet}; pending ${row.pendingAllocation}. ` : ""}Period movement ${reportMoney(row.periodAllocatedMovement)} (${row.periodMovementStatus}). Transfer in ${reportMoney(row.internalTransferIn)}; out ${reportMoney(row.internalTransferOut)}.`
  ]));
  section("Wallet evidence", "Ledger balances are evidence; they are not additional bank receipts.");
  table([145, 115, 155, 355], ["Wallet", "Amount (IDR)", "Date basis", "Evidence / status"], [
    ["TIME_BASED", reportMoney(report.wallet.timeBasedEvidence), "Effective date", "Restated subscription ledger evidence"],
    ["CAMPAIGN", reportMoney(report.wallet.campaignEvidence), "Effective date", "Restated campaign ledger evidence"],
    ["STANDARD unused", reportMoney(report.wallet.standardEvidence), "Posting time", "Donor balance not yet allocated as donation"],
    ["ITEM_SALE", reportMoney(report.wallet.itemSale.amount), "Posting time",
      `${report.wallet.itemSale.status}. Snapshot ${localTime(report.wallet.itemSale.cutoff)}.${report.wallet.itemSale.processingLimitExceeded ? " Processing limit exceeded; verification unavailable." : ""}`]
  ]);
  if (report.structuredBaseline.baseline) {
    section("Legacy opening composition", "Optional historical evidence.");
    line("Structured baseline " + report.structuredBaseline.status + " | " + report.structuredBaseline.reasonCode);
    line("Effective date " + report.structuredBaseline.baseline.effectiveDate.toISOString().slice(0, 10)
      + " | currency " + report.structuredBaseline.baseline.currencyCode);
    line("Evidence " + report.structuredBaseline.baseline.evidenceReference);
    for (const entry of report.structuredBaseline.baseline.lines)
      line(entry.kind + " | " + (entry.bankAccountId ?? entry.eventCodeId ?? "GLOBAL IDR") + " | " + entry.amount.toFixed(2));
  }
  if (report.structuredBaseline.baseline) {
    line(`Legacy opening discrepancy ${report.openingDiscrepancy.amount ?? "UNAVAILABLE"} (${report.openingDiscrepancy.status})`);
    line(report.openingDiscrepancy.reason);
    line("Legacy fund partition " + report.financialPartition.status + " | bank minus accounted "
      + (report.financialPartition.difference ?? "UNAVAILABLE"));
  }
  if (top + 58 + Math.min(report.exceptions.length * 6, 6) * 26 > 540) newPage();
  section("Unresolved and unallocated evidence", "Amounts that need separate classification or supporting evidence.");
  const exceptionLabels = [
    ["Unassigned income", "Income without a Final Event"],
    ["Unresolved donor", "Income without resolved donor identity"],
    ["Unassigned expense", "Expense without a Final Event"],
    ["Pending bank movement", "Bank rows awaiting finalization"],
    ["Excluded bank movement", "Excluded source rows kept as evidence"],
    ["Manual adjustment", "Business adjustment, not a bank row"]
  ] as const;
  table([65, 175, 110, 420], ["Currency", "Category", "Amount", "Meaning"], report.exceptions.flatMap(row => [
    [row.currencyCode, exceptionLabels[0][0], bankAmount(row.unassignedIncome, row.currencyCode), exceptionLabels[0][1]],
    [row.currencyCode, exceptionLabels[1][0], bankAmount(row.unresolvedIdentityIncome, row.currencyCode), exceptionLabels[1][1]],
    [row.currencyCode, exceptionLabels[2][0], bankAmount(row.unassignedExpense, row.currencyCode), exceptionLabels[2][1]],
    [row.currencyCode, exceptionLabels[3][0], bankAmount(row.pendingBankMovement, row.currencyCode), exceptionLabels[3][1]],
    [row.currencyCode, exceptionLabels[4][0], bankAmount(row.excludedBankMovement, row.currencyCode), exceptionLabels[4][1]],
    [row.currencyCode, exceptionLabels[5][0], bankAmount(row.manualMovement, row.currencyCode), exceptionLabels[5][1]]
  ]));
  const noteExplanations = new Map([
    ["Gross attributed closing includes finalized manual adjustments and is not allocated event fund.",
      ["Gross event attribution", "Includes finalized manual adjustments. It is not allocated event fund."]],
    ["TIME_BASED and CAMPAIGN wallet figures are restated effective-date ledger evidence; ITEM_SALE is posting-time evidence. Do not add these to gross bank receipts.",
      ["Wallet date basis", "TIME_BASED and CAMPAIGN use effective dates; ITEM_SALE uses posting time. Do not add these balances to gross bank receipts."]],
    ["Bank reconciliation excludes manual adjustments; excluded source rows remain visible as evidence.",
      ["Bank reconciliation", "Manual adjustments are excluded. Excluded source rows remain visible as evidence."]],
    ["Global event amounts are unavailable when any bank account has a non-IDR currency, because Event Opening Balance has no currency dimension.",
      ["Currency scope", "Global event amounts are unavailable if any bank account is non-IDR; Event Opening Balance has no currency dimension."]],
    ["A regenerated historical report reflects currently approved corrections, not an archived prior PDF.",
      ["Regenerated reports", "A new report reflects currently approved corrections and can differ from an earlier PDF."]]
  ]);
  if (report.notes.length) {
    section("Reading notes");
    table([170, 600], ["Topic", "Explanation"], report.notes.map(note => noteExplanations.get(note) ?? ["Additional note", note]), undefined, true);
  }
  document.pages.forEach((item, index) => {
    drawBrandedReportFooter(item, index + 1, document.pages.length, "Evidence only  /  Not audited");
  });
  return document.build();
}
