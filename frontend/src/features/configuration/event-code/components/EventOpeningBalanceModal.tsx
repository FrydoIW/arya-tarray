"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { formatDateTime, formatMoneyInput } from "@/lib/format";
import { getChildInitialProfitHistory, getEventInitialProfitHistory } from "../api/event-code.api";
import type { EventCode, EventInitialProfitHistory } from "../types";
import styles from "../styles/event-code.module.css";

export type InitialProfitValues = Pick<EventCode, "initialAccumulatedProfit" | "lastProfitCalculationDate" | "initialProfitRemark">;
type ProfitTarget = InitialProfitValues & Pick<EventCode, "id" | "code" | "eventName" | "isDraft"> &
  Partial<Pick<EventCode, "initialProfitUpdatedAt" | "initialProfitUpdatedBy">>;

export function EventOpeningBalanceModal({ eventCode, open, editable, onClose, onStage, child = false, legacy = false }: {
  eventCode: ProfitTarget | null;
  open: boolean;
  editable: boolean;
  onClose: () => void;
  onStage: (values: InitialProfitValues) => void | Promise<void>;
  child?: boolean;
  legacy?: boolean;
}) {
  const [balance, setBalance] = useState("");
  const [date, setDate] = useState("");
  const [remark, setRemark] = useState("");
  const [error, setError] = useState("");
  const [history, setHistory] = useState<EventInitialProfitHistory[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyError, setHistoryError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || !eventCode) return;
    setBalance(eventCode.initialAccumulatedProfit ?? "");
    setDate(eventCode.lastProfitCalculationDate ?? "");
    setRemark(eventCode.initialProfitRemark ?? "");
    setError("");
    setHistoryPage(1);
    setHistory([]);
    setHistoryTotal(0);
    setHistoryError("");
  }, [open, eventCode?.id]);

  useEffect(() => {
    if (!open || !eventCode || eventCode.isDraft) return;
    let active = true;
    (child ? getChildInitialProfitHistory : getEventInitialProfitHistory)(eventCode.id, historyPage).then(result => {
      if (!active) return;
      setHistory(result.items);
      setHistoryTotal(result.total);
      setHistoryError("");
    }).catch(cause => { if (active) setHistoryError(cause instanceof Error ? cause.message : "Unable to load initial profit history."); });
    return () => { active = false; };
  }, [open, eventCode?.id, eventCode?.isDraft, historyPage, child]);

  if (!eventCode) return null;
  const canEdit = editable;

  async function stage() {
    if (!eventCode) return;
    const nextBalance = balance.trim() || null;
    const nextDate = date || null;
    const nextRemark = remark.trim() || null;
    if ((nextBalance == null) !== (nextDate == null)) { setError("Initial Accumulated Profit and Last Profit Calculation Date must be supplied together."); return; }
    if (nextBalance != null && !/^-?\d{1,17}(?:\.\d{1,2})?$/.test(nextBalance)) { setError("Amount must have at most 17 integer and 2 decimal digits."); return; }
    if (nextBalance != null && !nextRemark) { setError("A remark is required for initial profit."); return; }
    if (eventCode.initialAccumulatedProfit != null && nextBalance == null && !nextRemark) { setError("A remark is required when removing initial profit."); return; }
    if (nextRemark && nextRemark.length > 1000) { setError("Remark must be at most 1000 characters."); return; }
    if (legacy && nextBalance != null) { setError("Clear the legacy parent amount to move profit reporting to the children."); return; }
    setSaving(true);
    setError("");
    try {
      await onStage({ initialAccumulatedProfit: nextBalance, lastProfitCalculationDate: nextDate, initialProfitRemark: nextRemark });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save initial profit.");
    } finally { setSaving(false); }
  }

  return <Modal open={open} onClose={() => { if (!saving) onClose(); }} title={`Initial Accumulated Profit · ${eventCode.code} ${eventCode.eventName}`}
    description={legacy ? "Legacy parent profit. Review its audit history before clearing it and configuring the children." :
      child ? "Enter historical profit for this child through the selected date." :
      "Enter historical profit through the selected date, then save it with Execute Event Codes."}>
    <div className={styles.openingModalBody}>
      {error ? <div className="ui-alert ui-alert-error">{error}</div> : null}
      <div className={styles.openingFields}>
        <label><span>Initial Accumulated Profit (IDR)</span><MoneyInput value={balance} onValueChange={setBalance} disabled={!canEdit} placeholder="0 or -500000" aria-label="Initial Accumulated Profit" /></label>
        <label><span>Last Profit Calculation Date</span><input type="date" value={date} onChange={event => setDate(event.target.value)} disabled={!canEdit} aria-label="Last Profit Calculation Date" /></label>
        <label className={styles.openingRemark}><span>Initial Profit Remark</span><textarea value={remark} onChange={event => setRemark(event.target.value)} disabled={!canEdit} maxLength={1000} rows={3} placeholder="Source and reason for historical profit" aria-label="Initial Profit Remark" /></label>
      </div>
      <p className={styles.openingNote}>Historical profit includes the cutoff date. Finalized movements on or after that date lock the configuration.</p>
      {eventCode.initialProfitUpdatedAt ? <p className={styles.openingNote}>Last changed by {eventCode.initialProfitUpdatedBy?.fullName ?? "Unknown"} · {formatDateTime(eventCode.initialProfitUpdatedAt)}</p> : null}
      {!eventCode.isDraft ? <div className={styles.openingAudit}>
        <strong>Audit history</strong>
        {historyError ? <div className="ui-alert ui-alert-error">{historyError}</div> : null}
        {history.length === 0 ? <p>No saved profit changes.</p> : history.map(item => <div key={item.id}>
          <strong>{item.afterProfit == null ? "Not configured" : `Rp ${formatMoneyInput(item.afterProfit)}`}</strong>
          <span>{item.afterDate ?? "—"} · {item.changedBy.fullName} · {formatDateTime(item.changedAt)}</span>
          <small>{item.afterRemark ?? "—"} (before: {item.beforeProfit == null ? "not configured" : `Rp ${formatMoneyInput(item.beforeProfit)}`} · {item.beforeDate ?? "—"})</small>
        </div>)}
        {historyTotal > 50 ? <div className={styles.openingActions}>
          <Button type="button" variant="outline" size="sm" disabled={historyPage === 1} onClick={() => setHistoryPage(page => page - 1)}>Previous</Button>
          <span>{historyPage} / {Math.ceil(historyTotal / 50)}</span>
          <Button type="button" variant="outline" size="sm" disabled={historyPage * 50 >= historyTotal} onClick={() => setHistoryPage(page => page + 1)}>Next</Button>
        </div> : null}
      </div> : null}
      <div className={styles.openingActions}>
        <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Close</Button>
        {canEdit ? <Button type="button" disabled={saving} onClick={() => void stage()}>{saving ? "Saving…" : child ? "Save Initial Profit" : "Stage Initial Profit"}</Button> : null}
      </div>
    </div>
  </Modal>;
}
