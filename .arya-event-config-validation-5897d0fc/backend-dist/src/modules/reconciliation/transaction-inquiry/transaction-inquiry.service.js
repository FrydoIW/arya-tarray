import { effectiveSenderName } from "../sender-name.js";
import { currentBusinessDayValue, currentBusinessMonthValue, formatBusinessDateTime } from "../../../lib/business-time.js";
import { HttpError } from "../../../lib/http.js";
import { centsToDecimal } from "../../../lib/money.js";
import { formatPeriodLabel, resolvePeriod } from "../../../lib/period.js";
import { loadEventCodeLabels, loadReportGeneratedBy, loadTransactionInquiryEventOption, loadTransactionInquiryCampaignOption, loadTransactionInquiryChildOption, loadCampaignLabels, loadChildLabels, loadTransactionInquiryMemberOption, loadTransactionInquiryMemberOptions, loadTransactionInquiryDetailRecord, loadTimeBasedCarryAfterPayment, loadTransactionInquiryReportRecords, loadTransactionInquiryWorkspaceRecords } from "./transaction-inquiry.repository.js";
import { buildTransactionInquiryPdf } from "./transaction-inquiry.pdf.js";
import { resolveCanonicalTransactionMember } from "./transaction-inquiry-member.domain.js";
import { resolveTimeBasedUnits } from "../time-based-classification.js";
const REPORT_LIMIT = 20000;
function filterFromQuery(input) {
    const periodMode = input.periodMode ?? "MONTH";
    const month = input.month ?? currentBusinessMonthValue();
    const date = input.date ?? (periodMode === "MONTH" ? `${month}-01` : currentBusinessDayValue());
    const period = resolvePeriod(periodMode, month, date);
    return {
        periodMode,
        month: period.month,
        date: period.date,
        periodStart: period.start,
        periodEnd: period.end,
        search: input.search ?? "",
        status: input.status ?? "ALL",
        bankAccountId: input.bankAccountId,
        finalEventId: input.finalEventId,
        eventCodeChildId: input.eventCodeChildId,
        eventCampaignId: input.eventCampaignId,
        memberId: input.memberId,
        memberLinkStatus: input.memberLinkStatus ?? "ALL"
    };
}
function decimalToString(value) {
    return value?.toString() ?? "0.00";
}
function decimalToCents(value) {
    const raw = typeof value === "string" ? value : value?.toString() ?? "0";
    const negative = raw.startsWith("-");
    const normalized = negative ? raw.slice(1) : raw;
    const [whole = "0", fraction = ""] = normalized.split(".");
    const cents = BigInt(whole || "0") * 100n + BigInt((fraction + "00").slice(0, 2));
    return negative ? -cents : cents;
}
function absDecimal(value) {
    const cents = decimalToCents(value);
    return centsToDecimal(cents < 0n ? -cents : cents);
}
function statusLabel(value) {
    if (value === "RAW")
        return "Draft";
    if (value === "CHECK")
        return "Pending Approval";
    if (value === "FINALIZED")
        return "Complete";
    return value;
}
function monthLabel(value) {
    const [year, month] = value.split("-").map(Number);
    return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)));
}
function formatDate(value) {
    if (!value)
        return "-";
    return new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(value);
}
function formatDateTime(value) {
    return formatBusinessDateTime(value, "en-GB");
}
export function formatReportMoney(value, currencyCode) {
    const cents = decimalToCents(value);
    const negative = cents < 0n;
    const absolute = negative ? -cents : cents;
    const whole = (absolute / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    const fraction = (absolute % 100n).toString().padStart(2, "0");
    return `${negative ? "-" : ""}${currencyCode === "IDR" ? "Rp" : currencyCode + " "}${whole},${fraction}`;
}
export const formatIdr = (value) => formatReportMoney(value, "IDR");
function mapTransaction(item) {
    const member = resolveCanonicalTransactionMember(item.memberIdentity);
    return {
        id: item.id,
        statementId: item.statementUpload.id,
        transactionDate: item.transactionDate,
        transactionType: item.transactionType,
        referenceNo: item.referenceNo,
        senderName: effectiveSenderName(item),
        originalSenderName: item.senderName,
        description: item.description,
        originalAmount: decimalToString(item.originalAmount),
        suffixCode: item.suffixCode,
        baseAmount: item.baseAmount ? decimalToString(item.baseAmount) : null,
        status: item.status,
        displayStatus: statusLabel(item.status),
        remark: item.remark,
        sourceType: item.sourceType,
        correctionReason: item.correctionReason,
        manualAddedAt: item.manualAddedAt,
        suggestedEvent: item.suggestedEventCode,
        finalEvent: item.eventCode,
        eventCodeChild: item.eventCodeChild
            ? {
                id: item.eventCodeChild.id,
                childCode: item.eventCodeChild.childCode,
                childName: item.eventCodeChild.childName,
                activeFlag: item.eventCodeChild.activeFlag
            }
            : null,
        eventCampaign: item.eventCampaign,
        itemSale: item.itemSalePurchase ? {
            purchaseId: item.itemSalePurchase.id,
            quantity: item.itemSalePurchase.quantity,
            unitPrice: decimalToString(item.itemSalePurchase.unitPriceSnapshot),
            totalAmount: decimalToString(item.itemSalePurchase.totalAmount),
            paymentAmount: item.itemSalePurchase.paymentAmountSnapshot ? decimalToString(item.itemSalePurchase.paymentAmountSnapshot) : null,
            status: item.itemSalePurchase.status,
            resolutionReason: item.itemSalePurchase.resolutionReason,
            confirmedAt: item.itemSalePurchase.confirmedAt,
            reversedAt: item.itemSalePurchase.reversedAt
        } : null,
        memberIdentity: item.memberIdentity ? {
            id: item.memberIdentity.id,
            accountName: item.memberIdentity.accountName,
            verificationStatus: item.memberIdentity.verificationStatus
        } : null,
        member: member ? {
            memberId: member.id,
            memberCode: member.memberCode,
            memberName: member.memberName,
            memberInitialName: member.initialName,
            activeFlag: member.activeFlag
        } : null,
        bankAccount: item.statementUpload.bankAccount
    };
}
export async function getTransactionInquiryWorkspace(input) {
    const filter = filterFromQuery(input);
    const records = await loadTransactionInquiryWorkspaceRecords({ filter, page: input.page, pageSize: input.pageSize });
    return {
        filters: {
            periodMode: filter.periodMode,
            month: filter.month,
            date: filter.date,
            search: filter.search,
            status: filter.status,
            bankAccountId: filter.bankAccountId ?? null,
            finalEventId: filter.finalEventId ?? null,
            eventCodeChildId: filter.eventCodeChildId ?? null,
            eventCampaignId: filter.eventCampaignId ?? null,
            memberId: filter.memberId ?? null,
            memberLinkStatus: filter.memberLinkStatus
        },
        summary: {
            totalTransactions: records.total,
            totalCredit: records.currencyTotals.length > 1 ? null : decimalToString(records.totalCredit),
            currencyTotals: records.currencyTotals,
            totalDebit: records.currencyTotals.length > 1 ? null : absDecimal(records.totalDebit),
            completeTransactions: records.completeTransactions,
            incomingTransactions: records.incomingTransactions,
            outgoingTransactions: records.outgoingTransactions
        },
        bankAccounts: records.bankAccounts,
        eventOptions: records.eventOptions,
        eventCodeChildOptions: records.eventCodeChildOptions,
        campaignOptions: records.campaignOptions,
        transactions: records.transactions.map(mapTransaction),
        pagination: {
            page: records.page,
            pageSize: input.pageSize,
            total: records.total,
            totalPages: Math.max(1, Math.ceil(records.total / input.pageSize))
        }
    };
}
export async function getTransactionInquiryDetail(transactionId) {
    const transaction = await loadTransactionInquiryDetailRecord(transactionId);
    if (!transaction)
        throw new HttpError(404, "Transaction not found");
    const eventIds = [...new Set(transaction.history.filter((item) => item.fieldName === "event_code_id").flatMap((item) => [item.oldValue, item.newValue]).filter((value) => Boolean(value && /^[0-9a-f-]{36}$/i.test(value))))];
    const eventCodes = await loadEventCodeLabels(eventIds);
    const eventLabels = new Map(eventCodes.map((item) => [item.id, `${item.code} - ${item.eventName}`]));
    const campaignIds = [...new Set(transaction.history.filter((item) => item.fieldName === "event_campaign_id").flatMap((item) => [item.oldValue, item.newValue]).filter((value) => Boolean(value)))];
    const campaignLabels = new Map((await loadCampaignLabels(campaignIds)).map((item) => [item.id, item.campaignName]));
    const childIds = [...new Set(transaction.history.filter((item) => item.fieldName === "event_code_child_id").flatMap((item) => [item.oldValue, item.newValue]).filter((value) => Boolean(value)))];
    const childLabels = new Map((await loadChildLabels(childIds)).map((item) => [item.id, `${item.childCode} - ${item.childName}`]));
    const member = resolveCanonicalTransactionMember(transaction.memberIdentity);
    let sponsorship = null;
    const relevantPayments = transaction.memberEventBalanceLedger.filter(row => row.subscription.memberId === member?.id
        && row.subscription.eventCodeId === transaction.eventCodeId);
    const originalCents = decimalToCents(transaction.originalAmount);
    const legacyCents = transaction.baseAmount ? decimalToCents(transaction.baseAmount) : null;
    const matchingPayments = (amount) => amount === null ? []
        : relevantPayments.filter(row => decimalToCents(row.amountDelta) === amount);
    const hasRateSnapshot = (row) => Boolean(row.unitAmountSnapshot && row.durationMonthsSnapshot);
    const fullPaymentRows = matchingPayments(originalCents);
    const legacyPaymentRows = legacyCents !== null && legacyCents !== originalCents ? matchingPayments(legacyCents) : [];
    const currentPayment = fullPaymentRows.find(row => row.entryStatus === "ACTIVE")
        ?? legacyPaymentRows.find(row => row.entryStatus === "ACTIVE") ?? null;
    const historicalPayment = fullPaymentRows.find(hasRateSnapshot) ?? legacyPaymentRows.find(hasRateSnapshot) ?? null;
    const selectedPayment = currentPayment ?? historicalPayment;
    const coverage = transaction.memberEventCoverages.find(item => item.subscription.memberId === member?.id
        && (!selectedPayment || item.subscription.id === selectedPayment.subscription.id)) ?? null;
    const carryAfterPayment = currentPayment && transaction.transactionDate
        ? await loadTimeBasedCarryAfterPayment(currentPayment.subscription.id, transaction.transactionDate, transaction.id) : null;
    try {
        const rule = currentPayment?.unitAmountSnapshot && currentPayment.durationMonthsSnapshot ? {
            unitAmount: currentPayment.unitAmountSnapshot.toString(), durationMonths: currentPayment.durationMonthsSnapshot
        } : historicalPayment?.unitAmountSnapshot && historicalPayment.durationMonthsSnapshot ? {
            unitAmount: historicalPayment.unitAmountSnapshot.toString(), durationMonths: historicalPayment.durationMonthsSnapshot
        } : coverage?.unitAmountSnapshot && coverage.durationMonthsSnapshot ? {
            unitAmount: coverage.unitAmountSnapshot.toString(), durationMonths: coverage.durationMonthsSnapshot
        } : null;
        const resolved = rule ?? resolveTimeBasedUnits({ eventCode: transaction.eventCode,
            rule: transaction.eventCode?.timeRule ?? null, transaction, requiresClassification: true });
        if (resolved) {
            const principal = originalCents;
            const unit = decimalToCents(resolved.unitAmount);
            sponsorship = {
                unitAmount: resolved.unitAmount, durationMonths: resolved.durationMonths,
                grantedMonths: coverage?.grantedUnits && coverage.durationMonthsSnapshot
                    ? coverage.grantedUnits * coverage.durationMonthsSnapshot : currentPayment ? 0 : Number(principal / unit) * resolved.durationMonths,
                principalAmount: centsToDecimal(principal), paymentCredited: currentPayment?.amountDelta.toString() ?? null,
                paymentOnlyRemainder: centsToDecimal(principal % unit),
                carryBalanceAfterPayment: carryAfterPayment?.toString() ?? null,
                allocation: currentPayment ? { referenceNo: currentPayment.subscription.referenceNo,
                    displayName: currentPayment.subscription.displayName, coverageFrom: coverage?.coverageFrom ?? null,
                    coverageTo: coverage?.coverageTo ?? null } : null
            };
        }
    }
    catch {
        sponsorship = null;
    }
    return {
        statement: {
            id: transaction.statementUpload.id,
            fileName: transaction.statementUpload.fileName,
            periodFrom: transaction.statementUpload.periodFrom,
            periodTo: transaction.statementUpload.periodTo,
            status: transaction.statementUpload.status,
            displayStatus: statusLabel(transaction.statementUpload.status),
            bankAccount: transaction.statementUpload.bankAccount,
            uploadedBy: transaction.statementUpload.uploadedBy,
            executedBy: transaction.statementUpload.executedBy,
            finalizedBy: transaction.statementUpload.finalizedBy,
            approval: transaction.statementUpload.approval
        },
        transaction: {
            id: transaction.id,
            transactionDate: transaction.transactionDate,
            transactionType: transaction.transactionType,
            referenceNo: transaction.referenceNo,
            senderName: effectiveSenderName(transaction),
            originalSenderName: transaction.senderName,
            description: transaction.description,
            originalAmount: decimalToString(transaction.originalAmount),
            suffixCode: transaction.suffixCode,
            baseAmount: transaction.baseAmount ? decimalToString(transaction.baseAmount) : null,
            status: transaction.status,
            displayStatus: statusLabel(transaction.status),
            remark: transaction.remark,
            sourceType: transaction.sourceType,
            correctionReason: transaction.correctionReason,
            manualAddedAt: transaction.manualAddedAt,
            manualAddedBy: transaction.manualAddedBy,
            reconciliationExcludedAt: transaction.reconciliationExcludedAt,
            reconciliationExcludedBy: transaction.reconciliationExcludedBy,
            reconciliationExclusionReason: transaction.reconciliationExclusionReason,
            suggestedEvent: transaction.suggestedEventCode,
            finalEvent: transaction.eventCode,
            eventCodeChild: transaction.eventCodeChild
                ? {
                    id: transaction.eventCodeChild.id,
                    childCode: transaction.eventCodeChild.childCode,
                    childName: transaction.eventCodeChild.childName,
                    activeFlag: transaction.eventCodeChild.activeFlag
                }
                : null,
            eventCampaign: transaction.eventCampaign,
            memberIdentity: transaction.memberIdentity ? {
                id: transaction.memberIdentity.id,
                accountName: transaction.memberIdentity.accountName,
                verificationStatus: transaction.memberIdentity.verificationStatus
            } : null,
            member: member ? {
                memberId: member.id,
                memberCode: member.memberCode,
                memberName: member.memberName,
                memberInitialName: member.initialName,
                activeFlag: member.activeFlag
            } : null,
            sponsorship,
            itemSale: transaction.itemSalePurchase ? {
                purchaseId: transaction.itemSalePurchase.id,
                quantity: transaction.itemSalePurchase.quantity,
                unitPrice: decimalToString(transaction.itemSalePurchase.unitPriceSnapshot),
                totalAmount: decimalToString(transaction.itemSalePurchase.totalAmount),
                paymentAmount: transaction.itemSalePurchase.paymentAmountSnapshot ? decimalToString(transaction.itemSalePurchase.paymentAmountSnapshot) : null,
                walletAppliedAmount: decimalToString(transaction.itemSalePurchase.walletAppliedAmount),
                status: transaction.itemSalePurchase.status,
                resolutionReason: transaction.itemSalePurchase.resolutionReason,
                confirmedAt: transaction.itemSalePurchase.confirmedAt,
                confirmedBy: transaction.itemSalePurchase.confirmedBy,
                reversedAt: transaction.itemSalePurchase.reversedAt,
                reversedBy: transaction.itemSalePurchase.reversedBy,
                movements: transaction.itemSalePurchase.inventoryMovements.map((movement) => ({
                    id: movement.id,
                    movementType: movement.movementType,
                    quantityDelta: movement.quantityDelta,
                    stockBefore: movement.stockBefore,
                    stockAfter: movement.stockAfter,
                    reason: movement.reason,
                    createdAt: movement.createdAt,
                    createdBy: movement.createdBy
                }))
            } : null,
            itemSaleWallet: transaction.itemSaleFund ? {
                id: transaction.itemSaleFund.id,
                status: transaction.itemSaleFund.status,
                ownershipStatus: transaction.itemSaleFund.ownershipStatus,
                originalAmount: decimalToString(transaction.itemSaleFund.originalAmount),
                allocatedSaleAmount: decimalToString(transaction.itemSaleFund.allocatedSaleAmount),
                otherAllocatedAmount: decimalToString(transaction.itemSaleFund.otherAllocatedAmount),
                unallocatedAmount: decimalToString(transaction.itemSaleFund.unallocatedAmount),
                ownerMemberId: transaction.itemSaleFund.ownerMemberId,
                entries: transaction.itemSaleFund.entries.map(entry => ({
                    id: entry.id, entryType: entry.entryType, amountDelta: decimalToString(entry.amountDelta),
                    balanceAfter: decimalToString(entry.balanceAfter), reason: entry.reason, createdAt: entry.createdAt, createdBy: entry.createdBy
                })),
                allocations: transaction.itemSaleFund.allocations.map(allocation => ({
                    id: allocation.id, amount: decimalToString(allocation.amount), status: allocation.status,
                    reason: allocation.reason, createdAt: allocation.createdAt, createdBy: allocation.createdBy,
                    reversedAt: allocation.reversedAt, reversedBy: allocation.reversedBy, reversalReason: allocation.reversalReason,
                    purchase: allocation.purchase ? { ...allocation.purchase, totalAmount: decimalToString(allocation.purchase.totalAmount) } : null
                }))
            } : null
        },
        history: transaction.history.map((item) => ({
            id: item.id,
            fieldName: item.fieldName,
            oldValue: item.oldValue,
            newValue: item.newValue,
            oldValueLabel: item.oldValue ? (item.fieldName === "event_code_id" ? eventLabels.get(item.oldValue) : item.fieldName === "event_code_child_id" ? childLabels.get(item.oldValue) : item.fieldName === "event_campaign_id" ? campaignLabels.get(item.oldValue) : null) ?? item.oldValue : item.oldValue,
            newValueLabel: item.newValue ? (item.fieldName === "event_code_id" ? eventLabels.get(item.newValue) : item.fieldName === "event_code_child_id" ? childLabels.get(item.newValue) : item.fieldName === "event_campaign_id" ? campaignLabels.get(item.newValue) : null) ?? item.newValue : item.newValue,
            remark: item.remark,
            changedAt: item.changedAt,
            changedBy: item.changedBy
        }))
    };
}
export async function generateTransactionInquiryReport(input, userId) {
    const filter = filterFromQuery(input);
    const [records, generatedBy, selectedEvent, selectedChild, selectedCampaign, selectedMember] = await Promise.all([
        loadTransactionInquiryReportRecords({ filter, limit: REPORT_LIMIT }),
        loadReportGeneratedBy(userId),
        filter.finalEventId ? loadTransactionInquiryEventOption(filter.finalEventId) : Promise.resolve(null),
        filter.eventCodeChildId ? loadTransactionInquiryChildOption(filter.eventCodeChildId) : Promise.resolve(null),
        filter.eventCampaignId ? loadTransactionInquiryCampaignOption(filter.eventCampaignId) : Promise.resolve(null),
        filter.memberId ? loadTransactionInquiryMemberOption(filter.memberId) : Promise.resolve(null)
    ]);
    if (!generatedBy)
        throw new HttpError(401, "Current user is no longer available");
    if (records.count > REPORT_LIMIT || records.transactions.length > REPORT_LIMIT) {
        throw new HttpError(400, `Report contains more than ${REPORT_LIMIT.toLocaleString("en-US")} transactions. Narrow the filters and try again.`);
    }
    const currencies = new Set(records.transactions.map(row => row.statementUpload.bankAccount.currencyCode));
    if (currencies.size > 1) {
        throw new HttpError(400, "This transaction report spans multiple currencies. Select one bank account or a single-currency period.");
    }
    const reportCurrency = [...currencies][0] ?? records.bankAccounts[0]?.currencyCode ?? "IDR";
    const reportMoney = (value) => formatReportMoney(value, reportCurrency);
    let totalCredit = 0n;
    let totalDebit = 0n;
    let incomingTransactions = 0;
    let outgoingTransactions = 0;
    let completeTransactions = 0;
    const classifications = new Map();
    for (const transaction of records.transactions) {
        const cents = decimalToCents(transaction.originalAmount);
        if (cents > 0n) {
            totalCredit += cents;
            incomingTransactions += 1;
            const event = transaction.eventCode;
            const key = event?.id ?? "NOT_APPLICABLE";
            const current = classifications.get(key) ?? {
                code: event?.code ?? "N/A",
                eventName: event?.eventName ?? "Non-classification / Unassigned",
                transactions: 0,
                cents: 0n
            };
            current.transactions += 1;
            current.cents += cents;
            classifications.set(key, current);
        }
        else if (cents < 0n) {
            totalDebit += -cents;
            outgoingTransactions += 1;
        }
        if (transaction.status === "FINALIZED")
            completeTransactions += 1;
    }
    const classificationRows = [...classifications.values()]
        .sort((a, b) => (a.cents === b.cents ? a.code.localeCompare(b.code) : a.cents > b.cents ? -1 : 1))
        .map((item) => ({
        code: item.code,
        eventName: item.eventName,
        transactions: item.transactions,
        amount: reportMoney(centsToDecimal(item.cents))
    }));
    classificationRows.push({
        code: "TOTAL",
        eventName: "All incoming classifications",
        transactions: incomingTransactions,
        amount: reportMoney(centsToDecimal(totalCredit))
    });
    const bankLabel = filter.bankAccountId
        ? records.bankAccounts[0]
            ? `${records.bankAccounts[0].bankCode} - ${records.bankAccounts[0].accountNo}`
            : "Selected bank account"
        : "All Bank Accounts";
    const pdf = buildTransactionInquiryPdf({
        periodLabel: formatPeriodLabel({ mode: filter.periodMode, month: filter.month, date: filter.date }),
        bankAccountLabel: bankLabel,
        statusLabel: filter.status === "ALL" ? "All Status" : statusLabel(filter.status),
        finalEventLabel: selectedEvent ? `${selectedEvent.code} - ${selectedEvent.eventName}` : "All Final Events",
        childLabel: selectedChild ? `${selectedChild.childCode} - ${selectedChild.childName}` : (filter.eventCodeChildId ? "Selected Child" : "All Children"),
        campaignLabel: selectedCampaign?.campaignName ?? (filter.eventCampaignId ? "Selected Campaign" : "All Campaigns"),
        memberLabel: selectedMember
            ? `${selectedMember.memberCode} - ${selectedMember.memberName}${selectedMember.activeFlag ? "" : " (Inactive)"}`
            : filter.memberId ? "Selected Member" : "All Members",
        memberLinkStatusLabel: filter.memberLinkStatus === "LINKED" ? "Linked" : filter.memberLinkStatus === "UNLINKED" ? "Unlinked" : "All",
        searchLabel: filter.search || null,
        generatedBy: generatedBy.fullName,
        generatedAt: formatDateTime(new Date()),
        summary: {
            totalTransactions: records.transactions.length,
            totalCredit: reportMoney(centsToDecimal(totalCredit)),
            totalDebit: reportMoney(centsToDecimal(totalDebit)),
            netMovement: reportMoney(centsToDecimal(totalCredit - totalDebit)),
            incomingTransactions,
            outgoingTransactions,
            completeTransactions
        },
        classifications: classificationRows,
        transactions: records.transactions.map((transaction) => {
            const member = resolveCanonicalTransactionMember(transaction.memberIdentity);
            const child = transaction.eventCodeChild
                ? `${transaction.eventCodeChild.childCode} - ${transaction.eventCodeChild.childName}`
                : null;
            return {
                date: formatDate(transaction.transactionDate),
                description: `${transaction.sourceType === "MANUAL" ? "[MANUAL] " : ""}${[transaction.description, effectiveSenderName(transaction)].filter(Boolean).join(" · ") || "-"}${transaction.itemSalePurchase ? ` [ITEM_SALE ${transaction.itemSalePurchase.quantity} x ${reportMoney(transaction.itemSalePurchase.unitPriceSnapshot.toString())}; ${transaction.itemSalePurchase.status}]` : ""}${transaction.remark && decimalToCents(transaction.originalAmount) < 0n ? ` · Expense remark: ${transaction.remark}` : ""}`,
                referenceNo: transaction.referenceNo ?? "-",
                type: decimalToCents(transaction.originalAmount) >= 0n ? "Incoming" : "Outgoing",
                amount: reportMoney(absDecimal(transaction.originalAmount)),
                finalEvent: transaction.eventCode ? `${transaction.eventCode.code} - ${transaction.eventCode.eventName}${child ? ` / ${child}` : ""}` : "N/A",
                campaign: transaction.eventCampaign?.campaignName ?? "—",
                memberCode: member?.memberCode,
                member: member ? `${member.memberName}${member.activeFlag ? "" : " (Inactive)"}` : "Belum Terhubung",
                status: statusLabel(transaction.status)
            };
        }),
        includeFinancialSummary: input.includeFinancialSummary,
        includeClassificationSummary: input.includeClassificationSummary,
        includeTransactionDetail: input.includeTransactionDetail
    });
    return {
        buffer: pdf,
        fileName: `transaction-inquiry-${filter.periodMode === "DAY" ? filter.date : filter.month}.pdf`
    };
}
export async function getTransactionInquiryMemberOptions(input) {
    const members = await loadTransactionInquiryMemberOptions(input.search, input.limit);
    return {
        members: members.map(member => ({
            memberId: member.id,
            memberCode: member.memberCode,
            memberName: member.memberName,
            memberInitialName: member.initialName,
            activeFlag: member.activeFlag
        }))
    };
}
