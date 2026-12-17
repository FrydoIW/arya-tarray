import { PdfDocument } from "./transaction-inquiry.pdf.js";
export function buildFinancialIntegrityPdf(report) {
    const document = new PdfDocument();
    let page = document.addPage();
    let top = 40;
    const line = (value, bold = false) => {
        for (const part of value.replace(/\s+/g, " ").match(/.{1,96}(?:\s|$)|.{96}/g) ?? []) {
            if (top > 530) {
                page = document.addPage();
                top = 40;
            }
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
    line("EVENT PROFIT REPORT - HISTORICAL VALUE, NOT BANK CASH", true);
    for (const row of report.eventProfit.rows) {
        line(`${row.code} ${row.eventName} (${row.scope === "PARENT_TOTAL" ? "PARENT TOTAL" : row.scope === "CHILD" ? "CHILD" : row.eventType}) | ${row.status}`, true);
        line(`Initial ${row.initialAccumulatedProfit ?? "UNAVAILABLE"} through ${row.lastProfitCalculationDate ?? "UNAVAILABLE"} | before period ${row.accumulatedProfitBeforePeriod ?? "UNAVAILABLE"}`);
        line(`Income ${row.periodAllocatedIncome ?? "UNAVAILABLE"} | expense ${row.periodExpense ?? "UNAVAILABLE"} | period profit ${row.periodProfit ?? "UNAVAILABLE"} | accumulated ${row.accumulatedProfit ?? "UNAVAILABLE"}`);
        line(row.reason);
    }
    line("BUSINESS MOVEMENT RECONCILIATION", true);
    line(`Bank net ${report.businessMovement.bankNetMovement ?? "UNAVAILABLE"} | Event net ${report.businessMovement.classifiedEventMovement ?? "UNAVAILABLE"} | wallet net ${report.businessMovement.netWalletMovement ?? "UNAVAILABLE"}`);
    line(`Other evidenced bank movement ${report.businessMovement.otherEvidencedBankMovement ?? "UNAVAILABLE"} | difference ${report.businessMovement.difference ?? "UNAVAILABLE"} | ${report.businessMovement.status}`);
    line(report.businessMovement.reason);
    line("EVENT FUND AND WALLET - GLOBAL IDR EVIDENCE", true);
    for (const row of report.event) {
        line(`${row.code} ${row.eventName} (${row.eventType}) | ${row.allocationStatus} | allocated closing ${row.allocatedFundClosing ?? "UNAVAILABLE"}`, true);
        line(`Opening ${row.openingBalance ?? "UNAVAILABLE"} | bank credit ${row.grossBankCredit ?? "UNAVAILABLE"} | expense ${row.grossBankDebit ?? "UNAVAILABLE"}`);
        line(`Gross attributed ${row.grossAttributedClosing ?? "UNAVAILABLE"} | allocation evidence ${row.allocatedActivityEvidence ?? "UNAVAILABLE"}`);
        if ("allocatedIncome" in row)
            line("Allocated income " + row.allocatedIncome + " | allocation expense " + row.expense
                + " | wallet " + row.wallet + " | pending " + row.pendingAllocation);
        line("Period allocated movement " + (row.periodAllocatedMovement ?? "UNAVAILABLE") + " | " + row.periodMovementStatus);
        line(`Transfer in ${row.internalTransferIn ?? "UNAVAILABLE"} | out ${row.internalTransferOut ?? "UNAVAILABLE"} | ${row.allocationReason}`);
    }
    line("WALLET EVIDENCE", true);
    if (report.structuredBaseline.baseline) {
        line("LEGACY OPENING COMPOSITION - OPTIONAL HISTORICAL EVIDENCE", true);
        line("Structured baseline " + report.structuredBaseline.status + " | " + report.structuredBaseline.reasonCode);
        line("Effective date " + report.structuredBaseline.baseline.effectiveDate.toISOString().slice(0, 10)
            + " | currency " + report.structuredBaseline.baseline.currencyCode);
        line("Evidence " + report.structuredBaseline.baseline.evidenceReference);
        for (const entry of report.structuredBaseline.baseline.lines)
            line(entry.kind + " | " + (entry.bankAccountId ?? entry.eventCodeId ?? "GLOBAL IDR") + " | " + entry.amount.toFixed(2));
    }
    line(`TIME_BASED ${report.wallet.timeBasedEvidence ?? "UNAVAILABLE"} | CAMPAIGN ${report.wallet.campaignEvidence ?? "UNAVAILABLE"} | ITEM_SALE ${report.wallet.itemSale.amount ?? "UNAVAILABLE"}`);
    line(`ITEM_SALE ${report.wallet.itemSale.status}, posting cutoff ${report.wallet.itemSale.cutoff}.`);
    if (report.wallet.itemSale.processingLimitExceeded)
        line("ITEM_SALE exceeds 20,000 ledger entries. Verification unavailable.");
    if (report.structuredBaseline.baseline) {
        line(`Legacy opening discrepancy ${report.openingDiscrepancy.amount ?? "UNAVAILABLE"} (${report.openingDiscrepancy.status})`);
        line(report.openingDiscrepancy.reason);
        line("Legacy fund partition " + report.financialPartition.status + " | bank minus accounted "
            + (report.financialPartition.difference ?? "UNAVAILABLE"));
    }
    line("Date basis TIME_BASED/CAMPAIGN/STANDARD effective date; ITEM_SALE posting time.");
    line("UNRESOLVED AND UNALLOCATED EVIDENCE", true);
    for (const row of report.exceptions)
        line(`${row.currencyCode}: unassigned income ${row.unassignedIncome}, donor ${row.unresolvedIdentityIncome}, expense ${row.unassignedExpense}`);
    for (const note of report.notes)
        line(note);
    document.pages.forEach((item, index) => {
        item.line(36, 562, 806, 562);
        item.text(36, 577, `Arya Tarray - evidence only - page ${index + 1} of ${document.pages.length}`, 7);
    });
    return document.build();
}
