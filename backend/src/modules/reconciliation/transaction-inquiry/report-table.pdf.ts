import type { PdfDocument, PdfPage } from "./transaction-inquiry.pdf.js";
import { reportLogo } from "./report-logo.js";

export const REPORT_COLORS = {
  navy: "#132F4B", gold: "#D8A94A", teal: "#116F69", ink: "#172D46",
  muted: "#60738A", line: "#DCE5ED", pale: "#F3F7FA", group: "#EAF1F6", white: "#FFFFFF"
} as const;

export function drawBrandedReportHeader(document: PdfDocument, page: PdfPage, title: string, subtitle: string) {
  const logo = document.images[0]?.name ?? document.addJpeg(reportLogo, 240, 160);
  page.fillRect(0, 0, 842, 105, REPORT_COLORS.navy);
  page.fillRect(36, 24, 69, 51, REPORT_COLORS.white);
  page.image(logo, 39, 26, 63, 47);
  page.fillRect(116, 27, 3, 47, REPORT_COLORS.gold);
  page.coloredText(132, 39, "YAYASAN ARYA TARRAY NUSANTARA", 8, true, "#DCE8F0");
  page.coloredText(132, 66, title, 20, true, REPORT_COLORS.white);
  page.coloredText(132, 87, subtitle, 8, false, "#DCE8F0");
  return 124;
}

export function drawBrandedReportFooter(page: PdfPage, index: number, count: number, label: string) {
  page.coloredLine(36, 559, 806, 559, REPORT_COLORS.line);
  page.fillRect(36, 559, 34, 2, REPORT_COLORS.gold);
  page.coloredText(36, 577, "ARYA TARRAY NUSANTARA", 7, true, REPORT_COLORS.navy);
  page.coloredText(207, 577, label, 7, false, REPORT_COLORS.muted);
  page.coloredText(745, 577, `${index} / ${count}`, 7, true, REPORT_COLORS.navy);
}

export function drawReportSection(page: PdfPage, top: number, title: string, detail?: string) {
  page.fillRect(36, top - 9, 3, 17, REPORT_COLORS.gold);
  page.coloredText(47, top + 3, title.toUpperCase(), 9, true, REPORT_COLORS.navy);
  if (detail) page.coloredText(47, top + 17, detail, 7, false, REPORT_COLORS.muted);
  return top + (detail ? 31 : 20);
}

export function tableLines(value: string, width: number, fontSize = 7): string[] {
  const limit = Math.max(5, Math.floor(width / (fontSize * 0.56)));
  const words = value.replace(/\s+/g, " ").trim().split(" ");
  const lines: string[] = [];
  let line = "";
  for (let word of words) {
    if (line && line.length + word.length + 1 > limit) { lines.push(line); line = ""; }
    while (word.length > limit) { lines.push(word.slice(0, limit)); word = word.slice(limit); }
    line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.length ? lines : ["-"];
}

export function drawReportTableRow(page: PdfPage, top: number, widths: number[], cells: string[], header = false,
  style: { group?: boolean; child?: boolean; alternate?: boolean; numericColumns?: number[]; compact?: boolean } = {}) {
  const wrapped = widths.map((width, i) => tableLines(cells[i] ?? "-", width - 10));
  const height = header ? Math.max(27, 12 + Math.max(...wrapped.map(lines => lines.length)) * 10)
    : style.compact ? Math.max(20, 8 + Math.max(...wrapped.map(lines => lines.length)) * 9)
      : Math.max(26, 12 + Math.max(...wrapped.map(lines => lines.length)) * 10);
  page.fillRect(36, top, widths.reduce((sum, width) => sum + width, 0), height,
    header ? REPORT_COLORS.navy : style.group ? REPORT_COLORS.group : style.alternate ? REPORT_COLORS.pale : REPORT_COLORS.white);
  let x = 36;
  for (let i = 0; i < widths.length; i++) {
    wrapped[i].forEach((line, index) => {
      const numeric = style.numericColumns?.includes(i) && wrapped[i].length === 1;
      const estimate = line.length * 7 * 0.52;
      const textX = numeric ? x + widths[i] - 7 - estimate : x + (style.child && i === 0 ? 15 : 7);
      page.coloredText(textX, top + (style.compact && !header ? 13 : 16) + index * (style.compact ? 9 : 10), line, 7, header || (style.group === true && i === 0),
        header ? REPORT_COLORS.white : REPORT_COLORS.ink);
    });
    x += widths[i];
    if (i < widths.length - 1) page.coloredLine(x, top + 5, x, top + height - 5,
      header ? "#3A5269" : REPORT_COLORS.line, 0.35);
  }
  page.coloredLine(36, top + height, x, top + height, REPORT_COLORS.line, 0.4);
  return height;
}

export function reportTableRowHeight(widths: number[], cells: string[], compact = false) {
  const count = Math.max(...widths.map((width, i) => tableLines(cells[i] ?? "-", width - 10).length));
  return compact ? Math.max(20, 8 + count * 9) : Math.max(26, 12 + count * 10);
}

export function reportMoney(value: string | null | undefined) {
  if (value == null) return "Unavailable";
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  return `${negative ? "-" : ""}Rp${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${fraction.padEnd(2, "0").slice(0, 2)}`;
}
