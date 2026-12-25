"use client";

import { useEffect, useState } from "react";
import { CircleDollarSign, Landmark, WalletCards } from "lucide-react";
import { MetricCard } from "@/components/ui/MetricCard";
import { formatMoney } from "@/lib/format";
import { getWorkspaceCache, readWorkspace, workspaceCacheKey } from "@/lib/workspace-cache";
import { getStandardMonitoring } from "../api/monitoring.api";
import type { StandardMonitoringWorkspace } from "../types";
import styles from "./StandardMonitoring.module.css";

const WORKSPACE_KEY = workspaceCacheKey("monitoring/standard/workspace", {});

function moneyOrZero(value: string) {
  return formatMoney(value || "0");
}

function amountClass(value: string, kind: "in" | "out" | "park") {
  if (!value || value === "0.00") return "is-zero";
  return kind === "out" ? "is-out" : kind === "park" ? "is-park" : undefined;
}

export function StandardMonitoringScreen() {
  const [data, setData] = useState<StandardMonitoringWorkspace | null>(() => getWorkspaceCache<StandardMonitoringWorkspace>(WORKSPACE_KEY)?.value ?? null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const read = readWorkspace(WORKSPACE_KEY, signal => getStandardMonitoring(signal));
    if (read.cached) setData(read.cached);
    (read.promise ?? Promise.resolve(read.cached!)).then(value => { if (!controller.signal.aborted) setData(value); })
      .catch(caught => { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Gagal memuat Standard Monitoring."); })
      .finally(read.release);
    return () => controller.abort();
  }, []);

  return <main className={styles.page}>
    <header className={styles.pageHead}>
      <div className={styles.titleBlock}>
        <span className={styles.eyebrow}>MONITORING / STANDARD</span>
        <h1>Standard Monitoring</h1>
        <p>Donasi bank, donasi dari carry, saldo parkir, dan pengeluaran Event Code STANDARD ditampilkan terpisah.</p>
      </div>
    </header>
    {error ? <div className="ui-alert ui-alert-error" role="alert">{error}</div> : null}
    {data ? <>
      <section className={styles.metrics} aria-label="Standard summary">
        <MetricCard label="Event Code" value={data.summary.eventCount} detail="STANDARD" icon={<Landmark size={19} />} tone="blue" />
        <MetricCard label="Donasi Bank" value={formatMoney(data.summary.bankDonation)} detail="Finalized" icon={<CircleDollarSign size={19} />} tone="green" />
        <MetricCard label="Donasi Carry" value={formatMoney(data.summary.carryDonation)} detail="Alokasi internal" icon={<WalletCards size={19} />} tone="gold" />
        <MetricCard label="Saldo Parkir" value={formatMoney(data.summary.parkedWallet)} detail="Belum didonasikan" icon={<WalletCards size={19} />} tone="blue" />
        <MetricCard label="Pengeluaran" value={formatMoney(data.summary.expense)} detail="Debit assigned" icon={<CircleDollarSign size={19} />} tone="gold" />
      </section>
      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <h2>STANDARD Event Code</h2>
          <p>Child ditampilkan jika Event Code punya child. Parkir tetap di level event.</p>
        </div>
        {data.events.length ? <div className={styles.table}>
          <div className={`${styles.line} ${styles.legend}`} aria-hidden="true">
            <span>Event</span><span>Donasi Bank</span><span>Donasi Carry</span><span>Parkir</span><span>Pengeluaran</span>
          </div>
          {data.events.map(event => <div key={event.eventCodeId}>
            <div className={`${styles.line} ${styles.event}`}>
              <span className={styles.identity}><b className={styles.code}>{event.code}</b><strong>{event.eventName}</strong><small>{event.activeFlag ? "Aktif" : "Nonaktif"}</small></span>
              <em className={amountClass(event.bankDonation, "in")}>{moneyOrZero(event.bankDonation)}</em>
              <em className={amountClass(event.carryDonation, "in")}>{moneyOrZero(event.carryDonation)}</em>
              <em className={amountClass(event.parkedWallet, "park")}>{moneyOrZero(event.parkedWallet)}</em>
              <em className={amountClass(event.expense, "out")}>{moneyOrZero(event.expense)}</em>
            </div>
            {event.children.map(child => <div className={`${styles.line} ${styles.child}`} key={child.eventCodeChildId}>
              <span className={styles.identity}><b className={styles.code}>{child.childCode}</b><strong>{child.childName}</strong><small>{child.activeFlag ? "Aktif" : "Nonaktif"}</small></span>
              <em className={amountClass(child.bankDonation, "in")}>{moneyOrZero(child.bankDonation)}</em>
              <em className={amountClass(child.carryDonation, "in")}>{moneyOrZero(child.carryDonation)}</em>
              <em className="is-zero">—</em>
              <em className={amountClass(child.expense, "out")}>{moneyOrZero(child.expense)}</em>
            </div>)}
          </div>)}
        </div> : <p className={styles.empty}>Belum ada Event Code STANDARD.</p>}
      </section>
    </> : !error ? <section className={styles.loading} role="status">Loading Standard Monitoring…</section> : null}
  </main>;
}
