"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { formatCurrency } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { CollapsibleSection } from "@/components/ui/CollapsibleSection";
import styles from "../styles/event-code.module.css";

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
const statusLabels: Record<string, string> = {
  PENDING: "Pending approval", APPROVED: "Approved", REJECTED: "Rejected"
};
const lineLabels: Record<string, string> = {
  BANK: "Bank opening balance", EVENT: "Event opening fund",
  TIME_BASED_WALLET: "Wallet Time Based", CAMPAIGN_WALLET: "Wallet Campaign",
  ITEM_SALE_WALLET: "Wallet Item Sale", UNALLOCATED: "Unallocated funds",
  UNRESOLVED: "Unresolved difference"
};

export function FinancialBaselineSection() {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [input, setInput] = useState(initial);
  const [key, setKey] = useState("");
  const [reason, setReason] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const reload = useCallback(async () => {
    setBusy(true); setError("");
    try { setWorkspace(await apiFetch<Workspace>(endpoint)); }
    catch { setError("Unable to load opening balance data. Try again."); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { setKey(crypto.randomUUID()); void reload(); }, [reload]);
  async function submit() {
    setBusy(true); setError(""); setMessage("");
    try {
      await apiFetch(endpoint, { method: "POST", body: JSON.stringify({ ...input, supersedesId: input.supersedesId || undefined, idempotencyKey: key }) });
      setKey(crypto.randomUUID());
      setMessage("Composition submitted for independent approval.");
      setWorkspace(await apiFetch<Workspace>(endpoint));
    } catch { setError("Unable to submit the composition. Review the values and try again."); }
    finally { setBusy(false); }
  }
  async function decide(id: string, decision: "APPROVED" | "REJECTED") {
    setBusy(true); setError(""); setMessage("");
    try {
      await apiFetch(endpoint + "/" + id + "/decision", { method: "POST", body: JSON.stringify({ decision, reason: reason[id] ?? "" }) });
      setWorkspace(await apiFetch<Workspace>(endpoint));
      setMessage("Decision recorded.");
    } catch { setError("Unable to record the decision. Check the reason and try again."); }
    finally { setBusy(false); }
  }
  const fields = [
    ["timeBasedWallet", "Opening Time Based wallet"],
    ["campaignWallet", "Opening Campaign wallet"],
    ["itemSaleWallet", "Opening Item Sale wallet"],
    ["unallocated", "Unallocated opening funds"],
    ["unresolved", "Unresolved opening difference"]
  ] as const;
  const pendingCount = workspace?.baselines.filter(row => row.status === "PENDING").length ?? 0;
  const approved = workspace?.baselines.find(row => row.status === "APPROVED");
  const hasOpeningSource = workspace?.banks.some(row => row.openingBalance != null)
    || workspace?.events.some(row => row.openingBalance != null);
  const status = pendingCount ? "Pending approval" : approved ? "Approved"
    : !hasOpeningSource && !workspace?.baselines.length ? "Not configured" : "Unverified";

  return <CollapsibleSection className={styles.sectionPanel} title="Opening Balance Composition"
    description="Reconcile opening bank balances with event funds and donor wallets."
    summary={workspace ? status : undefined} defaultExpanded={false}>
    <div className={styles.campaignBody}>
      {message ? <div className="ui-alert ui-alert-success" role="status">{message}</div> : null}
      {error ? <div className="ui-alert ui-alert-error" role="alert">{error}</div> : null}
      <div className={styles.campaignActions}>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void reload()}>Reload composition</Button>
      </div>
      {workspace ? <>
        <p className={styles.baselineNote}>Configure Bank Accounts, Event Codes, and Approval first. The opening composition must match opening bank balances. Wallet claims need source evidence and do not create spendable funds.</p>
        <div className={styles.timeArea}>
          <div className={styles.timeAreaHead}><h3>Opening sources</h3></div>
          <div className={styles.baselineSources}>
            <div><h4>Bank Accounts</h4>{workspace.banks.length ? <ul>{workspace.banks.map(row => <li key={row.id}>
              <span>{row.bankCode} · {row.accountNo}</span><strong>{row.openingBalance == null ? "Not configured" : formatCurrency(row.openingBalance)}</strong>
              <small>End of {row.openingBalanceDate?.slice(0, 10) ?? "date not set"}</small>
            </li>)}</ul> : <p>No Bank Accounts configured.</p>}</div>
            <div><h4>Event Codes</h4>{workspace.events.length ? <ul>{workspace.events.map(row => <li key={row.id}>
              <span>{row.code} · {row.eventName}</span><strong>{row.openingBalance == null ? "Not configured" : formatCurrency(row.openingBalance)}</strong>
              <small>Start of {row.openingBalanceDate?.slice(0, 10) ?? "date not set"}</small>
            </li>)}</ul> : <p>No Event Codes configured.</p>}</div>
          </div>
        </div>

        <div className={styles.timeArea}>
          <div className={styles.timeAreaHead}><div><h3>Submit opening composition</h3><p>An independent checker must approve this request before it takes effect.</p></div></div>
          <fieldset className={styles.baselineForm} disabled={busy}>
            <div className={styles.campaignFields}>
              <label>Effective date<input type="date" value={input.effectiveDate} onChange={event => setInput({ ...input, effectiveDate: event.target.value })} /></label>
              <label>Superseded baseline ID (for a revision)<input value={input.supersedesId} onChange={event => setInput({ ...input, supersedesId: event.target.value })} /></label>
              <label className={styles.campaignRemark}>Expense without an Event Code<select value={input.unassignedExpensePolicy} onChange={event => setInput({ ...input, unassignedExpensePolicy: event.target.value })}>
                <option value="UNRESOLVED">Keep unresolved for review</option><option value="UNALLOCATED">Deduct from unallocated funds</option>
              </select></label>
            </div>
            <h4>Fund composition</h4>
            <div className={styles.campaignFields}>{fields.map(([field, label]) => <label key={field}>{label}<input inputMode="decimal" value={input[field]} onChange={event => setInput({ ...input, [field]: event.target.value })} /></label>)}</div>
            <h4>Supporting evidence</h4>
            <div className={styles.campaignFields}>
              <label>Evidence reference<input maxLength={1000} value={input.evidenceReference} onChange={event => setInput({ ...input, evidenceReference: event.target.value })} /></label>
              <label className={styles.campaignRemark}>Remark<textarea maxLength={1000} value={input.remark} onChange={event => setInput({ ...input, remark: event.target.value })} /></label>
            </div>
            <p className={styles.baselineNote}>Use a decimal point. Bank openings must be dated the day before the effective date; Event Code openings use the effective date. Unresolved funds remain unverified.</p>
            <div className={styles.campaignActions}><Button size="sm" disabled={busy || !key} onClick={() => void submit()}>Submit for approval</Button></div>
          </fieldset>
        </div>

        <div className={styles.timeArea}>
          <div className={styles.timeAreaHead}><h3>Request history</h3></div>
          {workspace.baselines.length ? <div className={styles.baselineRequests}>{workspace.baselines.map(row => <details key={row.id}>
            <summary><strong>{row.effectiveDate.slice(0, 10)}</strong><span>{statusLabels[row.status] ?? row.status}</span></summary>
            <div className={styles.baselineRequestBody}>
              <p><strong>Request ID:</strong> {row.id}</p>
              <p><strong>Evidence reference:</strong> {row.evidenceReference || "—"} · <strong>Remark:</strong> {row.remark || "—"}</p>
              <ul>{row.lines.map(line => <li key={line.id}><span>{lineLabels[line.kind] ?? line.kind}</span><strong>{formatCurrency(line.amount)}</strong></li>)}</ul>
              {row.audit.length ? <details className={styles.baselineAudit}><summary>Audit history</summary><ul>{row.audit.map(entry => <li key={entry.id}>{entry.createdAt} · {entry.action} · {entry.actorId} · {entry.reason}</li>)}</ul></details> : null}
              {row.status === "PENDING" ? <fieldset className={styles.baselineDecision} disabled={busy}>
                <legend>Checker decision</legend>
                <label>Decision reason<input maxLength={1000} value={reason[row.id] ?? ""} onChange={event => setReason({ ...reason, [row.id]: event.target.value })} /></label>
                <div className={styles.campaignActions}>
                  <Button size="sm" disabled={busy || !reason[row.id]?.trim()} onClick={() => void decide(row.id, "APPROVED")}>Approve and lock openings</Button>
                  <Button size="sm" variant="secondary" disabled={busy || !reason[row.id]?.trim()} onClick={() => void decide(row.id, "REJECTED")}>Reject request</Button>
                </div>
              </fieldset> : null}
            </div>
          </details>)}</div> : <p className={styles.itemSaleEmpty}>No composition requests yet.</p>}
        </div>
        {workspace.policy ? <details className={styles.baselinePolicy}><summary>Current policy</summary><p>{workspace.policy}</p></details> : null}
      </> : null}
    </div>
  </CollapsibleSection>;
}
