import { createHash } from "node:crypto";
export function signedAmountCents(value) {
    const raw = typeof value === "string" ? value : value.toString();
    const negative = raw.startsWith("-");
    const normalized = negative ? raw.slice(1) : raw;
    const [whole = "0", fraction = ""] = normalized.split(".");
    const cents = BigInt(whole || "0") * 100n + BigInt((fraction + "00").slice(0, 2));
    return negative ? -cents : cents;
}
/** Conservative normalization: case, Unicode width and whitespace only. */
function normalize(value) {
    return value?.normalize("NFKC").replace(/\s+/g, " ").trim().toUpperCase() || null;
}
function rowSignature(row) {
    return JSON.stringify([row.rowNo, row.transactionDate?.toISOString().slice(0, 10) ?? null,
        normalize(row.transactionType), normalize(row.referenceNo), normalize(row.senderName), normalize(row.description),
        signedAmountCents(row.originalAmount).toString(), row.branchCode ?? null, balanceKey(row)]);
}
export function statementsHaveIdenticalContent(incoming, stored) {
    return incoming.length === stored.length && incoming.every((row, index) => rowSignature(row) === rowSignature(stored[index]));
}
function balanceKey(row) {
    return row.runningBalance == null ? null : signedAmountCents(row.runningBalance).toString();
}
function amountDateKey(row) {
    return JSON.stringify([row.transactionDate?.toISOString().slice(0, 10) ?? null, signedAmountCents(row.originalAmount).toString()]);
}
/**
 * Strong identity. A BCA reference is not assumed to be unique: sender and
 * description remain part of the identity, so two legitimate transfers with the
 * same reference/date/amount/type do not become EXACT duplicates.
 */
function strongIdentity(row) {
    const amount = signedAmountCents(row.originalAmount);
    const direction = amount < 0n ? "DB" : "CR";
    return [
        row.transactionDate?.toISOString().slice(0, 10) ?? null,
        direction,
        amount.toString(),
        normalize(row.transactionType),
        normalize(row.referenceNo),
        normalize(row.senderName),
        normalize(row.description)
    ];
}
/**
 * Candidate identity for POSSIBLE review. Equal references (or, without a
 * reference, equal senders) plus the same date/direction/amount/type mean the
 * rows deserve review. Different references remain distinct transactions.
 */
function possibleIdentity(row) {
    const amount = signedAmountCents(row.originalAmount);
    const direction = amount < 0n ? "DB" : "CR";
    const reference = normalize(row.referenceNo);
    const sender = normalize(row.senderName);
    return JSON.stringify([
        row.transactionDate?.toISOString().slice(0, 10) ?? null,
        direction,
        amount.toString(),
        normalize(row.transactionType),
        reference ? "REF" : "TEXT",
        reference ?? sender
    ]);
}
export function canonicalDuplicateSignature(row) {
    const balance = balanceKey(row);
    const identity = balance === null ? strongIdentity(row)
        : ["BCA_CSV", amountDateKey(row), row.branchCode ?? null, balance, normalize(row.description)];
    return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}
export function canonicalDatabaseFingerprint(bankAccountId, row) {
    return createHash("sha256").update(`${bankAccountId}:${canonicalDuplicateSignature(row)}`).digest("hex");
}
/**
 * Multiset matching. Existing rows are consumed one occurrence at a time, so a
 * re-upload of a file containing N identical rows does not keep importing the
 * same evidence again. An extra occurrence beyond the stored cardinality is
 * imported and flagged POSSIBLE instead of being silently skipped.
 */
export function matchDuplicateTransactions(incoming, existing) {
    const exactQueues = new Map();
    const legacyPossible = new Map();
    const legacyByAmount = new Map();
    const csvByAmount = new Map();
    const csvByBalance = new Map();
    const remember = (map, key, match) => {
        if (!map.has(key))
            map.set(key, match);
    };
    const addPossible = (match) => {
        const amountKey = amountDateKey(match.row);
        const balance = balanceKey(match.row);
        if (balance === null) {
            remember(legacyPossible, possibleIdentity(match.row), match);
            remember(legacyByAmount, amountKey, match);
        }
        else {
            remember(csvByAmount, amountKey, match);
            remember(csvByBalance, `${amountKey}:${balance}`, match);
        }
    };
    for (const row of existing) {
        const signature = canonicalDuplicateSignature(row);
        const queue = exactQueues.get(signature) ?? { rows: [], consumed: 0 };
        queue.rows.push(row);
        exactQueues.set(signature, queue);
        addPossible({ kind: "EXISTING", row });
    }
    const exactDuplicates = [];
    const possibleDuplicates = [];
    const newRows = [];
    for (const row of incoming) {
        const signature = canonicalDuplicateSignature(row);
        const queue = exactQueues.get(signature);
        const exact = queue?.rows[queue.consumed];
        if (exact) {
            queue.consumed++;
            exactDuplicates.push({ incoming: row, matched: { kind: "EXISTING", row: exact } });
            continue;
        }
        const amountKey = amountDateKey(row);
        const balance = balanceKey(row);
        // Keep the old XLSX rules. Without a CSV balance on both sides, a same-day
        // signed amount is enough for review even when the two formats split the memo differently.
        const possibleMatch = balance === null
            ? legacyPossible.get(possibleIdentity(row)) ?? csvByAmount.get(amountKey)
            : csvByBalance.get(`${amountKey}:${balance}`) ?? legacyByAmount.get(amountKey);
        if (possibleMatch)
            possibleDuplicates.push({ incoming: row, matched: possibleMatch });
        newRows.push(row);
        addPossible({ kind: "INCOMING", row });
    }
    return { exactDuplicates, possibleDuplicates, newRows };
}
