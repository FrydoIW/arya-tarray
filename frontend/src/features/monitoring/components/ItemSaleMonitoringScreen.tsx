"use client";

import { useEffect, useState } from "react";
import { CircleDollarSign, Package, ShoppingBag, WalletCards } from "lucide-react";
import { MetricCard } from "@/components/ui/MetricCard";
import { formatMoney } from "@/lib/format";
import { getWorkspaceCache, readWorkspace, workspaceCacheKey } from "@/lib/workspace-cache";
import { getItemSaleMonitoring } from "../api/monitoring.api";
import type { ItemSaleMonitoringWorkspace } from "../types";
import styles from "./ItemSaleMonitoring.module.css";

const WORKSPACE_KEY = workspaceCacheKey("monitoring/item-sale/workspace", {});

function moneyOrZero(value: string) {
  return formatMoney(value || "0");
}

function amountClass(value: string, kind: "in" | "park" | "stock") {
  if (!value || value === "0.00" || value === "0") return "is-zero";
  return kind === "park" ? "is-park" : kind === "stock" ? "is-stock" : undefined;
}

export function ItemSaleMonitoringScreen() {
  const [data, setData] = useState<ItemSaleMonitoringWorkspace | null>(() => getWorkspaceCache<ItemSaleMonitoringWorkspace>(WORKSPACE_KEY)?.value ?? null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const read = readWorkspace(WORKSPACE_KEY, signal => getItemSaleMonitoring(signal));
    if (read.cached) setData(read.cached);
    (read.promise ?? Promise.resolve(read.cached!)).then(value => { if (!controller.signal.aborted) setData(value); })
      .catch(caught => { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Gagal memuat Item Sale Monitoring."); })
      .finally(read.release);
    return () => controller.abort();
  }, []);

  return <main className={styles.page}>
    <header className={styles.pageHead}>
      <div className={styles.titleBlock}>
        <span className={styles.eyebrow}>MONITORING / ITEM SALE</span>
        <h1>Item Sale Monitoring</h1>
        <p>Stok, penjualan confirmed, dan saldo belanja Item Sale ditampilkan terpisah dari donasi.</p>
      </div>
    </header>
    {error ? <div className="ui-alert ui-alert-error" role="alert">{error}</div> : null}
    {data ? <>
      <section className={styles.metrics} aria-label="Item Sale summary">
        <MetricCard label="Produk" value={data.summary.productCount} detail="ITEM SALE" icon={<Package size={19} />} tone="blue" />
        <MetricCard label="Stok" value={data.summary.stockOnHand} detail="On hand" icon={<ShoppingBag size={19} />} tone="blue" />
        <MetricCard label="Terjual" value={data.summary.soldQuantity} detail="Confirmed" icon={<ShoppingBag size={19} />} tone="green" />
        <MetricCard label="Penjualan" value={formatMoney(data.summary.salesAmount)} detail="Confirmed" icon={<CircleDollarSign size={19} />} tone="green" />
        <MetricCard label="Saldo Belanja" value={formatMoney(data.summary.shoppingCredit)} detail="Parkir + sisa dana" icon={<WalletCards size={19} />} tone="gold" />
      </section>
      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <h2>Produk Item Sale</h2>
          <p>Harga dan stok mengikuti konfigurasi produk. Saldo belanja tetap di level event.</p>
        </div>
        {data.events.length ? <div className={styles.table}>
          <div className={`${styles.line} ${styles.legend}`} aria-hidden="true">
            <span>Produk</span><span>Harga</span><span>Stok</span><span>Terjual</span><span>Penjualan</span><span>Saldo Belanja</span>
          </div>
          {data.events.map(event => <div key={event.eventCodeId}>
            <div className={`${styles.line} ${styles.event}`}>
              <span className={styles.identity}><b className={styles.code}>{event.code}</b><strong>{event.eventName}</strong><small>{event.activeFlag ? "Aktif" : "Nonaktif"}</small></span>
              <em className="is-zero">—</em>
              <em className={amountClass(String(event.stockOnHand), "stock")}>{event.stockOnHand}</em>
              <em className={amountClass(String(event.soldQuantity), "in")}>{event.soldQuantity}</em>
              <em className={amountClass(event.salesAmount, "in")}>{moneyOrZero(event.salesAmount)}</em>
              <em className={amountClass(event.shoppingCredit, "park")}>{moneyOrZero(event.shoppingCredit)}</em>
            </div>
            {event.products.map(product => <div className={`${styles.line} ${styles.child}`} key={product.eventCodeChildId}>
              <span className={styles.identity}><b className={styles.code}>{product.childCode}</b><strong>{product.childName}</strong><small>{product.activeFlag ? "Aktif" : "Nonaktif"}</small></span>
              <em className={amountClass(product.unitPrice, "in")}>{moneyOrZero(product.unitPrice)}</em>
              <em className={amountClass(String(product.stockOnHand), "stock")}>{product.stockOnHand}</em>
              <em className={amountClass(String(product.soldQuantity), "in")}>{product.soldQuantity}</em>
              <em className={amountClass(product.salesAmount, "in")}>{moneyOrZero(product.salesAmount)}</em>
              <em className="is-zero">—</em>
            </div>)}
          </div>)}
        </div> : <p className={styles.empty}>Belum ada Event Code ITEM SALE.</p>}
      </section>
    </> : !error ? <section className={styles.loading} role="status">Loading Item Sale Monitoring…</section> : null}
  </main>;
}
