"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { formatCurrency } from "@/lib/format";
import { Button } from "@/components/ui/Button";

export type FinancialBaselineRecord = {
  id: string; effectiveDate: string; currencyCode: string; status: string; createdById: string;
  evidenceReference: string; remark: string; approverSnapshot: string[];
  lines: { id: string; kind: string; amount: string; bankAccountId: string | null; eventCodeId: string | null }[];
  audit: { id: string; action: string; actorId: string; reason: string; createdAt: string }[];
};
type Workspace = {
  baselines: FinancialBaselineRecord[];
  banks: { id: string; bankCode: string; accountNo: string; openingBalance: string | null; openingBalanceDate: string | null }[];
  events: { id: string; code: string; eventName: string; openingBalance: string | null; openingBalanceDate: string | null }[];
  policy: string;
};
const endpoint = "/configuration/event-codes/financial-baselines";
const initial = { unassignedExpensePolicy: "UNRESOLVED", supersedesId: "", effectiveDate: "", currencyCode: "IDR", timeBasedWallet: "0", campaignWallet: "0",
  itemSaleWallet: "0", unallocated: "", unresolved: "0", evidenceReference: "", remark: "" };

export function FinancialBaselineSection() {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [input, setInput] = useState(initial);
  const [key, setKey] = useState("");
  const [reason, setReason] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => { setKey(crypto.randomUUID()); }, []);
  async function reload() {
    setBusy(true); setError("");
    try { setWorkspace(await apiFetch<Workspace>(endpoint)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to load baseline."); }
    finally { setBusy(false); }
  }
  async function submit() {
    setBusy(true); setError(""); setMessage("");
    try {
      await apiFetch(endpoint, { method: "POST", body: JSON.stringify({ ...input, supersedesId: input.supersedesId || undefined, idempotencyKey: key }) });
      setKey(crypto.randomUUID());
      setMessage("Baseline submitted for independent checker approval.");
      setWorkspace(await apiFetch<Workspace>(endpoint));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to submit baseline."); }
    finally { setBusy(false); }
  }
  async function decide(id: string, decision: "APPROVED" | "REJECTED") {
    setBusy(true); setError(""); setMessage("");
    try {
      await apiFetch(endpoint + "/" + id + "/decision", { method: "POST", body: JSON.stringify({ decision, reason: reason[id] ?? "" }) });
      setWorkspace(await apiFetch<Workspace>(endpoint));
      setMessage("Decision recorded.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to record decision."); }
    finally { setBusy(false); }
  }
  const fields = [
    ["timeBasedWallet", "Opening TIME_BASED wallet"],
    ["campaignWallet", "Opening CAMPAIGN wallet"],
    ["itemSaleWallet", "Opening ITEM_SALE wallet"],
    ["unallocated", "Verified unallocated opening fund"],
    ["unresolved", "Unresolved opening discrepancy"]
  ] as const;
  return <details className="ui-card">
    <summary>Opening Financial Composition</summary>
    <p>IDR global baseline. Event opening is allocated fund. Wallet claims require source evidence and do not create spendable wallet entries.</p>
    <Button variant="secondary" onClick={() => void reload()} disabled={busy}>Load configuration and requests</Button>
    {error ? <p role="alert">{error}</p> : null}
    {message ? <p role="status">{message}</p> : null}
    {workspace ? <>
      <p>{workspace.policy}</p>
      <h4>Existing opening sources</h4>
      <ul>{workspace.banks.map(row => <li key={row.id}>{row.bankCode} {row.accountNo} — {row.openingBalance == null ? "unconfigured" : formatCurrency(row.openingBalance)} · end of {row.openingBalanceDate?.slice(0, 10) ?? "unconfigured"}</li>)}
        {workspace.events.map(row => <li key={row.id}>{row.code} {row.eventName} — {row.openingBalance == null ? "unconfigured" : formatCurrency(row.openingBalance)} · start of {row.openingBalanceDate?.slice(0, 10) ?? "unconfigured"}</li>)}</ul>
      <fieldset disabled={busy}>
        <legend>Submit composition evidence</legend>
        <label>Superseded baseline ID, when replacing a composition <input value={input.supersedesId} onChange={event => setInput({ ...input, supersedesId: event.target.value })} /></label>
        <label>Expense without event <select value={input.unassignedExpensePolicy} onChange={event => setInput({ ...input, unassignedExpensePolicy: event.target.value })}>
          <option value="UNRESOLVED">Keep unresolved for review</option><option value="UNALLOCATED">Deduct from verified unallocated fund</option>
        </select></label>
        <label>Effective date <input type="date" value={input.effectiveDate} onChange={event => setInput({ ...input, effectiveDate: event.target.value })} /></label>
        {fields.map(([field, label]) => <label key={field}>{label} <input inputMode="decimal" value={input[field]} onChange={event => setInput({ ...input, [field]: event.target.value })} /></label>)}
        <label>Evidence reference <input maxLength={1000} value={input.evidenceReference} onChange={event => setInput({ ...input, evidenceReference: event.target.value })} /></label>
        <label>Remark <textarea maxLength={1000} value={input.remark} onChange={event => setInput({ ...input, remark: event.target.value })} /></label>
        <p>Use decimal points. Bank openings must be dated the previous day and event openings the effective day. Explicit unresolved funds remain unverified.</p>
        <Button disabled={busy || !key} onClick={() => void submit()}>Submit baseline</Button>
      </fieldset>
      <h4>Requests and audit</h4>
      {workspace.baselines.map(row => <details key={row.id}>
        <summary>{row.effectiveDate.slice(0, 10)} · {row.currencyCode} · {row.status} · {row.id}</summary>
        <p>{row.evidenceReference} · {row.remark}</p>
        <ul>{row.lines.map(line => <li key={line.id}>{line.kind} · {line.bankAccountId ?? line.eventCodeId ?? "GLOBAL"} · {formatCurrency(line.amount)}</li>)}</ul>
        <ul>{row.audit.map(entry => <li key={entry.id}>{entry.createdAt} · {entry.action} · {entry.actorId} · {entry.reason}</li>)}</ul>
        {row.status === "PENDING" ? <fieldset disabled={busy}>
          <legend>Independent checker decision</legend>
          <label>Decision reason <input maxLength={1000} value={reason[row.id] ?? ""} onChange={event => setReason({ ...reason, [row.id]: event.target.value })} /></label>
          <Button disabled={busy || !reason[row.id]?.trim()} onClick={() => void decide(row.id, "APPROVED")}>Approve composition and lock openings</Button>
          <Button variant="secondary" disabled={busy || !reason[row.id]?.trim()} onClick={() => void decide(row.id, "REJECTED")}>Reject</Button>
        </fieldset> : null}
      </details>)}
    </> : null}
  </details>;
}
