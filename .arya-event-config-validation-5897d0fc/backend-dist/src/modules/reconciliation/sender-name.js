/** Sender identity is not the same as a linked master Member. */
export function effectiveSenderName(row) {
    return validDonationSenderName(row.operatorSenderName) ? row.operatorSenderName.trim() : row.senderName;
}
export function validDonationSenderName(value) {
    const name = value?.replace(/\s+/g, " ").trim();
    if (!name)
        return false;
    return !/^(?:QRIS|UNKNOWN|UNIDENTIFIED|ANONYMOUS|ANONIM|N\/?A|NONE|TIDAK DIKETAHUI)(?:\s+.*)?$/i.test(name);
}
