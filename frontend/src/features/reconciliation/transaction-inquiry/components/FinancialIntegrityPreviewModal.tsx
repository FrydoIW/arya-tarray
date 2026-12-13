"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { formatMoneyInput } from "@/lib/format";
import { downloadFinancialIntegrityReport, getFinancialIntegrityPreview, type FinancialIntegrityPreview } from "../api/transaction-inquiry.api";
import styles from "../styles/transaction-inquiry.module.css";

const amount = (value: string | null, currency = "IDR") => value == null ? "Unavailable"
  : `${currency === "IDR" ? "Rp" : currency} ${formatMoneyInput(value)}`;

export function FinancialIntegrityPreviewModal(props: { open: boolean; onClose: () => void;
  period: { mode: "MONTH" | "DAY"; month: string; date: string }; bankAccountId: string }) {
  const [page, setPage] = useState(1);
  const [transferPage, setTransferPage] = useState(1);
  const [report, setReport] = useState<FinancialIntegrityPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setPage(1); setTransferPage(1); }, [props.period.mode, props.period.month, props.period.date, props.bankAccountId]);
  useEffect(() => {
    if (!props.open) return;
    const controller = new AbortController();
    setLoading(true); setError(""); setReport(null);
    getFinancialIntegrityPreview({ periodMode: props.period.mode, month: props.period.month,
      date: props.period.date, bankAccountId: props.bankAccountId, page, transferPage }, controller.signal)
      .then(value => { if (!controller.signal.aborted) setReport(value); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Unable to load financial evidence."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [props.open, props.period.mode, props.period.month, props.period.date, props.bankAccountId, page, transferPage]);
  async function downloadReport() {
    setDownloading(true); setError("");
    try {
      const result = await downloadFinancialIntegrityReport({ periodMode: props.period.mode,
        month: props.period.month, date: props.period.date, bankAccountId: props.bankAccountId });
      const url = URL.createObjectURL(result.blob);
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = result.fileName; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to download financial evidence.");
    } finally { setDownloading(false); }
  }
  return <Modal open={props.open} onClose={props.onClose} title="Financial Integrity Preview"
    description="Read-only snapshot of bank evidence, event attribution, allocation ledger evidence and exceptions.">
    <div className={styles.financialPreview}>
      {loading ? <p>Loading financial evidence…</p> : null}
      {error ? <div className="ui-alert ui-alert-error">{error}</div> : null}
      {report ? <>
        <div className="ui-alert ui-alert-error">Partial report: event fund is verified only where the stated evidence criteria pass. Opening composition status is shown separately. Ledger figures use different date bases; do not add wallet to gross bank receipts.</div>
        <section><h3>Financial partition · IDR</h3>
          <p>{report.financialPartition.status} · Accounted {amount(report.financialPartition.accountedFund)}
            · Bank minus accounted {amount(report.financialPartition.difference)}
            · Unallocated closing {amount(report.financialPartition.unallocatedFund)}
            · Unresolved expense {amount(report.financialPartition.unresolvedUnassignedExpense)}</p>
        </section>
        <p><strong>Period:</strong> {report.period.from} to {report.period.to} · <strong>Generated:</strong> {report.generatedAt} · <strong>Data cutoff:</strong> {report.dataCutoff}. Each page request is a new database snapshot.</p>
        <section><h3>Structured opening composition</h3>
          <p>{report.structuredBaseline.status} · {report.structuredBaseline.reasonCode}</p>
          {report.structuredBaseline.baseline ? <>
            <p>{report.structuredBaseline.baseline.effectiveDate.slice(0, 10)} · {report.structuredBaseline.baseline.evidenceReference}</p>
            <ul>{report.structuredBaseline.baseline.lines.map(line => <li key={line.id}>{line.kind} · {line.bankAccountId ?? line.eventCodeId ?? "GLOBAL"} · {amount(line.amount)}</li>)}</ul>
          </> : null}
        </section>
        <p><strong>Global IDR opening discrepancy:</strong> {amount(report.openingDiscrepancy.amount)} · {report.openingDiscrepancy.status}. {report.openingDiscrepancy.reason}</p>
        <p>Verified unallocated opening fund {amount(report.openingDiscrepancy.verifiedUnallocatedOpening)}</p>
        <section><h3>Bank reconciliation by account</h3><div className={styles.financialScroll}><table><thead><tr>
          <th>Bank account</th><th>Baseline</th><th>Period opening</th><th>Credit</th><th>Debit</th><th>Calculated closing</th><th>Statement closing</th><th>Calculated minus statement</th><th>Status</th><th>Other evidence</th>
        </tr></thead><tbody>{report.bank.map(row => <tr key={row.bankAccountId}>
          <td>{row.bankName} · {row.accountNo} ({row.currencyCode})</td><td>{amount(row.configuredOpening, row.currencyCode)} · {row.openingDate ?? "No date"}</td>
          <td>{amount(row.periodOpening, row.currencyCode)}</td><td>{amount(row.credit, row.currencyCode)}</td><td>{amount(row.debit, row.currencyCode)}</td>
          <td>{amount(row.calculatedClosing, row.currencyCode)}</td><td>{amount(row.actualClosing, row.currencyCode)}</td><td>{amount(row.difference, row.currencyCode)}</td>
          <td><strong>{row.status}</strong>{row.coverageReason ? <small>{row.coverageReason}</small> : null}</td><td>Imported BANK-row net {amount(row.observedNet, row.currencyCode)}; pending {amount(row.pendingNet, row.currencyCode)}; excluded {amount(row.excludedNet, row.currencyCode)}; manual {amount(row.manualNet, row.currencyCode)}</td>
        </tr>)}</tbody></table></div>{report.bank.length === 0 ? <p>No bank account in this scope.</p> : null}</section>
        <section><h3>Event attribution — global across bank accounts</h3><p>Gross attributed closing includes finalized manual adjustments. Allocated fund closing is shown only for a verified subset.</p>
          <div className={styles.financialScroll}><table><thead><tr><th>Event</th><th>Type</th><th>Opening status</th><th>Allocated opening assumption</th><th>Gross bank credit</th><th>Bank expense</th><th>Manual adjustment</th><th>Gross attributed closing</th><th>Allocation activity evidence</th><th>Transfer in / out</th><th>Allocated fund closing</th><th>Allocated income / expense</th><th>Wallet / pending</th><th>Period movement</th></tr></thead>
          <tbody>{report.event.map(row => <tr key={row.eventCodeId}><td>{row.code} · {row.eventName}{row.active ? "" : " (inactive)"}</td>
            <td>{row.eventType}</td><td>{row.openingStatus}</td><td>{amount(row.openingBalance)} · {row.openingBalanceDate ?? "No date"}</td>
            <td>{amount(row.grossBankCredit)}</td><td>{amount(row.grossBankDebit)}</td>
            <td>+{amount(row.manualCredit)} / −{amount(row.manualDebit)}</td>
            <td>{amount(row.grossAttributedClosing)}</td><td>{amount(row.allocatedActivityEvidence)}</td>
            <td>{amount(row.internalTransferIn)} / {amount(row.internalTransferOut)}</td><td>{amount(row.allocatedFundClosing)} · {row.allocationStatus}<small>{row.allocationReason}</small></td><td>{amount(row.allocatedIncome ?? null)} / {amount(row.expense ?? null)}</td><td>{amount(row.wallet ?? null)} / {amount(row.pendingAllocation ?? null)}</td><td>{amount(row.periodAllocatedMovement)} · {row.periodMovementStatus}</td></tr>)}</tbody></table></div></section>
        <section><h3>Wallet and unallocated evidence</h3><p>Wallet: <strong>{report.wallet.status}</strong> — {report.wallet.reason}</p>
          <p>TIME_BASED ledger evidence: {amount(report.wallet.timeBasedEvidence)} · CAMPAIGN ledger evidence: {amount(report.wallet.campaignEvidence)} · basis {report.wallet.timeBasis}.</p>
          <p>ITEM_SALE ledger: {amount(report.wallet.itemSale.amount)} · {report.wallet.itemSale.status} · basis {report.wallet.itemSale.basis} through {report.wallet.itemSale.cutoff}. Source receipts without posting-time ledger: {report.wallet.itemSale.sourceTimingGapCount}; currently pending purchases: {report.wallet.itemSale.pendingPurchaseCountCurrent}.{report.wallet.itemSale.processingLimitExceeded ? " Processing exceeded 20,000 entries; the amount is unavailable." : ""} This is not reconciled with the restated bank and event date basis.</p>
          <div className={styles.financialExceptionGrid}>{report.exceptions.flatMap(group =>
            Object.entries(group).filter(([key]) => key !== "currencyCode").map(([key, value]) =>
              <div key={`${group.currencyCode}-${key}`}><span>{group.currencyCode} · {key.replace(/([A-Z])/g, " $1")}</span><strong>{amount(value, group.currencyCode)}</strong></div>))}</div></section>
        <section><h3>Carry Transfer activity — global, no bank movement</h3><p>{report.carryTransfers.total} transfer and reversal records in this period; page {report.carryTransfers.page}. These are allocation evidence, never extra bank credit or debit.</p>
          <div className={styles.financialScroll}><table><thead><tr><th>Effective date</th><th>Member</th><th>Source</th><th>Destination</th><th>Amount</th><th>Status</th><th>Reason</th></tr></thead>
          <tbody>{report.carryTransfers.items.map(row => <tr key={row.id}><td>{row.effectiveDate ?? "—"}</td>
            <td>{row.member.memberCode} · {row.member.memberName}</td>
            <td>{row.source ? `${row.source.code} · ${row.source.eventName}` : "—"}</td>
            <td>{row.destination ? `${row.destination.code} · ${row.destination.eventName}` : "—"}</td>
            <td>{amount(row.amount)}</td><td>{row.status}{row.reversalOfTransferId ? " · REVERSAL" : ""}</td><td>{row.reason}</td></tr>)}</tbody></table></div>
          <div className={styles.financialActions}><Button type="button" variant="outline" size="sm" disabled={loading || transferPage === 1} onClick={() => setTransferPage(value => value - 1)}>Previous transfers</Button>
            <Button type="button" variant="outline" size="sm" disabled={loading || transferPage * report.carryTransfers.pageSize >= report.carryTransfers.total} onClick={() => setTransferPage(value => value + 1)}>Next transfers</Button></div></section>
        <section><h3>Transaction trace</h3><p>{report.detail.total} rows; page {report.detail.page}</p>
          <div className={styles.financialScroll}><table><thead><tr><th>Date</th><th>Bank</th><th>Description / file</th><th>Amount</th><th>Event</th><th>Donor</th><th>Remark</th><th>Lifecycle</th></tr></thead>
          <tbody>{report.detail.items.map(row => <tr key={row.id}><td>{row.date ?? "—"}</td><td>{row.bank.bankCode} · {row.bank.accountNo}</td>
            <td>{row.description ?? "—"}<small>{row.statementFile}</small></td><td>{row.direction} {amount(row.originalAmount, row.bank.currencyCode)}</td>
            <td>{row.event ? `${row.event.code} · ${row.event.eventName}` : "Unassigned"}</td>
            <td>{row.member ? `${row.member.memberCode} · ${row.member.memberName}` : row.donorIdentity ?? "Unresolved"}</td>
            <td>{row.remark ?? "—"}</td><td>{row.status}{row.excluded ? " · Excluded" : ""} · {row.sourceType}<small>Approval {row.approvalStatus ?? "—"}; correction {row.correctionStatus ?? "—"}</small></td></tr>)}</tbody></table></div>
          <div className={styles.financialActions}><Button type="button" variant="outline" size="sm" disabled={loading || page === 1} onClick={() => setPage(value => value - 1)}>Previous</Button>
            <Button type="button" variant="outline" size="sm" disabled={loading || page * report.detail.pageSize >= report.detail.total} onClick={() => setPage(value => value + 1)}>Next transactions</Button></div>
        </section>
        <ul>{report.notes.map(note => <li key={note}>{note}</li>)}</ul>
      </> : null}
      <div className={styles.financialActions}>
        <Button type="button" variant="outline" disabled={!report || loading || downloading} onClick={() => void downloadReport()}>{downloading ? "Generating…" : "Download evidence PDF"}</Button>
        <Button type="button" variant="secondary" onClick={props.onClose}>Close</Button>
      </div>
    </div>
  </Modal>;
}
