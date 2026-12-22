type PdfReportEventSummary = {
  code: string;
  eventName: string;
  transactions: number;
  amount: string;
};

type PdfReportTransaction = {
  date: string;
  description: string;
  referenceNo: string;
  type: string;
  amount: string;
  finalEvent: string;
  campaign: string;
  member: string;
  memberCode?: string;
  status: string;
};

export type TransactionInquiryPdfInput = {
  periodLabel: string;
  bankAccountLabel: string;
  statusLabel: string;
  finalEventLabel: string;
  childLabel?: string;
  campaignLabel?: string;
  memberLabel: string;
  memberLinkStatusLabel: string;
  searchLabel: string | null;
  generatedBy: string;
  generatedAt: string;
  summary: {
    totalTransactions: number;
    totalCredit: string;
    totalDebit: string;
    netMovement: string;
    incomingTransactions: number;
    outgoingTransactions: number;
    completeTransactions: number;
  };
  classifications: PdfReportEventSummary[];
  transactions: PdfReportTransaction[];
  includeFinancialSummary: boolean;
  includeClassificationSummary: boolean;
  includeTransactionDetail: boolean;
};

const PAGE_WIDTH = 842;
const PAGE_HEIGHT = 595;
const MARGIN = 36;

export function sanitizeReportDisplayText(value: string) {
  return value
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function ascii(value: string) {
  return sanitizeReportDisplayText(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[–—]/g, "-")
    .replace(/[·]/g, "-")
    .replace(/[^\x20-\x7E]/g, "?");
}

function escapePdf(value: string) {
  return ascii(value).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function estimateWidth(text: string, size: number) {
  return ascii(text).length * size * 0.52;
}

function truncate(text: string, maxWidth: number, size: number) {
  const clean = ascii(text);
  if (estimateWidth(clean, size) <= maxWidth) return clean;
  let result = clean;
  while (result.length > 1 && estimateWidth(`${result}...`, size) > maxWidth) result = result.slice(0, -1);
  return `${result}...`;
}

export class PdfPage {
  commands: string[] = [];

  coloredText(x: number, top: number, value: string, size: number, bold: boolean, color: string) {
    const y = PAGE_HEIGHT - top;
    const [r, g, b] = pdfColor(color);
    this.commands.push(`q ${r} ${g} ${b} rg BT /${bold ? "F2" : "F1"} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${escapePdf(value)}) Tj ET Q`);
  }

  fillRect(x: number, top: number, width: number, height: number, color: string) {
    const [r, g, b] = pdfColor(color);
    this.commands.push(`q ${r} ${g} ${b} rg ${x} ${PAGE_HEIGHT - top - height} ${width} ${height} re f Q`);
  }

  coloredLine(x1: number, top1: number, x2: number, top2: number, color: string, width = 0.5) {
    const [r, g, b] = pdfColor(color);
    this.commands.push(`q ${r} ${g} ${b} RG ${width} w ${x1} ${PAGE_HEIGHT - top1} m ${x2} ${PAGE_HEIGHT - top2} l S Q`);
  }

  image(name: string, x: number, top: number, width: number, height: number) {
    this.commands.push(`q ${width} 0 0 ${height} ${x} ${PAGE_HEIGHT - top - height} cm /${name} Do Q`);
  }

  text(x: number, top: number, value: string, size = 9, bold = false) {
    const y = PAGE_HEIGHT - top;
    this.commands.push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${escapePdf(value)}) Tj ET`);
  }

  line(x1: number, top1: number, x2: number, top2: number, width = 0.5) {
    this.commands.push(`${width} w ${x1} ${PAGE_HEIGHT - top1} m ${x2} ${PAGE_HEIGHT - top2} l S`);
  }

  rect(x: number, top: number, width: number, height: number, fillGray?: number, strokeGray = 0.86) {
    const y = PAGE_HEIGHT - top - height;
    if (fillGray !== undefined) this.commands.push(`${fillGray} g ${x} ${y} ${width} ${height} re f 0 g`);
    this.commands.push(`${strokeGray} G 0.6 w ${x} ${y} ${width} ${height} re S 0 G`);
  }

  content() {
    return this.commands.join("\n");
  }
}

function pdfColor(hex: string) {
  const value = hex.replace("#", "");
  return [0, 2, 4].map(index => (parseInt(value.slice(index, index + 2), 16) / 255).toFixed(3));
}

export class PdfDocument {
  pages: PdfPage[] = [];
  images: { name: string; data: Buffer; width: number; height: number }[] = [];
  addPage() { const page = new PdfPage(); this.pages.push(page); return page; }
  addJpeg(data: Buffer, width: number, height: number) {
    const name = `Im${this.images.length + 1}`;
    this.images.push({ name, data, width, height });
    return name;
  }

  build() {
    const objects: string[] = [];
    const pageRefs: number[] = [];
    const contentRefs: number[] = [];
    let next = 5;
    for (let i = 0; i < this.pages.length; i += 1) {
      pageRefs.push(next++);
      contentRefs.push(next++);
    }
    const imageRefs = this.images.map(() => next++);
    objects[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
    objects[2] = `<< /Type /Pages /Kids [${pageRefs.map((ref) => `${ref} 0 R`).join(" ")}] /Count ${pageRefs.length} >>`;
    objects[3] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`;
    objects[4] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>`;

    this.pages.forEach((page, index) => {
      const content = page.content();
      const xObjects = this.images.map((image, imageIndex) => `/${image.name} ${imageRefs[imageIndex]} 0 R`).join(" ");
      objects[pageRefs[index]] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << ${xObjects} >> >> /Contents ${contentRefs[index]} 0 R >>`;
      objects[contentRefs[index]] = `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`;
    });
    this.images.forEach((image, index) => {
      objects[imageRefs[index]] = `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.data.length} >>\nstream\n${image.data.toString("latin1")}\nendstream`;
    });

    let output = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
    const offsets: number[] = [0];
    for (let id = 1; id < objects.length; id += 1) {
      offsets[id] = Buffer.byteLength(output, "latin1");
      output += `${id} 0 obj\n${objects[id]}\nendobj\n`;
    }
    const xref = Buffer.byteLength(output, "latin1");
    output += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
    for (let id = 1; id < objects.length; id += 1) output += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
    output += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return Buffer.from(output, "latin1");
  }
}

