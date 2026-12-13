"use client";
import { useState } from "react";
import { apiFetch } from "@/lib/api";
import { Button } from "@/components/ui/Button";
export function ApprovalRecoveryPanel() {
  const [approvalId, setApprovalId] = useState("");
  const [newCheckerId, setChecker] = useState("");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [command, setCommand] = useState<{ payload: string; key: string } | null>(null);
  async function recover() {
    setBusy(true); setMessage("");
    const payload = JSON.stringify({ approvalId, newCheckerId, reason });
    const key = command?.payload === payload ? command.key : crypto.randomUUID();
    setCommand({ payload, key });
    try {
      const result = await apiFetch<{ id: string }>("/configuration/approvals/recover-pending", { method: "POST",
        body: JSON.stringify({ approvalId, newCheckerId, reason, idempotencyKey: key }) });
      setMessage("Recovery audited under " + result.id + ". The replacement checker can review the pending request.");
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : "Recovery failed."); }
    finally { setBusy(false); }
  }
  return <details className="ui-card"><summary>Recover legacy pending approval</summary>
    <p>Requires Approval Configuration and Sign Approval access. Configure the replacement checker first. Recovery applies when the original snapshot has no eligible independent checker.</p>
    <label>Approval ID <input value={approvalId} onChange={event => setApprovalId(event.target.value)} /></label>
    <label>Replacement checker user ID <input value={newCheckerId} onChange={event => setChecker(event.target.value)} /></label>
    <label>Recovery reason <textarea maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} /></label>
    <Button disabled={busy || !approvalId || !newCheckerId || reason.trim().length < 3} onClick={() => void recover()}>Record recovery</Button>
    {message ? <p role="status">{message}</p> : null}
  </details>;
}
