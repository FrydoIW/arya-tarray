import { PdfDocument, type PdfPage } from "./transaction-inquiry.pdf.js";
import type { getEventProfitReport } from "./event-profit-report.service.js";

export function buildEventProfitPdf(report: Awaited<ReturnType<typeof getEventProfitReport>>) {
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
  line("EVENT PROFIT REPORT - EVIDENCE STATUS SHOWN PER EVENT", true);
  line(`${report.periodMode} | ${report.period.from} to ${report.period.to} | generated ${report.generatedAt}`);
  line(`Snapshot ${report.dataCutoff} | aggregate ${report.aggregateAccumulatedProfit ?? "UNAVAILABLE"} (${report.aggregateStatus})`);
  for (const row of report.rows) {
    line(`${row.code} ${row.eventName} (${row.scope === "PARENT_TOTAL" ? "PARENT TOTAL" : row.scope === "CHILD" ? "CHILD" : row.eventType}) | ${row.status}`, true);
    line(`Initial ${row.initialAccumulatedProfit ?? "UNAVAILABLE"} through ${row.lastProfitCalculationDate ?? "UNAVAILABLE"}`);
    line(`Before ${row.accumulatedProfitBeforePeriod ?? "UNAVAILABLE"} | income ${row.periodAllocatedIncome ?? "UNAVAILABLE"} | expense ${row.periodExpense ?? "UNAVAILABLE"}`);
    line(`Period profit ${row.periodProfit ?? "UNAVAILABLE"} | accumulated ${row.accumulatedProfit ?? "UNAVAILABLE"}`);
    if (row.sharedPeriodExpense != null) line(`Shared income ${row.sharedPeriodIncome} | shared expense ${row.sharedPeriodExpense}`);
    line(row.reason);
  }
  for (const note of report.notes) line(note);
  document.pages.forEach((item, index) => {
    item.line(36, 562, 806, 562);
    item.text(36, 577, `Arya Tarray - evidence only - page ${index + 1} of ${document.pages.length}`, 7);
  });
  return document.build();
}
