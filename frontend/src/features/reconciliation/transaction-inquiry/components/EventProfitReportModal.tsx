"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { formatMoneyInput } from "@/lib/format";
import { downloadEventProfitReport, getEventProfitReport, type EventProfitQuery, type EventProfitReport } from "../api/transaction-inquiry.api";
import type { TransactionInquiryEvent } from "../types";
import styles from "../styles/transaction-inquiry.module.css";

const amount = (value: string | null) => value == null ? "Unavailable" : `Rp ${formatMoneyInput(value)}`;

export function EventProfitReportModal(props: { open: boolean; onClose: () => void; month: string; events: TransactionInquiryEvent[] }) {
  const [query, setQuery] = useState<EventProfitQuery>({ periodMode: "MONTH", month: props.month });
  const [report, setReport] = useState<EventProfitReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (props.open) { setQuery({ periodMode: "MONTH", month: props.month }); setReport(null); setError(""); } }, [props.open, props.month]);

  async function preview() {
    setLoading(true); setError(""); setReport(null);
    try { setReport(await getEventProfitReport(query)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to load event profit report."); }
    finally { setLoading(false); }
  }

  async function download() {
    setDownloading(true); setError("");
    try {
      const result = await downloadEventProfitReport(query);
      const url = URL.createObjectURL(result.blob);
      const anchor = document.createElement("a"); anchor.href = url; anchor.download = result.fileName; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to download event profit report."); }
    finally { setDownloading(false); }
  }

  return <Modal open={props.open} onClose={props.onClose} title="Event Profit Report"
    description="Allocated income minus event expense, carried forward from each Event Code's historical profit cutoff.">
    <div className={styles.financialPreview}>
      <div className={styles.profitFilters}>
        <label>Period <select value={query.periodMode} onChange={event => { setQuery(value => ({ ...value, periodMode: event.target.value as EventProfitQuery["periodMode"] })); setReport(null); }}>
          <option value="MONTH">Monthly</option><option value="YEAR">Yearly</option><option value="CUSTOM">Custom range</option><option value="ALL_TIME">All time</option>
        </select></label>
        {query.periodMode === "MONTH" ? <label>Month <input type="month" value={query.month ?? ""} onChange={event => { setQuery(value => ({ ...value, month: event.target.value })); setReport(null); }} /></label> : null}
        {query.periodMode === "YEAR" ? <label>Year <input type="number" min="1900" max="9998" value={query.year ?? props.month.slice(0, 4)} onChange={event => { setQuery(value => ({ ...value, year: event.target.value })); setReport(null); }} /></label> : null}
        {query.periodMode === "CUSTOM" ? <><label>From <input type="date" value={query.from ?? ""} onChange={event => { setQuery(value => ({ ...value, from: event.target.value })); setReport(null); }} /></label>
          <label>To <input type="date" value={query.to ?? ""} onChange={event => { setQuery(value => ({ ...value, to: event.target.value })); setReport(null); }} /></label></> : null}
        <label>Event <select value={query.eventCodeId ?? ""} onChange={event => { setQuery(value => ({ ...value, eventCodeId: event.target.value || undefined })); setReport(null); }}>
          <option value="">All Event Codes</option>{props.events.map(event => <option key={event.id} value={event.id}>{event.code} · {event.eventName}</option>)}
        </select></label>
      </div>
      <div className={styles.profitFilterActions}>
        <Button type="button" disabled={loading} onClick={() => void preview()}>{loading ? "Loading…" : "Generate preview"}</Button>
      </div>
      {error ? <div className="ui-alert ui-alert-error">{error}</div> : null}
      {report ? <>
        <p><strong>{report.period.from} to {report.period.to}</strong> · {report.currencyCode} · {report.aggregateStatus} · Aggregate accumulated profit {amount(report.aggregateAccumulatedProfit)}</p>
        <p>Snapshot cutoff {report.dataCutoff}. Different Event Codes may have different historical cutoff dates.</p>
        <div className={styles.financialScroll}><table><thead><tr><th>Event</th><th>Initial profit</th><th>Last calculation</th><th>Before period</th><th>Allocated income</th><th>Expense</th><th>Period profit</th><th>Accumulated profit</th><th>Evidence</th></tr></thead>
          <tbody>{report.rows.map(row => <tr key={row.childId ?? row.eventCodeId}><td>
            {row.scope === "PARENT_TOTAL" ? <strong>{row.code} · {row.eventName} total</strong> : <>{row.code} · {row.eventName}</>}
            {row.scope === "CHILD" ? <small>Child</small> : null}
            {row.sharedPeriodExpense && row.sharedPeriodExpense !== "0.00" ? <small>Includes shared expense {amount(row.sharedPeriodExpense)}</small> : null}
            {row.sharedPeriodIncome && row.sharedPeriodIncome !== "0.00" ? <small>Includes shared income {amount(row.sharedPeriodIncome)}</small> : null}
          </td>
            <td>{amount(row.initialAccumulatedProfit)}</td><td>{row.lastProfitCalculationDate ?? "Unavailable"}</td>
            <td>{amount(row.accumulatedProfitBeforePeriod)}</td><td>{amount(row.periodAllocatedIncome)}</td><td>{amount(row.periodExpense)}</td>
            <td>{amount(row.periodProfit)}</td><td>{amount(row.accumulatedProfit)}</td><td>{row.status}<small>{row.reason}</small></td></tr>)}</tbody></table></div>
        {report.rows.length === 0 ? <p>No Event Codes in this report.</p> : null}
        <ul>{report.notes.map(note => <li key={note}>{note}</li>)}</ul>
        <div className={styles.financialActions}><Button type="button" variant="outline" disabled={downloading} onClick={() => void download()}>{downloading ? "Generating…" : "Download profit PDF"}</Button></div>
      </> : null}
      <div className={styles.financialActions}><Button type="button" variant="secondary" onClick={props.onClose}>Close</Button></div>
    </div>
  </Modal>;
}
