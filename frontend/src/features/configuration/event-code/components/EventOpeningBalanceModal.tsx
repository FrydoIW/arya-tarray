"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { formatDateTime, formatMoneyInput } from "@/lib/format";
import { getEventOpeningBalanceHistory } from "../api/event-code.api";
import type { EventCode, EventOpeningBalanceHistory } from "../types";
import styles from "../styles/event-code.module.css";

type Values = { openingBalance: string | null; openingBalanceDate: string | null; openingBalanceRemark: string | null };

export function EventOpeningBalanceModal({ eventCode, open, editable, onClose, onStage }: {
  eventCode: EventCode | null;
  open: boolean;
  editable: boolean;
  onClose: () => void;
  onStage: (values: Values) => void;
}) {
  const [balance, setBalance] = useState("");
  const [date, setDate] = useState("");
  const [remark, setRemark] = useState("");
  const [error, setError] = useState("");
  const [history, setHistory] = useState<EventOpeningBalanceHistory[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyError, setHistoryError] = useState("");

  useEffect(() => {
    if (!open || !eventCode) return;
    setBalance(eventCode.openingBalance ?? "");
    setDate(eventCode.openingBalanceDate ?? "");
    setRemark(eventCode.openingBalanceRemark ?? "");
    setError("");
    setHistoryPage(1);
    setHistory([]);
    setHistoryTotal(0);
    setHistoryError("");
  }, [open, eventCode?.id]);

  useEffect(() => {
    if (!open || !eventCode || eventCode.isDraft) return;
    let active = true;
    getEventOpeningBalanceHistory(eventCode.id, historyPage).then(result => {
      if (!active) return;
      setHistory(result.items);
      setHistoryTotal(result.total);
      setHistoryError("");
    }).catch(cause => { if (active) setHistoryError(cause instanceof Error ? cause.message : "Unable to load opening balance history."); });
    return () => { active = false; };
  }, [open, eventCode?.id, eventCode?.isDraft, historyPage]);

  if (!eventCode) return null;
  const canEdit = editable && (eventCode.isDraft || eventCode.openingBalanceEditable);

  function stage() {
    if (!eventCode) return;
    const nextBalance = balance.trim() || null;
    const nextDate = date || null;
    const nextRemark = remark.trim() || null;
    if ((nextBalance == null) !== (nextDate == null)) { setError("Opening Balance dan tanggalnya harus diisi bersama."); return; }
    if (nextBalance != null && !/^-?\d{1,17}(?:\.\d{1,2})?$/.test(nextBalance)) { setError("Nominal harus maksimal 17 digit dan 2 desimal."); return; }
    if (nextBalance != null && !nextRemark) { setError("Remark wajib untuk konfigurasi Opening Balance."); return; }
    if (eventCode.openingBalance != null && nextBalance == null && !nextRemark) { setError("Remark wajib saat menghapus konfigurasi saldo awal."); return; }
    if (nextRemark && nextRemark.length > 1000) { setError("Remark maksimal 1000 karakter."); return; }
    onStage({ openingBalance: nextBalance, openingBalanceDate: nextDate, openingBalanceRemark: nextRemark });
    onClose();
  }

  return <Modal open={open} onClose={onClose} title={`Opening Balance · ${eventCode.code} ${eventCode.eventName}`}
    description="Saldo dana pada awal tanggal yang dipilih, sebelum mutasi pada tanggal tersebut. Simpan melalui Execute Event Codes.">
    <div className={styles.openingModalBody}>
      {error ? <div className="ui-alert ui-alert-error">{error}</div> : null}
      <div className={styles.openingFields}>
        <label><span>Opening Balance (IDR)</span><MoneyInput value={balance} onValueChange={setBalance} disabled={!canEdit} placeholder="0 atau -500000" aria-label="Event Opening Balance" /></label>
        <label><span>Opening Balance Date</span><input type="date" value={date} onChange={event => setDate(event.target.value)} disabled={!canEdit} aria-label="Event Opening Balance Date" /></label>
        <label className={styles.openingRemark}><span>Opening Balance Remark</span><textarea value={remark} onChange={event => setRemark(event.target.value)} disabled={!canEdit} maxLength={1000} rows={3} placeholder="Sumber dan alasan saldo awal" aria-label="Event Opening Balance Remark" /></label>
      </div>
      <p className={styles.openingNote}>{eventCode.openingBalanceLockedAt
        ? `Locked ${formatDateTime(eventCode.openingBalanceLockedAt)}. Perubahan memerlukan proses khusus yang diaudit.`
        : eventCode.openingBalance == null ? "Not configured. Transaksi historis tidak otomatis dijadikan saldo awal." : "Backend menolak perubahan jika transaksi finalized sudah ada pada atau setelah tanggal saldo awal."}</p>
      {eventCode.openingBalanceUpdatedAt ? <p className={styles.openingNote}>Last changed by {eventCode.openingBalanceUpdatedBy?.fullName ?? "Unknown"} · {formatDateTime(eventCode.openingBalanceUpdatedAt)}</p> : null}
      {!eventCode.isDraft ? <div className={styles.openingAudit}>
        <strong>Audit history</strong>
        {historyError ? <div className="ui-alert ui-alert-error">{historyError}</div> : null}
        {history.length === 0 ? <p>No saved balance changes.</p> : history.map(item => <div key={item.id}>
          <strong>{item.afterBalance == null ? "Not configured" : `Rp ${formatMoneyInput(item.afterBalance)}`}</strong>
          <span>{item.afterDate ?? "—"} · {item.changedBy.fullName} · {formatDateTime(item.changedAt)}</span>
          <small>{item.afterRemark ?? "—"} (before: {item.beforeBalance == null ? "not configured" : `Rp ${formatMoneyInput(item.beforeBalance)}`} · {item.beforeDate ?? "—"})</small>
        </div>)}
        {historyTotal > 50 ? <div className={styles.openingActions}>
          <Button type="button" variant="outline" size="sm" disabled={historyPage === 1} onClick={() => setHistoryPage(page => page - 1)}>Previous</Button>
          <span>{historyPage} / {Math.ceil(historyTotal / 50)}</span>
          <Button type="button" variant="outline" size="sm" disabled={historyPage * 50 >= historyTotal} onClick={() => setHistoryPage(page => page + 1)}>Next</Button>
        </div> : null}
      </div> : null}
      <div className={styles.openingActions}>
        <Button type="button" variant="outline" onClick={onClose}>Close</Button>
        {canEdit ? <Button type="button" onClick={stage}>Stage Opening Balance</Button> : null}
      </div>
    </div>
  </Modal>;
}
