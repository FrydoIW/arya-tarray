import { PdfDocument, type PdfPage } from "./transaction-inquiry.pdf.js";
import type { getEventProfitReport } from "./event-profit-report.service.js";
import { drawBrandedReportFooter, drawBrandedReportHeader, drawReportSection, drawReportTableRow, REPORT_COLORS, reportTableRowHeight } from "./report-table.pdf.js";

type ProfitReport = Awaited<ReturnType<typeof getEventProfitReport>>;
const LEFT = 36;
const RIGHT = 806;
const BOTTOM = 545;
const money = (value: string | null) => {
  if (value == null) return "Unavailable";
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  return `${negative ? "-" : ""}Rp${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${fraction.padEnd(2, "0").slice(0, 2)}`;
};
const sumReportedProfit = (report: ProfitReport): string | null => {
  const rows = report.rows.filter(row => row.scope !== "CHILD");
  if (!rows.length || rows.some(row => row.accumulatedProfit == null)) return null;
  const total = rows.reduce((sum, row) => {
    const value = row.accumulatedProfit!;
    const negative = value.startsWith("-");
    const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
    const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0").slice(0, 2));
    return sum + (negative ? -cents : cents);
  }, 0n);
  const absolute = total < 0n ? -total : total;
  return `${total < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
};
const periodName = (mode: string) => ({
  MONTH: "Monthly", YEAR: "Yearly", CUSTOM: "Custom range", ALL_TIME: "All time"
})[mode] ?? mode;
const wrap = (value: string, limit: number) => {
  const words = value.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (current && (current + " " + word).length > limit) { lines.push(current); current = word; }
    else current = current ? current + " " + word : word;
  }
  if (current) lines.push(current);
  return lines;
};
const readableNote = (note: string) => ({
  "Initial profit is a historical reporting value; it never changes bank cash or donor wallets.":
    "Profit awal adalah nilai historis laporan; tidak mengubah saldo bank atau dompet donatur.",
  "Parent totals include child profit and shared event movement. Child rows are detail.":
    "Total parent sudah mencakup profit child dan pergerakan bersama. Baris child adalah rincian.",
  "Reports are restated from currently approved ledger and correction state. Missing statement evidence remains unverified.":
    "Laporan mengikuti ledger dan koreksi yang disetujui saat ini. Bukti rekening koran yang belum lengkap belum terverifikasi."
})[note] ?? note;
const rowLabel = (row: ProfitReport["rows"][number]) => {
  if (row.scope !== "CHILD") return `${row.code} ${row.eventName} (${row.scope === "PARENT_TOTAL" ? "Parent total" : row.eventType})`;
  const childCode = row.code.split(" / ").slice(1).join(" / ");
  return `${row.code}${childCode.toLocaleLowerCase() === row.eventName.toLocaleLowerCase() ? "" : ` ${row.eventName}`} (Child)`;
};

export function buildEventProfitPdf(report: ProfitReport) {
  const document = new PdfDocument();
  let page: PdfPage = document.addPage();
  const subtitle = `${periodName(report.periodMode)}  |  ${report.period.from} to ${report.period.to}  |  IDR`;
  let top = drawBrandedReportHeader(document, page, "Event Profit Report", subtitle);
  const newPage = () => {
    page = document.addPage();
    top = drawBrandedReportHeader(document, page, "Event Profit Report", `${subtitle}  |  Continued`);
  };
  const need = (height: number) => { if (top + height > BOTTOM) newPage(); };
  const text = (value: string, size = 9, bold = false, indent = 0) => {
    const lines = wrap(value, size >= 10 ? 98 : 128);
    need(lines.length * (size + 5));
    for (const line of lines) { page.coloredText(LEFT + indent, top, line, size, bold, bold ? REPORT_COLORS.ink : REPORT_COLORS.muted); top += size + 5; }
  };
  page.coloredText(LEFT, top + 3, `Generated ${new Date(report.generatedAt).toLocaleString("en-GB", { timeZone: "Asia/Jakarta" })} WIB`, 8, false, REPORT_COLORS.muted);
  page.coloredText(LEFT + 390, top + 3, `Data snapshot ${new Date(report.dataCutoff).toLocaleString("en-GB", { timeZone: "Asia/Jakarta" })} WIB`, 8, false, REPORT_COLORS.muted);
  top += 19;
  const reportedSum = sumReportedProfit(report);
  const provisional = report.aggregateStatus !== "CALCULATED";
  const partialRows = report.rows.filter(row => row.status === "PARTIAL_HISTORY");
  const issues = report.rows.filter(row => row.status !== "CALCULATED" && row.status !== "PARTIAL_HISTORY");
  const cutoffs = [...new Set(partialRows.map(row => row.lastProfitCalculationDate).filter((date): date is string => date != null))];
  const completeCutoffs = partialRows.length > 0 && partialRows.every(row => row.lastProfitCalculationDate != null);
  const cutoffLabel = completeCutoffs && cutoffs.length === 1
    ? new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${cutoffs[0]}T00:00:00.000Z`))
    : null;
  const summaryMessage = issues.length ? "Ada data yang perlu ditinjau. Lihat catatan laporan."
    : cutoffLabel ? `Rincian hingga ${cutoffLabel} belum tersedia.`
    : partialRows.length ? "Rincian sebelum cutoff tiap event belum tersedia."
    : "Total belum dapat diverifikasi. Lihat catatan laporan.";
  page.fillRect(LEFT, top, RIGHT - LEFT, 68, REPORT_COLORS.group);
  page.fillRect(LEFT, top, 4, 68, provisional ? REPORT_COLORS.gold : REPORT_COLORS.teal);
  page.coloredText(LEFT + 16, top + 22, provisional ? "REPORTED ACCUMULATED PROFIT  /  PROVISIONAL" : "TOTAL ACCUMULATED PROFIT", 8, true, REPORT_COLORS.muted);
  page.coloredText(LEFT + 16, top + 50, money(report.aggregateAccumulatedProfit ?? reportedSum), 20, true, REPORT_COLORS.navy);
  if (provisional) page.coloredText(LEFT + 390, top + 41, summaryMessage, 8, true, REPORT_COLORS.ink);
  top += 80;
  text("Parent totals include their children. Child details below are not added again.", 8);
  if (provisional) text("Provisional total sums displayed parent and standalone amounts; verification remains pending.", 8);
  if (partialRows.length) text(cutoffLabel
    ? `Untuk event dengan riwayat parsial, pendapatan, pengeluaran, dan profit periode dihitung setelah ${cutoffLabel}.`
    : "Untuk event dengan riwayat parsial, angka periode dihitung setelah cutoff masing-masing event.", 8);
  top += 6;
  top = drawReportSection(page, top, "Profit by event", "Income and expense reflect the selected reporting period.");

  const widths = [205, 130, 105, 105, 105, 120];
  const periodProfitLabel = report.periodMode === "MONTH" ? `Profit ${report.period.from.slice(0, 7)}` : "Period profit";
  const headers = ["Event / scope", "Initial profit / cutoff", "Income", "Expense", periodProfitLabel, "Accumulated profit"];
  const header = () => { top += drawReportTableRow(page, top, widths, headers, true, { numericColumns: [2, 3, 4, 5] }); };
  header();
  for (const [index, row] of report.rows.entries()) {
    const cells = [
      rowLabel(row),
      `${money(row.initialAccumulatedProfit)} / ${row.lastProfitCalculationDate ?? "Unavailable"}`,
      money(row.periodAllocatedIncome), money(row.periodExpense), money(row.periodProfit), money(row.accumulatedProfit)
    ];
    const height = reportTableRowHeight(widths, cells);
    if (top + height > BOTTOM) { newPage(); header(); }
    top += drawReportTableRow(page, top, widths, cells, false, {
      group: row.scope === "PARENT_TOTAL", child: row.scope === "CHILD", alternate: index % 2 === 1,
      numericColumns: [2, 3, 4, 5]
    });
  }
  top += 15;

  if (issues.length) {
    need(35);
    top = drawReportSection(page, top, "Events requiring review");
    for (const row of issues) text(`${row.code} ${row.eventName} (${row.scope}): ${row.status.replace(/_/g, " ")} - ${row.reason}`, 8);
  }

  if (report.notes.length) {
    const notes = report.notes.map(note => wrap(readableNote(note), 118));
    const boxHeight = 15 + notes.reduce((height, lines) => height + lines.length * 12 + 7, 0);
    need(36 + boxHeight);
    top = drawReportSection(page, top + 4, "Catatan laporan");
    page.fillRect(LEFT, top, RIGHT - LEFT, boxHeight, REPORT_COLORS.pale);
    let noteTop = top + 17;
    for (const lines of notes) {
      page.fillRect(LEFT + 13, noteTop - 7, 3, 3, REPORT_COLORS.teal);
      for (const line of lines) {
        page.coloredText(LEFT + 25, noteTop, line, 8.5, false, REPORT_COLORS.ink);
        noteTop += 12;
      }
      noteTop += 7;
    }
    top += boxHeight;
  }
  document.pages.forEach((item, index) => {
    drawBrandedReportFooter(item, index + 1, document.pages.length, "Internal financial report");
  });
  return document.build();
}