function footer(page: PdfPage, pageNo: number, totalPages: number) {
  page.line(MARGIN, 562, PAGE_WIDTH - MARGIN, 562, 0.4);
  page.text(MARGIN, 577, "Arya Tarray Nusantara - Internal Use Only", 7);
  page.text(PAGE_WIDTH - MARGIN - 62, 577, `Page ${pageNo} of ${totalPages}`, 7);
}

function sectionTitle(page: PdfPage, top: number, title: string) {
  page.text(MARGIN, top, title, 12, true);
  page.line(MARGIN, top + 7, PAGE_WIDTH - MARGIN, top + 7, 0.5);
}

function drawReportHeader(page: PdfPage, input: TransactionInquiryPdfInput) {
  page.text(MARGIN, 39, "ARYA TARRAY NUSANTARA", 11, true);
  page.text(MARGIN, 66, "TRANSACTION ACTIVITY REPORT", 20, true);
  page.line(MARGIN, 80, PAGE_WIDTH - MARGIN, 80, 0.7);

  const labels = [
    ["Report Period", input.periodLabel],
    ["Bank Account", input.bankAccountLabel],
    ["Status", input.statusLabel],
    ["Final Event", input.finalEventLabel],
    ["Generated By", input.generatedBy],
    ["Generated At", input.generatedAt]
  ];
  const cellWidth = (PAGE_WIDTH - MARGIN * 2) / labels.length;
  labels.forEach(([label, value], index) => {
    const x = MARGIN + index * cellWidth;
    page.text(x, 99, label, 7, true);
    page.text(x, 116, truncate(value, cellWidth - 10, 8), 8);
  });
  page.text(MARGIN, 134, `Member: ${truncate(input.memberLabel, 350, 8)}`, 8);
  page.text(MARGIN + 390, 134, `Member Link: ${input.memberLinkStatusLabel}`, 8);
  page.text(MARGIN, 148, `Campaign: ${truncate(input.campaignLabel ?? "All Campaigns", 220, 8)}`, 8);
  page.text(MARGIN + 250, 148, `Child: ${truncate(input.childLabel ?? "All Children", 220, 8)}`, 8);
  if (input.searchLabel) page.text(MARGIN + 500, 148, `Search: ${truncate(input.searchLabel, 250, 8)}`, 8);
}

