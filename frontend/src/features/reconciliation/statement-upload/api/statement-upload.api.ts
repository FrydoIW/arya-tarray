import { apiFetch } from "@/lib/api";
import type {
  DonorOption,
  StatementUploadResponse,
  StatementUploadWorkspace,
  UpdateFinalEventInput,
  UpdateFinalEventResponse,
  UploadStatementInput,
  WithdrawStatementResponse
} from "../types";

export function searchStatementDonors(search: string): Promise<DonorOption[]> {
  return apiFetch<DonorOption[]>(`/reconciliation/statement-upload/donors?search=${encodeURIComponent(search)}`);
}

export function updateDraftTransactionDonor(input: { statementId: string; transactionId: string; memberId: string | null }): Promise<StatementUploadWorkspace> {
  return apiFetch<StatementUploadWorkspace>(
    `/reconciliation/statement-upload/${encodeURIComponent(input.statementId)}/transactions/${encodeURIComponent(input.transactionId)}/donor`,
    { method: "PATCH", body: JSON.stringify({ memberId: input.memberId }) }
  );
}

export function getStatementUploadWorkspace(statementId?: string, signal?: AbortSignal): Promise<StatementUploadWorkspace> {
  const query = statementId ? `?statementId=${encodeURIComponent(statementId)}` : "";
  return apiFetch<StatementUploadWorkspace>(`/reconciliation/statement-upload/workspace${query}`, { signal }, {
    silentStatus: statementId ? 404 : undefined
  });
}

export function uploadStatement(input: UploadStatementInput, signal?: AbortSignal): Promise<StatementUploadResponse> {
  const body = new FormData();
  body.append("file", input.file);
  body.append("bankAccountId", input.bankAccountId);
  return apiFetch<StatementUploadResponse>("/reconciliation/statement-upload/upload", {
    method: "POST",
    body,
    signal
  });
}

export function updateDraftTransactionFinalEvent(
  input: UpdateFinalEventInput
): Promise<UpdateFinalEventResponse> {
  const body: { eventCodeId: string | null; eventCodeChildId: string | null; eventCampaignId: string | null; remark?: string | null; itemSaleQuantity?: number | null } = {
    eventCodeId: input.eventCodeId,
    eventCodeChildId: input.eventCodeChildId,
    eventCampaignId: input.eventCampaignId
  };
  if (input.remark !== undefined) body.remark = input.remark;
  if (input.itemSaleQuantity !== undefined) body.itemSaleQuantity = input.itemSaleQuantity;
  return apiFetch<UpdateFinalEventResponse>(
    `/reconciliation/statement-upload/${encodeURIComponent(input.statementId)}/transactions/${encodeURIComponent(input.transactionId)}/final-event`,
    {
      method: "PATCH",
      body: JSON.stringify(body)
    }
  );
}

export function updateDraftTransactionSenderName(input: { statementId: string; transactionId: string;
  senderName: string | null; reason: string }): Promise<StatementUploadWorkspace> {
  return apiFetch<StatementUploadWorkspace>(
    `/reconciliation/statement-upload/${encodeURIComponent(input.statementId)}/transactions/${encodeURIComponent(input.transactionId)}/sender-name`,
    { method: "PATCH", body: JSON.stringify({ senderName: input.senderName, reason: input.reason }) }
  );
}

export function executeStatementDraft(statementId: string): Promise<StatementUploadWorkspace> {
  return apiFetch<StatementUploadWorkspace>(
    `/reconciliation/statement-upload/${encodeURIComponent(statementId)}/execute`,
    { method: "POST" }
  );
}

export function withdrawStatementDraft(input: { statementId: string; reason: string }): Promise<WithdrawStatementResponse> {
  return apiFetch<WithdrawStatementResponse>(
    `/reconciliation/statement-upload/${encodeURIComponent(input.statementId)}/withdraw`,
    { method: "POST", body: JSON.stringify({ reason: input.reason }) }
  );
}

export function resolveStatementDuplicate(input: { statementId: string; duplicateId: string; decision: "DISTINCT" | "DUPLICATE"; reason: string }): Promise<StatementUploadWorkspace> {
  return apiFetch<StatementUploadWorkspace>(
    `/reconciliation/statement-upload/${encodeURIComponent(input.statementId)}/duplicates/${encodeURIComponent(input.duplicateId)}/resolve`,
    { method: "POST", body: JSON.stringify({ decision: input.decision, reason: input.reason }) }
  );
}
