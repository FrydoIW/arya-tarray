import type { FinancialBaselineRecord } from "@/features/configuration/event-code/components/FinancialBaselineSection";
import { apiFetch, apiFetchBlob } from "@/lib/api";
import type {
  TransactionInquiryDetail,
  TransactionInquiryMemberOptions,
  TransactionInquiryQuery,
  TransactionInquiryWorkspace,
  TransactionReportOptions
} from "../types";

function queryParams(query: Omit<TransactionInquiryQuery, "page" | "pageSize">) {
  const params = new URLSearchParams({ periodMode: query.periodMode });
  if (query.periodMode === "MONTH") params.set("month", query.month);
  else params.set("date", query.date);
  if (query.search.trim()) params.set("search", query.search.trim());
  if (query.status !== "ALL") params.set("status", query.status);
  if (query.bankAccountId !== "ALL") params.set("bankAccountId", query.bankAccountId);
  if (query.finalEventId !== "ALL") params.set("finalEventId", query.finalEventId);
  if (query.eventCodeChildId !== "ALL") params.set("eventCodeChildId", query.eventCodeChildId);
  if (query.eventCampaignId !== "ALL") params.set("eventCampaignId", query.eventCampaignId);
  if (query.memberId !== "ALL") params.set("memberId", query.memberId);
  if (query.memberLinkStatus !== "ALL") params.set("memberLinkStatus", query.memberLinkStatus);
  return params;
}

export function getTransactionInquiryMemberOptions(search: string, signal?: AbortSignal) {
  const params = new URLSearchParams();
  if (search.trim()) params.set("search", search.trim());
  return apiFetch<TransactionInquiryMemberOptions>(`/reconciliation/transaction-inquiry/member-options?${params.toString()}`, { signal });
}

export function getTransactionInquiryWorkspace(query: TransactionInquiryQuery, signal?: AbortSignal) {
  const params = queryParams(query);
  params.set("page", String(query.page));
  params.set("pageSize", String(query.pageSize));
  return apiFetch<TransactionInquiryWorkspace>(`/reconciliation/transaction-inquiry/workspace?${params.toString()}`, { signal });
}

export function getTransactionInquiryDetail(transactionId: string, signal?: AbortSignal) {
  return apiFetch<TransactionInquiryDetail>(`/reconciliation/transaction-inquiry/${encodeURIComponent(transactionId)}`, { signal });
}

export function retryItemSalePurchase(transactionId: string) {
  return apiFetch(`/reconciliation/edit-income/transactions/${encodeURIComponent(transactionId)}/item-sale/retry`, { method: "POST" });
}

export function generateTransactionInquiryReport(
  query: Omit<TransactionInquiryQuery, "page" | "pageSize">,
  options: TransactionReportOptions
) {
  const params = queryParams(query);
  params.set("includeFinancialSummary", String(options.includeFinancialSummary));
  params.set("includeClassificationSummary", String(options.includeClassificationSummary));
  params.set("includeTransactionDetail", String(options.includeTransactionDetail));
  return apiFetchBlob(`/reconciliation/transaction-inquiry/report?${params.toString()}`);
}