function drawFinancialSummary(page: PdfPage, input: TransactionInquiryPdfInput, top: number) {
  sectionTitle(page, top, "Filtered activity - credit, debit and net movement");
  const cards = [
    ["Total Transactions", String(input.summary.totalTransactions)],
    ["Total Credit", input.summary.totalCredit],
    ["Total Debit", input.summary.totalDebit],
    ["Net Movement", input.summary.netMovement]
  ];
  const gap = 10;
  const width = (PAGE_WIDTH - MARGIN * 2 - gap * 3) / 4;
  cards.forEach(([label, value], index) => {
    const x = MARGIN + index * (width + gap);
    page.rect(x, top + 18, width, 54, 0.975);
    page.text(x + 10, top + 35, label, 7, true);
    page.text(x + 10, top + 57, truncate(value, width - 20, 12), 12, true);
  });
  page.text(MARGIN, top + 92, `Incoming transactions: ${input.summary.incomingTransactions}`, 8);
  page.text(MARGIN + 190, top + 92, `Outgoing transactions: ${input.summary.outgoingTransactions}`, 8);
  page.text(MARGIN + 385, top + 92, `Complete transactions: ${input.summary.completeTransactions}`, 8);
}

function drawClassification(page: PdfPage, rows: PdfReportEventSummary[], top: number, title = "Income Classification Summary") {
  sectionTitle(page, top, title);
  const columns = [MARGIN, MARGIN + 80, MARGIN + 340, MARGIN + 520, PAGE_WIDTH - MARGIN];
  const headerTop = top + 18;
  page.rect(MARGIN, headerTop, PAGE_WIDTH - MARGIN * 2, 22, 0.96);
  ["Event Code", "Final Event", "Transactions", "Total Amount (IDR)"].forEach((label, i) => page.text(columns[i] + 6, headerTop + 14, label, 7, true));
  rows.forEach((row, index) => {
    const rowTop = headerTop + 22 + index * 22;
    page.line(MARGIN, rowTop + 22, PAGE_WIDTH - MARGIN, rowTop + 22, 0.25);
    const totalRow = row.code === "TOTAL";
    page.text(columns[0] + 6, rowTop + 14, row.code, 7.5, totalRow);
    page.text(columns[1] + 6, rowTop + 14, truncate(row.eventName, 245, 7.5), 7.5, totalRow);
    page.text(columns[2] + 6, rowTop + 14, String(row.transactions), 7.5, totalRow);
    page.text(columns[3] + 6, rowTop + 14, row.amount, 7.5, totalRow);
  });
  return headerTop + 22 + rows.length * 22;
}

const DETAIL_COLUMNS = [
  { start: 36, width: 52, header: "Date" },
  { start: 88, width: 166, header: "Description" },
  { start: 254, width: 64, header: "Reference" },
  { start: 318, width: 38, header: "Type" },
  { start: 356, width: 74, header: "Amount (IDR)" },
  { start: 430, width: 112, header: "Member" },
  { start: 542, width: 102, header: "Final Event" },
  { start: 644, width: 94, header: "Program" },
  { start: 738, width: 68, header: "Status" }
] as const;

const AMOUNT_COLUMN_INDEX = 4;

function transactionHeader(page: PdfPage, top: number) {
  sectionTitle(page, top, "Transaction Detail");
  const headerTop = top + 18;
  page.rect(MARGIN, headerTop, PAGE_WIDTH - MARGIN * 2, 22, 0.96);
  DETAIL_COLUMNS.forEach((column, index) => {
    const x = index === AMOUNT_COLUMN_INDEX
      ? column.start + column.width - 4 - estimateWidth(column.header, 6.5)
      : column.start + 4;
    page.text(x, headerTop + 14, column.header, 6.5, true);
  });
  return headerTop + 22;
}

