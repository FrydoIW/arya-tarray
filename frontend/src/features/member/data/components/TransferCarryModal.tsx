"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { Select } from "@/components/ui/Select";
import { formatMoney } from "@/lib/format";
import { centsToMoney, createIdempotencyKey, dependencyConflictHint, destinationUnitRequirement, moneyToCents,
  subscriptionLabel, transferEstimate, validateTransferAmount } from "../program-allocation.utils";
import type { CarrySummarySource, CarryTransferInput, SponsorshipSubscription, SubscriptionChildOption } from "../types";
import styles from "../styles/program-allocation.module.css";

type Bucket = "STANDARD" | "CAMPAIGN" | "ITEM_SALE" | "TIME_BASED";
type Leaf = { value: string; label: string; group?: string; disabled?: boolean };
type ItemProduct = { id: string; childCode: string; childName: string; eventCodeId: string; eventCode: string; eventName: string;
  unitPrice: string; stockOnHand: number; standaloneItem: boolean };

type Props = {
  open: boolean;
  sources: CarrySummarySource[];
  destinations: SponsorshipSubscription[];
  campaigns?: Array<{ campaignId: string; campaignName: string; code: string; eventName: string; childCode?: string | null; childName?: string | null }>;
  standards?: Array<{ id: string; code: string; eventName: string }>;
  itemSales?: Array<{ id: string; code: string; eventName: string }>;
  products?: ItemProduct[];
  childOptions?: SubscriptionChildOption[];
  prefill?: { source: CarrySummarySource; destinationId?: string; bucket?: Bucket } | null;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSourceChange: () => void;
  onSubmit: (source: CarrySummarySource, input: CarryTransferInput) => Promise<boolean>;
  onBuy?: (source: CarrySummarySource, input: { itemId: string; quantity: number; reason: string; idempotencyKey: string }) => Promise<boolean>;
};

function sourceValue(source: CarrySummarySource) {
  return `${source.sourceType}:${source.sourceSubscriptionId ?? source.sourceCampaignId ?? source.sourceItemSaleFundId ?? source.sourceFlexibleWalletId}`;
}

function bucketOf(value: string): Bucket | "" {
  if (value.startsWith("campaign:")) return "CAMPAIGN";
  if (value.startsWith("standard-")) return "STANDARD";
  if (value.startsWith("item-sale")) return "ITEM_SALE";
  return value ? "TIME_BASED" : "";
}

const BUCKETS: Array<{ value: Bucket; label: string }> = [
  { value: "STANDARD", label: "STANDARD" },
  { value: "CAMPAIGN", label: "CAMPAIGN" },
  { value: "ITEM_SALE", label: "ITEM SALE" },
  { value: "TIME_BASED", label: "TIME BASED" }
];

