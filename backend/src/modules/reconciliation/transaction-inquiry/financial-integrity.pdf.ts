import { PdfDocument, type PdfPage } from "./transaction-inquiry.pdf.js";
import type { getFinancialIntegrityPreview } from "./financial-integrity.service.js";

type Report = Awaited<ReturnType<typeof getFinancialIntegrityPreview>>;

export function buildFinancialIntegrityPdf(report: Report) {
  const document = new PdfDocument();
  let page: PdfPage = document.addPage();
  let top = 40;
  const line = (value: string, bold = false) => {
    for (const part of value.replace(/\s+/g, " ").match(/.{1,96}(?:\s|$)|.{96}/g) ?? []) {
      if (top > 530) { page = document.addPage(); top = 40; }
      page.text(36, top, part, bold ? 9 : 7.5, bold);
      top += bold ? 18 : 13;
    }
  };
  line("FINANCIAL INTEGRITY EVIDENCE REPORT - PARTIAL / NOT AUDITED", true);
  line(`Period ${report.period.from} to ${report.period.to} | generated ${report.generatedAt}`);
  line(`Snapshot cutoff ${report.dataCutoff} | bank filter ${report.bankAccountFilter ?? "ALL"}`);
  line("BANK RECONCILIATION", true);
  for (const row of report.bank) {
    line(`${row.bankCode} ${row.accountNo} ${row.currencyCode} | ${row.status} | ${row.coverageReason ?? "complete evidence"}`, true);
    line(`Opening ${row.periodOpening ?? "UNAVAILABLE"} | credit ${row.credit} | debit ${row.debit} | calculated ${row.calculatedClosing ?? "UNAVAILABLE"}`);
    line(`Statement closing ${row.actualClosing ?? "UNAVAILABLE"} (${row.closingEvidenceStatus}) | calculated minus statement ${row.difference ?? "UNAVAILABLE"} | evidence ${row.evidenceCount}`);
    line(`Observed ${row.observedNet} | pending ${row.pendingNet} | excluded ${row.excludedNet} | manual ${row.manualNet}`);
  }
  line("EVENT FUND AND WALLET - GLOBAL IDR EVIDENCE", true);
  for (const row of report.event) {
    line(`${row.code} ${row.eventName} (${row.eventType}) | ${row.allocationStatus} | allocated closing ${row.allocatedFundClosing ?? "UNAVAILABLE"}`, true);
    line(`Opening ${row.openingBalance ?? "UNAVAILABLE"} | bank credit ${row.grossBankCredit ?? "UNAVAILABLE"} | expense ${row.grossBankDebit ?? "UNAVAILABLE"}`);
    line(`Gross attributed ${row.grossAttributedClosing ?? "UNAVAILABLE"} | allocation evidence ${row.allocatedActivityEvidence ?? "UNAVAILABLE"}`);
    if ("allocatedIncome" in row) line("Allocated income " + row.allocatedIncome + " | allocation expense " + row.expense
      + " | wallet " + row.wallet + " | pending " + row.pendingAllocation);
    line("Period allocated movement " + (row.periodAllocatedMovement ?? "UNAVAILABLE") + " | " + row.periodMovementStatus);
    line(`Transfer in ${row.internalTransferIn ?? "UNAVAILABLE"} | out ${row.internalTransferOut ?? "UNAVAILABLE"} | ${row.allocationReason}`);
  }
  line("WALLET AND OPENING COMPOSITION", true);
  line("Structured baseline " + report.structuredBaseline.status + " | " + report.structuredBaseline.reasonCode);
  if (report.structuredBaseline.baseline) {
    line("Effective date " + report.structuredBaseline.baseline.effectiveDate.toISOString().slice(0, 10)
      + " | currency " + report.structuredBaseline.baseline.currencyCode);
    line("Evidence " + report.structuredBaseline.baseline.evidenceReference);
    for (const entry of report.structuredBaseline.baseline.lines)
      line(entry.kind + " | " + (entry.bankAccountId ?? entry.eventCodeId ?? "GLOBAL IDR") + " | " + entry.amount.toFixed(2));
  }
  line(`TIME_BASED ${report.wallet.timeBasedEvidence ?? "UNAVAILABLE"} | CAMPAIGN ${report.wallet.campaignEvidence ?? "UNAVAILABLE"} | ITEM_SALE ${report.wallet.itemSale.amount ?? "UNAVAILABLE"}`);
  line(`ITEM_SALE ${report.wallet.itemSale.status}, posting cutoff ${report.wallet.itemSale.cutoff}; opening composition ${report.structuredBaseline.status}.`);
  if (report.wallet.itemSale.processingLimitExceeded) line("ITEM_SALE exceeds 20,000 ledger entries. Verification unavailable.");
  line(`Opening discrepancy ${report.openingDiscrepancy.amount ?? "UNAVAILABLE"} (${report.openingDiscrepancy.status})`);
  line(report.openingDiscrepancy.reason);
  line("Verified unallocated opening " + (report.openingDiscrepancy.verifiedUnallocatedOpening ?? "UNAVAILABLE"));
  line("FINANCIAL PARTITION", true);
  line("Accounted fund " + (report.financialPartition.accountedFund ?? "UNAVAILABLE") + " | bank minus accounted "
    + (report.financialPartition.difference ?? "UNAVAILABLE") + " | " + report.financialPartition.status);
  line("Unallocated closing " + (report.financialPartition.unallocatedFund ?? "UNAVAILABLE")
    + " | unresolved unassigned expense " + report.financialPartition.unresolvedUnassignedExpense);
  line("Date basis TIME_BASED/CAMPAIGN/STANDARD effective date; ITEM_SALE posting time. Opening wallet amounts use approved source evidence.");
  line("UNRESOLVED AND UNALLOCATED EVIDENCE", true);
  for (const row of report.exceptions) line(`${row.currencyCode}: unassigned income ${row.unassignedIncome}, donor ${row.unresolvedIdentityIncome}, expense ${row.unassignedExpense}`);
  for (const note of report.notes) line(note);
  document.pages.forEach((item, index) => {
    item.line(36, 562, 806, 562);
    item.text(36, 577, `Arya Tarray - evidence only - page ${index + 1} of ${document.pages.length}`, 7);
  });
  return document.build();
}
