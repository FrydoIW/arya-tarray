import { CsvError, parse } from "csv-parse/sync";
import { directionFromStoredTransactionType } from "../reconciliation-classification.js";
import { parseFullDate, validDate } from "./statement-upload.parser.js";
const SIGNATURE = "Informasi Rekening - Mutasi Rekening";
const COLUMNS = ["Tanggal Transaksi", "Keterangan", "Cabang", "Jumlah", "Saldo"];
const METADATA = ["No. rekening", "Nama", "Periode", "Kode Mata Uang"];
const FOOTER = ["Saldo Awal", "Mutasi Debet", "Mutasi Kredit", "Saldo Akhir"];
const TYPES = /^(TRSF E-BANKING (?:CR|DB)|BI-FAST (?:CR|DB)|SWITCHING (?:CR|DB)|KR OTOMATIS|SETORAN TUNAI|TARIKAN TUNAI|BYR VIA E-BANKING|BA JASA E-BANKING|BIAYA ADM|CR KOREKSI BUNGA|PAJAK BUNGA|BUNGA)(?=\s|$)/i;
function invalid(row, reason) {
    throw new Error(`CSV row ${row}: ${reason}`);
}
function decodeCsv(buffer) {
    const encoding = buffer[0] === 0xff && buffer[1] === 0xfe ? "utf-16le"
        : buffer[0] === 0xfe && buffer[1] === 0xff ? "utf-16be" : "utf-8";
    try {
        return new TextDecoder(encoding, { fatal: true }).decode(buffer);
    }
    catch {
        return invalid(1, "Unsupported text encoding. Use UTF-8 or UTF-16 with a BOM.");
    }
}
function readRows(buffer) {
    const source = decodeCsv(buffer);
    if (source.includes("\0"))
        invalid(1, "Invalid CSV text.");
    let rowNo = 1;
    try {
        // `raw: true` wraps each record; the library's sync overload omits that wrapper.
        const records = parse(source, {
            bom: true,
            raw: true,
            trim: true,
            relax_column_count: true,
            max_record_size: 128 * 1024
        });
        return records.map(({ record, raw }) => {
            const row = { rowNo, fields: record };
            rowNo += (raw.match(/\r\n|\r|\n/g) ?? []).length;
            return row;
        }).filter(({ fields }) => fields.some(field => field.trim()));
    }
    catch (error) {
        if (error instanceof CsvError)
            invalid(typeof error.lines === "number" ? error.lines : 1, "Malformed CSV record or quoting.");
        throw error;
    }
}
function parseMoney(value, rowNo, label) {
    const match = /^(-?)((?:\d{1,3}(?:,\d{3})+|\d+))\.(\d{2})$/.exec(value.trim());
    if (!match)
        invalid(rowNo, `Invalid ${label}. Expected an amount with two decimal places.`);
    const digits = match[2].replace(/,/g, "").replace(/^0+(?=\d)/, "");
    if (digits.length > 18)
        invalid(rowNo, `${label} exceeds the supported database precision.`);
    const cents = BigInt(digits) * 100n + BigInt(match[3]);
    return match[1] ? -cents : cents;
}
function transactionDate(value, from, to, rowNo) {
    const match = /^(\d{2})\/(\d{2})$/.exec(value);
    if (!match)
        invalid(rowNo, "Invalid transaction date. Expected DD/MM.");
    const dates = [];
    for (let year = from.getUTCFullYear(); year <= to.getUTCFullYear(); year++) {
        const candidate = validDate(year, Number(match[2]), Number(match[1]));
        if (candidate && candidate >= from && candidate <= to)
            dates.push(candidate);
        if (dates.length > 1)
            invalid(rowNo, "Transaction year is ambiguous in the statement period.");
    }
    if (dates.length !== 1)
        invalid(rowNo, "Invalid transaction date or date outside the statement period.");
    return dates[0];
}
function parseTransaction(fields, rowNo, from, to) {
    if (fields.length < COLUMNS.length || fields.slice(COLUMNS.length).some(field => field.trim())) {
        invalid(rowNo, "Expected date, description, branch, amount and balance.");
    }
    const [date, description, branch, amount, balance] = fields;
    const directionMatch = /^(.*?)\s+(CR|DB)$/i.exec(amount.trim());
    if (!directionMatch)
        invalid(rowNo, "Invalid amount or missing CR/DB direction.");
    const direction = directionMatch[2].toUpperCase() === "CR" ? "CR" : "DB";
    const absoluteCents = parseMoney(directionMatch[1], rowNo, "transaction amount");
    if (absoluteCents <= 0n)
        invalid(rowNo, "Transaction amount must be positive before applying CR/DB.");
    const branchCode = branch.trim();
    if (!/^\d{4}$/.test(branchCode))
        invalid(rowNo, "Invalid BCA branch code. Expected four digits.");
    const text = description.replace(/\s+/g, " ").trim();
    if (!text)
        invalid(rowNo, "Transaction description is required.");
    if (Buffer.byteLength(description) > 65_535)
        invalid(rowNo, "Transaction description exceeds the storage limit.");
    const transactionType = TYPES.exec(text)?.[1].toUpperCase() ?? `BCA ${direction}`;
    const expectedDirection = directionFromStoredTransactionType(transactionType);
    if (expectedDirection && expectedDirection !== direction)
        invalid(rowNo, "CR/DB direction disagrees with the transaction type.");
    // BI-FAST has an explicit sender slot. The FTSCY memo has no reliable separator
    // between remarks and the sender, so keep that name unresolved.
    const senderName = /^BI-FAST CR TRANSFER DR \d{3} (\p{L}[\p{L} .'-]{0,254})$/u.exec(text)?.[1] ?? null;
    const referenceNo = /^TRSF E-BANKING (?:CR|DB) (\d{4}\/FTSCY\/[A-Z0-9]+)(?=\s|$)/i.exec(text)?.[1] ?? null;
    return { sourceSheetName: "CSV", sourceRowNo: rowNo, transactionDate: transactionDate(date.trim(), from, to, rowNo),
        transactionType, direction, referenceNo, senderName, description, branchCode,
        amountCents: direction === "CR" ? absoluteCents : -absoluteCents,
        runningBalanceCents: parseMoney(balance, rowNo, "running balance") };
}
export function parseBcaStatementCsv(buffer) {
    const rows = readRows(buffer);
    const signature = rows[0];
    if (!signature || signature.fields[0].trim() !== SIGNATURE || signature.fields.slice(1).some(value => value.trim())) {
        invalid(signature?.rowNo ?? 1, `Expected BCA content signature "${SIGNATURE}".`);
    }
    const metadata = new Map();
    let cursor = 1;
    for (; cursor < rows.length; cursor++) {
        const { fields, rowNo } = rows[cursor];
        if (COLUMNS.every((column, index) => fields[index]?.trim() === column) && fields.slice(COLUMNS.length).every(value => !value.trim()))
            break;
        const match = /^([^:]+):\s*(.+)$/.exec(fields[0].trim());
        const label = match?.[1].trim();
        if (!label || !METADATA.includes(label) || metadata.has(label) || fields.slice(1).some(value => value.trim())) {
            invalid(rowNo, "Unexpected or duplicate BCA metadata. Expected the standard transaction header after metadata.");
        }
        metadata.set(label, { value: match[2].trim(), rowNo });
    }
    const header = rows[cursor];
    if (!header)
        invalid(rows.at(-1)?.rowNo ?? 1, "Missing BCA transaction header.");
    for (const label of METADATA)
        if (!metadata.get(label)?.value)
            invalid(header.rowNo, `Missing ${label} metadata.`);
    const account = metadata.get(METADATA[0]);
    if (!/^\d{10}$/.test(account.value))
        invalid(account.rowNo, "Invalid BCA account number.");
    const period = metadata.get(METADATA[2]);
    const periodParts = /^(\d{2}\/\d{2}\/\d{4})\s*-\s*(\d{2}\/\d{2}\/\d{4})$/.exec(period.value);
    const from = parseFullDate(periodParts?.[1] ?? null);
    const to = parseFullDate(periodParts?.[2] ?? null);
    if (!from || !to || from > to)
        invalid(period.rowNo, "Invalid statement period.");
    const currency = metadata.get(METADATA[3]);
    if (!/^(Rp|IDR)$/i.test(currency.value))
        invalid(currency.rowNo, "Unsupported BCA statement currency. Expected Rp or IDR.");
    const footerIndex = rows.findIndex(({ fields }, i) => i > cursor && /^Saldo Awal\s*:/.test(fields[0].trim()));
    if (footerIndex < 0)
        invalid(rows.at(-1).rowNo, "Missing opening balance footer.");
    const transactions = rows.slice(cursor + 1, footerIndex).map(({ fields, rowNo }) => parseTransaction(fields, rowNo, from, to));
    const footer = FOOTER.map((label, index) => {
        const row = rows[footerIndex + index];
        if (!row)
            invalid(rows.at(-1).rowNo, `Missing ${label} footer.`);
        const match = /^([^:]+):\s*(.+)$/.exec(row.fields[0].trim());
        const hasCount = index === 1 || index === 2;
        if (match?.[1].trim() !== label || row.fields.slice(hasCount ? 2 : 1).some(value => value.trim())) {
            invalid(row.rowNo, `Invalid ${label} footer.`);
        }
        const countText = row.fields[1]?.trim() ?? "";
        if (hasCount && !/^\d+$/.test(countText))
            invalid(row.rowNo, `Missing or invalid ${label} transaction count.`);
        return { rowNo: row.rowNo, cents: parseMoney(match[2], row.rowNo, label), count: hasCount ? BigInt(countText) : null };
    });
    const extra = rows[footerIndex + FOOTER.length];
    if (extra)
        invalid(extra.rowNo, "Unexpected content after the closing balance.");
    const [opening, debit, credit, closing] = footer;
    let running = opening.cents;
    let creditTotal = 0n, debitTotal = 0n, creditCount = 0n, debitCount = 0n;
    for (const transaction of transactions) {
        running += transaction.amountCents;
        if (running !== transaction.runningBalanceCents)
            invalid(transaction.sourceRowNo, "Running balance does not match the previous balance plus this transaction. Check the opening balance and missing or changed rows.");
        if (transaction.direction === "CR") {
            creditTotal += transaction.amountCents;
            creditCount++;
        }
        else {
            debitTotal -= transaction.amountCents;
            debitCount++;
        }
    }
    if (debitTotal !== debit.cents || debitCount !== debit.count)
        invalid(debit.rowNo, "Debit total or count does not match the transactions.");
    if (creditTotal !== credit.cents || creditCount !== credit.count)
        invalid(credit.rowNo, "Credit total or count does not match the transactions.");
    if (running !== closing.cents)
        invalid(closing.rowNo, "Closing balance does not match opening balance plus credits minus debits.");
    return { accountNo: account.value, accountName: metadata.get(METADATA[1]).value, periodFrom: from, periodTo: to,
        validSheets: ["CSV"], transactions, csvEvidence: { currencyCode: "IDR", accountRow: account.rowNo, currencyRow: currency.rowNo,
            openingBalanceCents: opening.cents, closingBalanceCents: closing.cents } };
}