export function TransferCarryModal({ open, sources, destinations, campaigns = [], standards = [], itemSales = [], products = [], childOptions = [], prefill = null, busy, error, onClose, onSourceChange, onSubmit, onBuy }: Props) {
  const [sourceId, setSourceId] = useState("");
  const [bucket, setBucket] = useState<Bucket | "">("");
  const [destinationId, setDestinationId] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const commandRef = useRef<{ key: string; payload: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    const initial = prefill?.source ?? (sources.length === 1 ? sources[0] : null);
    setSourceId(initial ? sourceValue(initial) : "");
    setBucket(prefill?.destinationId ? bucketOf(prefill.destinationId) : prefill?.bucket ?? "");
    setDestinationId(prefill?.destinationId ?? "");
    setQuantity(1);
    setAmount(initial?.balance ?? "");
    setReason("");
    commandRef.current = null;
  }, [open, sources, prefill]);

  const source = useMemo(() => sources.find(item => sourceValue(item) === sourceId) ?? null, [sourceId, sources]);
  const availableDestinations = source?.sourceType === "TIME_BASED"
    ? destinations.filter(item => item.subscriptionId !== source.sourceSubscriptionId) : destinations;
  const availableCampaigns = source?.sourceType === "CAMPAIGN"
    ? campaigns.filter(item => item.campaignId !== source.sourceCampaignId) : campaigns;
  const sameWalletEventId = source?.sourceFlexibleWalletId ? source.code : null;

  // Leaf destinations inside the chosen bucket: children when the Event Code has them,
  // the parent only when it stands alone. Parking is event-level, so it is offered only
  // for Event Codes without children.
  const standardLeaves = useMemo(() => standards.flatMap(event => {
    const children = childOptions.filter(child => child.eventCodeId === event.id && child.activeFlag);
    const leaves: Leaf[] = children.length
      ? children.map(child => ({ value: `standard-donation:${event.id}:${child.eventCodeChildId}`,
        label: `Donasikan saldo · ${event.code} · ${child.childName}`, group: "Donasikan saldo" }))
      : [{ value: `standard-donation:${event.id}`, label: `Donasikan saldo · ${event.code} · ${event.eventName}`, group: "Donasikan saldo" }];
    // Parking is an event-level wallet operation, offered for every Event Code in its
    // own group so donation leaves stay child-granular.
    if (event.code !== sameWalletEventId)
      leaves.push({ value: `standard-wallet:${event.id}`, label: `Parkir saldo · ${event.code} · ${event.eventName}`,
        group: "Parkir saldo event (belum donasi)" });
    return leaves;
  }), [standards, childOptions, sameWalletEventId]);
  const campaignLeaves = useMemo(() => availableCampaigns.map(item => ({ value: `campaign:${item.campaignId}`,
    label: `${item.code} · ${item.eventName}${item.childName ? ` · ${item.childName}` : ""} — ${item.campaignName}` } as Leaf)), [availableCampaigns]);
  const itemLeaves = useMemo((): Leaf[] => {
    const buy: Leaf[] = products
      .filter(item => !(source?.sourceFlexibleWalletId && source.sourceType === "ITEM_SALE" && item.eventCode === source.code))
      .map(item => ({ value: `item-sale-buy:${item.id}`,
        label: `Beli · ${item.eventCode} · ${item.childName}${item.stockOnHand < 1 ? " (stok habis)" : ""}`,
        group: "Beli (satu langkah)", disabled: item.stockOnHand < 1 }));
    const park = itemSales.filter(event => event.code !== sameWalletEventId)
      .map(event => ({ value: `item-sale:${event.id}`, label: `Parkir credit · ${event.code} · ${event.eventName}`,
        group: "Parkir credit event (belum belanja)" }));
    return [...buy, ...park];
  }, [products, itemSales, source, sameWalletEventId]);
  const timeLeaves = useMemo(() => availableDestinations.map(item => ({ value: item.subscriptionId,
    label: `${item.event.code} · ${item.event.eventName}${item.eventCodeChild ? ` · ${item.eventCodeChild.childName}` : ""} — ${subscriptionLabel(item)}` } as Leaf)), [availableDestinations]);
  const leaves = bucket === "STANDARD" ? standardLeaves : bucket === "CAMPAIGN" ? campaignLeaves
    : bucket === "ITEM_SALE" ? itemLeaves : bucket === "TIME_BASED" ? timeLeaves : [];

  const destination = bucket === "TIME_BASED" ? availableDestinations.find(item => item.subscriptionId === destinationId) ?? null : null;
  const campaign = bucket === "CAMPAIGN" ? availableCampaigns.find(item => `campaign:${item.campaignId}` === destinationId) ?? null : null;
  const standard = bucket === "STANDARD" && destinationId.startsWith("standard-wallet:")
    ? standards.find(item => `standard-wallet:${item.id}` === destinationId) ?? null : null;
  const donationParts = bucket === "STANDARD" && destinationId.startsWith("standard-donation:") ? destinationId.split(":") : null;
  const standardDonation = donationParts ? standards.find(item => item.id === donationParts[1]) ?? null : null;
  const donationChild = donationParts && donationParts[2]
    ? childOptions.find(child => child.eventCodeChildId === donationParts[2]) ?? null : null;
  const product = bucket === "ITEM_SALE" && destinationId.startsWith("item-sale-buy:")
    ? products.find(item => `item-sale-buy:${item.id}` === destinationId) ?? null : null;
  const itemSalePark = bucket === "ITEM_SALE" && destinationId.startsWith("item-sale:")
    ? itemSales.find(item => `item-sale:${item.id}` === destinationId) ?? null : null;
  const leafSelected = Boolean(destination || campaign || standard || standardDonation || product || itemSalePark);

  const validQuantity = Number.isSafeInteger(quantity) && quantity >= 1 && (!product || quantity <= product.stockOnHand);
  const purchaseTotalCents = product ? (moneyToCents(product.unitPrice) ?? BigInt(0)) * BigInt(validQuantity ? quantity : 0) : BigInt(0);
  const effectiveAmount = product ? centsToMoney(purchaseTotalCents) : amount;
  const amountError = source ? validateTransferAmount(effectiveAmount, source.balance) : "Pilih sumber carry terlebih dahulu.";
  const quantityError = product && !validQuantity ? `Quantity harus 1..${product.stockOnHand}.` : null;
  const reasonError = reason.trim().length < 3 ? "Reason wajib diisi (minimal 3 karakter)." : null;
  const bucketError = source && !bucket ? "Pilih penampungan tujuan terlebih dahulu." : null;
  const destinationError = bucket && !leafSelected ? "Pilih alokasi dalam penampungan ini." : null;
  const emptyBucketError = bucket && !leaves.length ? "Belum ada alokasi tersedia di penampungan ini untuk sumber ini." : null;
  const unitRequirement = destination?.timeRule
    ? destinationUnitRequirement(effectiveAmount, destination.carryBalance, destination.timeRule.unitAmount) : null;
  const unitError = unitRequirement ? `Kurang ${formatMoney(unitRequirement)} untuk mencapai 1 unit di tujuan.` : null;
  const invalid = Boolean(!source || bucketError || destinationError || emptyBucketError || amountError || quantityError || reasonError || unitError || (product && !onBuy));
  const estimate = destination?.timeRule
    ? transferEstimate({ amount: effectiveAmount, destinationCarry: destination.carryBalance, unitAmount: destination.timeRule.unitAmount, durationMonths: destination.timeRule.durationMonths }) : null;
  const hint = error ? dependencyConflictHint(error) : null;

  function changeSource(nextId: string) {
    const next = sources.find(item => sourceValue(item) === nextId) ?? null;
    setSourceId(nextId); setBucket(""); setDestinationId(""); setQuantity(1); setAmount(next?.balance ?? ""); setReason(""); commandRef.current = null;
    onSourceChange();
  }
  function changeBucket(next: Bucket | "") {
    setBucket(next); setDestinationId(""); setQuantity(1); commandRef.current = null;
  }

  async function submit() {
    if (busy || invalid || !source || !leafSelected) return;
    const cents = moneyToCents(effectiveAmount);
    if (cents === null) return;
    const normalized = centsToMoney(cents);
    const payload = JSON.stringify({ kind: product ? "BUY" : "TRANSFER", sourceType: source.sourceType,
      sourceSubscriptionId: source.sourceSubscriptionId, sourceCampaignId: source.sourceCampaignId,
      sourceItemSaleFundId: source.sourceItemSaleFundId, sourceFlexibleWalletId: source.sourceFlexibleWalletId,
      bucket, destinationId, quantity: product ? quantity : undefined, amount: normalized, reason: reason.trim() });
    if (!commandRef.current || commandRef.current.payload !== payload)
      commandRef.current = { key: createIdempotencyKey(), payload };
    if (product) {
      await onBuy?.(source, { itemId: product.id, quantity, reason: reason.trim(), idempotencyKey: commandRef.current.key });
      return;
    }
    await onSubmit(source, { ...(destination ? { destinationSubscriptionId: destination.subscriptionId }
      : standard ? { destinationStandardWalletEventId: standard.id }
        : standardDonation ? { destinationStandardEventId: standardDonation.id,
          destinationStandardChildId: donationChild?.eventCodeChildId }
        : itemSalePark ? { destinationItemSaleEventId: itemSalePark.id } : { destinationCampaignId: campaign!.campaignId }),
      amount: normalized, reason: reason.trim(), idempotencyKey: commandRef.current.key });
  }

  return <Modal open={open} title="Alokasikan Carry" description="Pilih sumber carry, penampungan tujuan, lalu alokasi spesifik di dalamnya. Provenance sumber tetap tersimpan di ledger audit."
    onClose={() => !busy && onClose()}>
    <form className={styles.modalBody} onSubmit={event => { event.preventDefault(); void submit(); }}>
      <label className={styles.field}>Sumber Carry
        <Select value={sourceId} disabled={busy || sources.length === 1} onChange={event => changeSource(event.target.value)} aria-label="Carry source">
          <option value="">{sources.length ? "Pilih sumber carry…" : "Belum ada carry tersedia"}</option>
          {sources.map(item => <option key={sourceValue(item)} value={sourceValue(item)}>
            {item.sourceType.replace("_", " ")} · {item.code} · {item.name} — {formatMoney(item.balance)}
          </option>)}
        </Select>
        {sources.length > 1 ? <small className={styles.helper}>Pilih sumber secara eksplisit agar provenance transfer tetap jelas.</small> : null}
      </label>
      {source ? <div className={styles.sourceBox}>
        <span>{source.sourceType.replace("_", " ")}{source.activeFlag ? "" : " · sumber historis"}</span>
        <strong>{source.code} · {source.name}</strong><small>{source.detail ?? "Tanpa referensi"}</small>
        <b>Saldo tersedia <span className={styles.money}>{formatMoney(source.balance)}</span></b>
      </div> : null}
      {error ? <div className="ui-alert ui-alert-error" role="alert">{error}{hint ? <small className={styles.hint}>{hint}</small> : null}</div> : null}
      <label className={styles.field}>Penampungan tujuan
        <Select value={bucket} disabled={busy || !source} onChange={event => changeBucket(event.target.value as Bucket | "")} aria-label="Destination bucket">
          <option value="">Pilih penampungan…</option>
          {BUCKETS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
        </Select>
        <small className={styles.helper}>Empat penampungan: STANDARD, CAMPAIGN, ITEM SALE, TIME BASED. Alokasi spesifik dipilih di dalam penampungan.</small>
        {source && bucketError ? <small className={styles.fieldError}>{bucketError}</small> : null}
      </label>
      {bucket ? <label className={styles.field}>Alokasikan ke
        <Select value={destinationId} disabled={busy || !source || !leaves.length} onChange={event => { setDestinationId(event.target.value); setQuantity(1); commandRef.current = null; }} aria-label="Destination leaf">
          <option value="">Pilih alokasi…</option>
          {leaves.filter(item => !item.group).map(item => <option key={item.value} value={item.value} disabled={item.disabled}>{item.label}</option>)}
          {[...new Set(leaves.map(item => item.group).filter(Boolean))].map(group => <optgroup key={group} label={group}>
            {leaves.filter(item => item.group === group).map(item => <option key={item.value} value={item.value} disabled={item.disabled}>{item.label}</option>)}
          </optgroup>)}
        </Select>
        {destinationError ? <small className={styles.fieldError}>{destinationError}</small> : null}
        {emptyBucketError ? <small className={styles.fieldError}>{emptyBucketError}</small> : null}
      </label> : null}
      {product ? <label className={styles.field}>Quantity
        <input type="number" min={1} max={product.stockOnHand} value={quantity} disabled={busy}
          onChange={event => setQuantity(Number(event.target.value))} aria-label="Purchase quantity" />
        {quantityError ? <small className={styles.fieldError}>{quantityError}</small> : null}
      </label> : null}
      <label className={styles.field}>{product ? "Dana dipakai" : "Jumlah Transfer"}
        <MoneyInput value={effectiveAmount} disabled={busy || !source || Boolean(product)} onValueChange={setAmount} aria-label="Transfer amount" />
        <small className={styles.helper}>{product ? "Otomatis harga × quantity; sumber carry harus mencukupi." : "Default seluruh carry sumber. Partial diperbolehkan."}</small>
        {source && amountError ? <small className={styles.fieldError}>{amountError}</small> : null}
      </label>
      {destination ? <div className={styles.ruleBox}>
        <span>Destination Current Rule</span><strong>{destination.timeRule ? `${formatMoney(destination.timeRule.unitAmount)} / ${destination.timeRule.durationMonths} bln` : "Tidak ada rule aktif"}</strong>
        <small>Destination carry saat ini {formatMoney(destination.carryBalance)}</small>{unitError ? <small className={styles.fieldError}>{unitError}</small> : null}
      </div> : null}
      {campaign ? <div className={styles.ruleBox}><span>Campaign tujuan</span><strong>{campaign.code} · {campaign.eventName}</strong><small>{campaign.campaignName} menerima alokasi carry tanpa membuat BankTransaction.</small></div> : null}
      {estimate ? <div className={styles.previewBox}>
        <span>Estimated Result <small>perkiraan — backend tetap otoritatif</small></span>
        <div className={styles.previewRow}><span>Generated coverage</span><b>{estimate.months > 0 ? `${estimate.units} unit · ${estimate.months} bln` : "Belum cukup untuk 1 unit"}</b></div>
        <div className={styles.previewRow}><span>Amount applied</span><b className={styles.money}>{formatMoney(estimate.amountApplied)}</b></div>
        <div className={styles.previewRow}><span>Remaining destination carry</span><b className={styles.money}>{formatMoney(estimate.remainingCarry)}</b></div>
      </div> : null}
      {standard && source ? <div className={styles.ruleBox}><strong>Saldo STANDARD · {standard.code} · {standard.eventName}</strong>
        <small>Remaining source wallet {formatMoney(centsToMoney((moneyToCents(source.balance) ?? BigInt(0)) - (moneyToCents(effectiveAmount) ?? BigInt(0))))}</small>
        <p>Disimpan sebagai saldo yang bisa dipindah lagi. Belum dihitung sebagai donasi.</p></div> : null}
      {standardDonation ? <div className={styles.ruleBox}><strong>Donasi STANDARD · {standardDonation.code} · {donationChild ? donationChild.childName : standardDonation.eventName}</strong>
        <p>Saldo yang dialokasikan menjadi donasi{donationChild ? ` untuk Child ${donationChild.childCode}` : ""} dan tidak bisa ditransfer lagi.</p></div> : null}
      {product ? <div className={styles.ruleBox}><strong>Beli · {product.eventCode} · {product.childName}</strong>
        <small>Harga {formatMoney(product.unitPrice)} / unit · Stok {product.stockOnHand}</small>
        <p>Total {formatMoney(centsToMoney(purchaseTotalCents))} dipotong dari carry sumber dalam satu langkah; stok berkurang dan tidak ada BankTransaction baru.</p></div> : null}
      {itemSalePark ? <div className={styles.ruleBox}><strong>Credit ITEM SALE · {itemSalePark.code} · {itemSalePark.eventName}</strong>
        <p>Disimpan sebagai saldo belanja yang bisa dipakai membeli barang nanti. Belum menjadi pembelian.</p></div> : null}
      <label className={styles.field}>Consent reference / reason
        <textarea required minLength={3} maxLength={1000} rows={3} value={reason} disabled={busy || !source} onChange={event => setReason(event.target.value)} placeholder="Alasan transfer carry…" />
        {source && reasonError ? <small className={styles.fieldError}>{reasonError}</small> : null}
      </label>
      <ul className={styles.warningBox}><li>This moves only unused carry.</li><li>Existing coverage is not changed.</li><li>Original donation and Final Event remain unchanged.</li></ul>
      <div className={styles.footer}><Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy || invalid}>{busy ? "Memproses…" : product ? "Beli dari carry" : "Alokasikan Carry"}</Button></div>
    </form>
  </Modal>;
}