export type FinancialIntegrityPreview = {
  structuredBaseline: { status: "VERIFIED" | "UNVERIFIED"; reasonCode: string; baseline: FinancialBaselineRecord | null };
  financialPartition: { accountedFund: string | null; unallocatedFund: string | null; difference: string | null; unresolvedUnassignedExpense: string; status: string };
  reportKind: string; completeness: "PARTIAL"; generatedAt: string; dataCutoff: string;
  period: { from: string; to: string }; bankAccountFilter: string | null;
  bank: Array<{ bankAccountId: string; bankName: string; bankCode: string; accountNo: string; accountName: string;
    currencyCode: string; configuredOpening: string | null; openingDate: string | null; periodOpening: string | null;
    credit: string; debit: string; calculatedClosing: string | null; actualClosing: string | null;
    difference: string | null; status: "MATCHED" | "UNMATCHED" | "INCOMPLETE" | "UNAVAILABLE";
    observedNet: string; pendingNet: string; excludedNet: string; manualNet: string;
    evidenceCount: number; coverageReason: string | null }>;
  event: Array<{ eventCodeId: string; code: string; eventName: string; eventType: string; active: boolean;
    openingBalance: string | null; openingBalanceDate: string | null; openingStatus: string;
    grossBankCredit: string | null; grossBankDebit: string | null; manualCredit: string | null; manualDebit: string | null;
    grossAttributedClosing: string | null; allocatedActivityEvidence: string | null;
    internalTransferIn: string | null; internalTransferOut: string | null;
    allocatedIncome?: string; expense?: string; wallet?: string; pendingAllocation?: string;
    periodAllocatedMovement: string | null; periodMovementStatus: string;
    allocatedFundClosing: string | null; allocationStatus: "VERIFIED" | "UNVERIFIED"; allocationReason: string }>;
  openingDiscrepancy: { amount: string | null; status: "VERIFIED" | "UNVERIFIED"; scope: string; verifiedUnallocatedOpening: string | null; reason: string };
  wallet: { status: "PARTIAL"; timeBasis: "RESTATED_EFFECTIVE_DATE";
    timeBasedEvidence: string | null; campaignEvidence: string | null;
    itemSale: { basis: "POSTING_TIME"; cutoff: string; amount: string | null;
      historicalOwnershipStatus: string; economicDateStatus: string; sourceTimingGapCount: number; pendingPurchaseCountCurrent: number; processingLimitExceeded: boolean;
      status: "LEDGER_CONSISTENT" | "UNVERIFIED" }; reason: string };
  carryTransfers: { scope: "GLOBAL"; page: number; pageSize: number; total: number; items: Array<{
    id: string; effectiveDate: string | null; amount: string; status: string; reversalOfTransferId: string | null;
    reason: string; member: { memberCode: string; memberName: string };
    source: { code: string; eventName: string } | null; destination: { code: string; eventName: string } | null }> };
  exceptions: Array<{ currencyCode: string; unassignedIncome: string; unresolvedIdentityIncome: string;
    unassignedExpense: string; pendingBankMovement: string; excludedBankMovement: string; manualMovement: string }>;
  detail: { page: number; pageSize: number; total: number; items: Array<{ id: string; date: string | null;
    description: string | null; originalAmount: string; direction: string; status: string; sourceType: string;
    excluded: boolean; remark: string | null; correctionReason: string | null; donorIdentity: string | null;
    donorVerificationStatus: string | null; member: { memberCode: string; memberName: string } | null;
    event: { code: string; eventName: string } | null; bank: { bankCode: string; accountNo: string; currencyCode: string };
    statementFile: string; approvalStatus: string | null; correctionStatus: string | null }> };
  notes: string[];
};

export function getFinancialIntegrityPreview(query: { periodMode: "MONTH" | "DAY"; month: string; date: string;
  bankAccountId: string; page: number; transferPage: number }, signal?: AbortSignal) {
  const params = new URLSearchParams({ periodMode: query.periodMode, page: String(query.page),
    transferPage: String(query.transferPage), pageSize: "25" });
  params.set(query.periodMode === "MONTH" ? "month" : "date", query.periodMode === "MONTH" ? query.month : query.date);
  if (query.bankAccountId !== "ALL") params.set("bankAccountId", query.bankAccountId);
  return apiFetch<FinancialIntegrityPreview>(`/reconciliation/transaction-inquiry/financial-integrity?${params}`, { signal });
}

export function downloadFinancialIntegrityReport(query: { periodMode: "MONTH" | "DAY"; month: string; date: string;
  bankAccountId: string }) {
  const params = new URLSearchParams({ periodMode: query.periodMode });
  params.set(query.periodMode === "MONTH" ? "month" : "date", query.periodMode === "MONTH" ? query.month : query.date);
  if (query.bankAccountId !== "ALL") params.set("bankAccountId", query.bankAccountId);
  return apiFetchBlob(`/reconciliation/transaction-inquiry/financial-integrity/report?${params}`);
}
