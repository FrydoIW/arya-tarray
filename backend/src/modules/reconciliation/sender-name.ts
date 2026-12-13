/** Sender identity is not the same as a linked master Member. */
export function effectiveSenderName(row: { senderName: string | null; operatorSenderName?: string | null }) {
  return validDonationSenderName(row.operatorSenderName) ? row.operatorSenderName!.trim() : row.senderName;
}

export function validDonationSenderName(value: string | null | undefined) {
  const name = value?.replace(/\s+/g, " ").trim();
  if (!name) return false;
  return !/^(?:QRIS|UNKNOWN|UNIDENTIFIED|ANONYMOUS|ANONIM|N\/?A|NONE|TIDAK DIKETAHUI)(?:\s+.*)?$/i.test(name);
}
