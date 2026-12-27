import JSZip from "jszip";
import { SaxesParser } from "saxes";
import { fromBufferPromise } from "yauzl";

const MAX_ROWS = 25_000;
const MAX_COLUMNS = 256;
const EXCEL_COLUMNS = 16_384;
const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 24 * 1024 * 1024;
const WORKSHEET = /^xl\/worksheets\/sheet\d+\.xml$/;
const EXCELJS_WORKSHEET = /xl\/worksheets\/sheet\d+\.xml/;
const SPREADSHEETML_NAMESPACE = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

export class WorkbookLimitError extends Error {
  constructor() { super("XLSX exceeds the allowed size or worksheet complexity."); }
}

function cellPosition(address: string | undefined) {
  const match = address && /^([A-Z]{1,3})([1-9]\d{0,5})$/.exec(address);
  if (!match) throw new WorkbookLimitError();
  const [, letters, digits] = match;
  let column = 0;
  for (const letter of letters) column = column * 26 + letter.charCodeAt(0) - 64;
  const row = Number(digits);
  if (row > MAX_ROWS || column > MAX_COLUMNS) throw new WorkbookLimitError();
  return { row, column };
}

type WorkbookCounts = { cells: number; merges: number; mergedCells: number; columnRanges: number; formattedColumns: number };

function checkSheet(xml: string, counts: WorkbookCounts) {
  const parser = new SaxesParser();
  parser.on("doctype", () => { throw new Error("Workbook XML cannot include a document type."); });
  parser.on("error", (error) => { throw error; });
  let rows = 0;
  let lastFormattedColumn = 0;
  parser.on("opentag", ({ name, attributes }) => {
    const tag = name.split(":").at(-1);
    if (tag === "row" && (++rows > MAX_ROWS || (attributes.r && !isValidIndex(attributes.r, MAX_ROWS)))) {
      throw new WorkbookLimitError();
    }
    if (tag === "col") {
      const { min, max } = attributes;
      if (!isValidIndex(min, EXCEL_COLUMNS) || !isValidIndex(max, EXCEL_COLUMNS) || Number(min) > Number(max) || ++counts.columnRanges > 4096) {
        throw new WorkbookLimitError();
      }
      lastFormattedColumn = Math.max(lastFormattedColumn, Number(max));
    }
    if (tag === "c") {
      if (++counts.cells > 250_000) throw new WorkbookLimitError();
      cellPosition(attributes.r);
    }
    if (tag === "mergeCell") {
      const parts = attributes.ref?.split(":") ?? [];
      if (parts.length !== 2 || ++counts.merges > 1024) throw new WorkbookLimitError();
      const [start, end] = parts.map(cellPosition);
      counts.mergedCells += (Math.abs(end.row - start.row) + 1) * (Math.abs(end.column - start.column) + 1);
      if (counts.mergedCells > 25_000) throw new WorkbookLimitError();
    }
  });
  parser.write(xml).close();
  // ExcelJS materializes the columns up to the last formatting range, even when the cells are empty.
  counts.formattedColumns += lastFormattedColumn;
  if (counts.formattedColumns > 4 * EXCEL_COLUMNS) throw new WorkbookLimitError();
}

function isValidIndex(value: string | undefined, max: number) {
  return value !== undefined && /^[1-9]\d*$/.test(value) && Number(value) <= max;
}

export async function prepareUploadedWorkbook(buffer: Buffer, normalizeBcaNamespace = false) {
  const input = await fromBufferPromise(buffer, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true });
  const sanitized = new JSZip();
  const names = new Set<string>();
  const counts: WorkbookCounts = { cells: 0, merges: 0, mergedCells: 0, columnRanges: 0, formattedColumns: 0 };
  let total = 0;
  let sheets = 0;
  try {
    if (input.entryCount > 256) throw new WorkbookLimitError();
    for await (const entry of input.eachEntry()) {
      const name = entry.fileName;
      const worksheet = WORKSHEET.test(name);
      if (!worksheet && EXCELJS_WORKSHEET.test(name)) throw new Error("Workbook contains an invalid worksheet path.");
      if (names.has(name)) throw new Error("Workbook contains duplicate entries.");
      names.add(name);
      if (name.endsWith("/")) continue;
      if (entry.uncompressedSize > MAX_ENTRY_BYTES || total + entry.uncompressedSize > MAX_ARCHIVE_BYTES) {
        throw new WorkbookLimitError();
      }

      const chunks: Buffer[] = [];
      const stream = await input.openReadStreamPromise(entry);
      for await (const chunk of stream) {
        total += chunk.length;
        if (total > MAX_ARCHIVE_BYTES) throw new WorkbookLimitError();
        chunks.push(chunk);
      }

      const bytes = Buffer.concat(chunks);
      if (worksheet && ++sheets > 16) throw new WorkbookLimitError();
      if (worksheet || (normalizeBcaNamespace && name.startsWith("xl/") && name.endsWith(".xml"))) {
        let xml = bytes.toString("utf8");
        if (worksheet) checkSheet(xml, counts);
        if (normalizeBcaNamespace && xml.includes(`xmlns:x="${SPREADSHEETML_NAMESPACE}"`)) {
          xml = xml.replace(`xmlns:x="${SPREADSHEETML_NAMESPACE}"`, `xmlns="${SPREADSHEETML_NAMESPACE}"`)
            .replace(/(<\/?)(x:)/g, "$1");
        }
        sanitized.file(name, xml, { createFolders: false });
      } else {
        sanitized.file(name, bytes, { createFolders: false });
      }
    }
  } finally {
    input.close();
  }
  return sanitized.generateAsync({ type: "arraybuffer" });
}