function memberDetailLines(row: PdfReportTransaction) {
  const columnWidth = DETAIL_COLUMNS[5].width - 8;
  // Conservative Helvetica advances in ems, with extra room for wide glyphs.
  const width = (text: string) => Array.from(text).reduce((sum, char) =>
    sum + (/[MWmw@%]/.test(char) ? 1.02 : /[Ilijtf .,:;'-]/.test(char) ? 0.4 : 0.76), 0) * 6.5;
  return [row.member, row.memberCode].filter((value): value is string => Boolean(value)).flatMap(value => {
    const lines: string[] = [];
    let remaining = ascii(value);
    while (width(remaining) > columnWidth) {
      let fit = 1;
      while (fit < remaining.length && width(remaining.slice(0, fit + 1)) <= columnWidth) fit++;
      const space = remaining.lastIndexOf(" ", fit);
      const end = space > 0 ? space : fit;
      lines.push(remaining.slice(0, end));
      remaining = remaining.slice(end).trimStart();
    }
    if (remaining) lines.push(remaining);
    return lines;
  });
}

function detailLines(value: string, width: number) {
  const clean = ascii(value);
  const maxChars = Math.max(8, Math.floor(width / (6.5 * 0.52)));
  if (clean.length <= maxChars) return [clean];
  const firstBreak = clean.lastIndexOf(" ", maxChars);
  const split = firstBreak > maxChars / 2 ? firstBreak : maxChars;
  return [clean.slice(0, split), truncate(clean.slice(split).trim(), width, 6.5)];
}

function drawTransactionRow(page: PdfPage, row: PdfReportTransaction, top: number, memberLines: string[], height: number) {
  const values = [row.date, row.description, row.referenceNo, row.type, row.amount, row.member, row.finalEvent, row.campaign, row.status];
  DETAIL_COLUMNS.forEach((column, index) => {
    if (index === 5) {
      memberLines.forEach((line, lineIndex) => page.text(column.start + 4, top + 14 + lineIndex * 8, line, 6.5));
      return;
    }
    if (index === 1 || index === 6) {
      detailLines(values[index], column.width - 8).forEach((line, lineIndex) =>
        page.text(column.start + 4, top + 14 + lineIndex * 8, line, 6.5));
      return;
    }
    const maxWidth = column.width - 8;
    const value = truncate(values[index], maxWidth, 6.5);
    const x = index === AMOUNT_COLUMN_INDEX
      ? column.start + column.width - 4 - estimateWidth(value, 6.5)
      : column.start + 4;
    page.text(x, top + 14, value, 6.5);
  });
  page.line(MARGIN, top + height, PAGE_WIDTH - MARGIN, top + height, 0.2);
}

export function buildTransactionInquiryPdf(input: TransactionInquiryPdfInput) {
  const document = new PdfDocument();
  const first = document.addPage();
  drawReportHeader(first, input);
  let top = 169;

  if (input.includeFinancialSummary) {
    drawFinancialSummary(first, input, top);
    top += 112;
  }

  if (input.includeClassificationSummary) {
    const firstCapacity = Math.max(0, Math.floor((540 - (top + 40)) / 22));
    const firstRows = input.classifications.slice(0, firstCapacity);
    drawClassification(first, firstRows, top);
    let offset = firstRows.length;
    while (offset < input.classifications.length) {
      const page = document.addPage();
      const chunk = input.classifications.slice(offset, offset + 18);
      drawClassification(page, chunk, 44, offset === 0 ? "Income Classification Summary" : "Income Classification Summary - Continued");
      offset += chunk.length;
    }
  }

  if (input.includeTransactionDetail && input.transactions.length > 0) {
    let page = document.addPage();
    let rowTop = transactionHeader(page, 42);
    for (const row of input.transactions) {
      const memberLines = memberDetailLines(row);
      const height = 22 + Math.max(0, memberLines.length - 1,
        detailLines(row.description, DETAIL_COLUMNS[1].width - 8).length - 1,
        detailLines(row.finalEvent, DETAIL_COLUMNS[6].width - 8).length - 1) * 8;
      if (rowTop + height + 2 > 548) {
        page = document.addPage();
        rowTop = transactionHeader(page, 42);
      }
      drawTransactionRow(page, row, rowTop, memberLines, height);
      rowTop += height;
    }
  }

  document.pages.forEach((page, index) => footer(page, index + 1, document.pages.length));
  return document.build();
}
