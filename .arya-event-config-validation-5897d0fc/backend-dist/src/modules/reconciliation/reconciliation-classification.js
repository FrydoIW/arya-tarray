import { decimalStringToCents } from "../../lib/money.js";
export { decimalStringToCents };
const NON_CLASSIFICATION_CREDIT_TYPES = new Set([
    "BUNGA",
    "CR KOREKSI BUNGA"
]);
function normalizeType(value) {
    return (value ?? "").replace(/\s+/g, " ").trim().toUpperCase();
}
export function isEligibleIncomingTransaction(source) {
    if (source.direction !== "CR" || source.amountCents <= 0n)
        return false;
    return !NON_CLASSIFICATION_CREDIT_TYPES.has(normalizeType(source.transactionType));
}
export function directionFromStoredTransactionType(transactionType) {
    const normalized = normalizeType(transactionType);
    if (/\bCR$/.test(normalized) || normalized === "KR OTOMATIS" || normalized === "SETORAN TUNAI" || normalized === "BUNGA" || normalized === "CR KOREKSI BUNGA") {
        return "CR";
    }
    if (/\bDB$/.test(normalized) || normalized === "BIAYA ADM" || normalized === "PAJAK BUNGA" || normalized === "TARIKAN TUNAI" || normalized === "BYR VIA E-BANKING" || normalized === "BA JASA E-BANKING") {
        return "DB";
    }
    return null;
}
export function storedTransactionRequiresClassification(input) {
    const amountCents = decimalStringToCents(input.originalAmount.toString());
    const direction = directionFromStoredTransactionType(input.transactionType)
        ?? (amountCents < 0n ? "DB" : "CR");
    return isEligibleIncomingTransaction({
        direction,
        transactionType: input.transactionType,
        amountCents
    });
}
/** Expense classification is financial attribution only; it never enrolls a member or sells an item. */
export function storedTransactionIsExpense(input) {
    const amountCents = decimalStringToCents(input.originalAmount.toString());
    return amountCents < 0n && directionFromStoredTransactionType(input.transactionType) !== "CR";
}
export function storedTransactionNeedsFinalEvent(input) {
    // Debit can be a valid bank expense without a known Event Code. Keep it
    // visible as unallocated expense until the operator classifies it.
    return storedTransactionRequiresClassification(input);
}
