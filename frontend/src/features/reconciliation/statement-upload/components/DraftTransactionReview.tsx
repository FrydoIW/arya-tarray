"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, ChevronDown, CircleMinus, RotateCw, Search, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { CollapsibleSection } from "@/components/ui/CollapsibleSection";
import { DataTable, type DataTableColumn } from "@/components/ui/DataTable";
import { SearchInput } from "@/components/ui/SearchInput";
import { Select } from "@/components/ui/Select";
import { formatDate, formatMoney } from "@/lib/format";
import { paymentOnlyTimePreview } from "@/lib/time-based-preview";
import type {
  DraftRowStatus,
  DraftRowStatusFilter,
  DraftTransaction,
  CampaignOption,
  EventCodeChildOption,
  EventCodeOption
} from "../types";
import {
  childrenOfParent,
  eligibleCampaignsForOwner,
  formatStatementMoney,
  getDraftRowStatus,
  getDraftRowStatusLabel,
  getEventCode,
  getEventCodeLabel,
  itemSaleTotal,
  requiresEventClassification
} from "../utils/statement-upload.utils";
import styles from "../styles/statement-upload.module.css";
import { searchStatementDonors } from "../api/statement-upload.api";
import type { DonorOption } from "../types";

type Props = {
  rows: DraftTransaction[];
  eventCodes: EventCodeOption[];
  eventCodeChildren: EventCodeChildOption[];
  campaigns: CampaignOption[];
  search: string;
  statusFilter: DraftRowStatusFilter;
  eventCodeFilter: string;
  page: number;
  pageSize: number;
  loading: boolean;
  disabled: boolean;
  selectedStatementId: string | null;
  onSearchChange: (value: string) => void;
  onStatusFilterChange: (value: DraftRowStatusFilter) => void;
  onEventCodeFilterChange: (value: string) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onReload: () => void;
  onFinalEventChange: (transactionId: string, eventCodeId: string | null, eventCodeChildId?: string | null, eventCampaignId?: string | null) => void;
  onRemarkChange: (transactionId: string, remark: string | null) => void;
  onSenderNameChange: (transactionId: string, senderName: string | null) => Promise<boolean> | void;
  onDonorChange: (transactionId: string, memberId: string | null) => Promise<boolean> | void;
  onItemSaleQuantityChange: (transactionId: string, quantity: number | null) => Promise<boolean> | void;
};

function childLabel(child: EventCodeChildOption | null) {
  return child ? `${child.childCode} - ${child.childName}` : null;
}

function RowStatus({ status }: { status: DraftRowStatus }) {
  const icon = status === "NEEDS_REVIEW"
    ? <TriangleAlert size={12} />
    : status === "NOT_APPLICABLE"
      ? <CircleMinus size={12} />
      : <CheckCircle2 size={12} />;

  return <span className={`${styles.rowStatus} ${styles[`row${status}`]}`}>{icon}{getDraftRowStatusLabel(status)}</span>;
}

function RemarkCell({ row, disabled, onCommit }: { row: DraftTransaction; disabled: boolean; onCommit: (remark: string | null) => void }) {
  const [value, setValue] = useState(row.remark ?? "");
  useEffect(() => { setValue(row.remark ?? ""); }, [row.remark]);

  function commit() {
    const next = value.trim();
    if (next === (row.remark ?? "")) return;
    onCommit(next || null);
  }

  return (
    <input
      className="ui-table-input"
      value={value}
      disabled={disabled}
      maxLength={1000}
      placeholder={row.direction === "DB" ? "Expense use / purpose" : "Operator note"}
      aria-label={`Remark row ${row.rowNo}`}
      onChange={(event) => setValue(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
    />
  );
}

function SenderNameCell({ row, disabled, onSave }: { row: DraftTransaction; disabled: boolean;
  onSave: (name: string | null) => Promise<boolean> | void }) {
  const effective = row.operatorSenderName ?? row.senderName ?? "";
  const [name, setName] = useState(effective);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { setName(effective); setError(""); }, [effective]);
  if (!row.requiresClassification || row.excluded) return <span>{row.senderName || "—"}</span>;
  async function commit() {
    const value = name.replace(/\s+/g, " ").trim();
    if (value === effective) return;
    if (!value) { setError("Enter the sender name."); return; }
    setError("");
    setSaving(true);
    try {
      const ok = await onSave(value === row.senderName ? null : value);
      if (ok === false) setError("Sender name could not be saved. Leave the field to retry.");
    } catch {
      setError("Sender name could not be saved. Leave the field to retry.");
    } finally { setSaving(false); }
  }
  return <div className={styles.descriptionCell}>
    <small>Bank parsed: {row.senderName || "—"}</small>
    <input className="ui-table-input" aria-label={`Sender name row ${row.rowNo}`}
      value={name} maxLength={255} disabled={disabled || saving} placeholder="Enter sender name"
      onChange={event => { setName(event.target.value); setError(""); }}
      onBlur={() => void commit()}
      onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} />
    {saving && <small>Saving…</small>}
    {row.senderNameComplete === false && <small className={styles.noMatch}>Sender name required before Execute.</small>}
    {error && <small className={styles.noMatch}>{error}</small>}
  </div>;
}

function DonorCell({ row, disabled, onSave }: { row: DraftTransaction; disabled: boolean;
  onSave: (memberId: string | null) => Promise<boolean> | void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<DonorOption[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0, width: 260, maxHeight: 260 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  useEffect(() => {
    if (!open) return;
    function closeOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !pickerRef.current?.contains(target)) setOpen(false);
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") { setOpen(false); triggerRef.current?.focus(); }
    }
    function closeOnScroll(event: Event) {
      if (!pickerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function closeOnResize() { setOpen(false); }
    document.addEventListener("mousedown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    document.addEventListener("scroll", closeOnScroll, true);
    window.addEventListener("resize", closeOnResize);
    searchRef.current?.focus();
    return () => {
      document.removeEventListener("mousedown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
      document.removeEventListener("scroll", closeOnScroll, true);
      window.removeEventListener("resize", closeOnResize);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    const timer = setTimeout(() => {
      void searchStatementDonors(query.trim()).then(result => {
        if (active) { setOptions(result); setError(""); setLoading(false); }
      }).catch(() => { if (active) { setError("Could not search donors."); setLoading(false); } });
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [open, query]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  if (row.direction === "DB" || !row.requiresClassification || row.excluded) return <span className={styles.notApplicableText}>—</span>;
  const label = row.donor ? `${row.donor.memberCode} · ${row.donor.memberName}` : row.donorMatchAmbiguous ? "Multiple matches — select donor" : "Select donor";
  function togglePicker() {
    if (disabled || saving) return;
    if (open) { setOpen(false); return; }
    const bounds = triggerRef.current?.getBoundingClientRect();
    if (!bounds) return;
    const width = Math.min(Math.max(bounds.width, 280), window.innerWidth - 24);
    const left = Math.max(12, Math.min(bounds.left, window.innerWidth - width - 12));
    const above = window.innerHeight - bounds.bottom < 240 && bounds.top > 240;
    setPosition({ top: above ? Math.max(12, bounds.top - 268) : bounds.bottom + 5,
      left, width, maxHeight: Math.min(260, above ? bounds.top - 20 : window.innerHeight - bounds.bottom - 18) });
    setQuery("");
    setOptions([]);
    setError("");
    setOpen(true);
  }
  async function choose(memberId: string | null) {
    setSaving(true);
    setError("");
    try {
      const ok = await onSave(memberId);
      if (ok !== false) { setOpen(false); triggerRef.current?.focus(); }
    } catch { setError("Could not save donor selection."); }
    finally { setSaving(false); }
  }
  return <div className={`${styles.descriptionCell} ${styles.donorCell}`}>
    <small className={styles.donorSpacer} aria-hidden="true">&nbsp;</small>
    <button ref={triggerRef} type="button" className={styles.donorTrigger} disabled={disabled || saving}
      role="combobox" aria-label={`Donor row ${row.rowNo}`} aria-haspopup="listbox" aria-expanded={open}
      aria-controls={open ? listId : undefined} title={label} onClick={togglePicker}>
      <span className={row.donor ? "" : styles.donorPlaceholder}>{label}</span><ChevronDown size={14} aria-hidden="true" />
    </button>
    {open && createPortal(<div ref={pickerRef} className={styles.donorPicker} style={position}>
      <label className={styles.donorSearch}><Search size={15} aria-hidden="true" />
        <input ref={searchRef} aria-label={`Search donor row ${row.rowNo}`} value={query} maxLength={150}
          placeholder="Search name or code" onChange={event => setQuery(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter" && options.length === 1) void choose(options[0].id); }} />
      </label>
      <div id={listId} role="listbox" aria-label={`Donors for row ${row.rowNo}`} className={styles.donorOptions}>
        {row.donor && <button type="button" role="option" aria-selected={false} className={styles.donorOption}
          disabled={saving} onClick={() => void choose(null)}>Clear selection</button>}
        {loading ? <span className={styles.donorEmpty}>Searching...</span>
          : error ? <span className={styles.donorEmpty}>{error}</span>
          : options.length ? options.map(option => <button key={option.id} type="button" role="option"
              aria-selected={row.donor?.id === option.id} className={styles.donorOption} disabled={saving}
              onClick={() => void choose(option.id)}>{option.memberCode} · {option.memberName}</button>)
            : <span className={styles.donorEmpty}>No donors found</span>}
      </div>
    </div>, document.body)}
  </div>;
}

function ItemSaleQuantityCell({
  row,
  child,
  disabled,
  onSave
}: {
  row: DraftTransaction;
  child: EventCodeChildOption;
  disabled: boolean;
  onSave: (quantity: number) => Promise<boolean> | void;
}) {
  const serverQuantity = row.itemSaleQuantity ?? row.itemSale?.quantity ?? null;
  const [value, setValue] = useState(serverQuantity == null ? "" : String(serverQuantity));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const focused = useRef(false);
  const timer = useRef<number | null>(null);
  const inFlight = useRef(false);
  const latestSaved = useRef<number | null>(serverQuantity);
  const queued = useRef<number | null>(null);
  const attempted = useRef<number | null>(null);

  function clearTimer() {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }

  useEffect(() => {
    if (!focused.current && !error && attempted.current === null) {
      setValue(serverQuantity == null ? "" : String(serverQuantity));
      latestSaved.current = serverQuantity;
    }
  }, [serverQuantity, error]);

  useEffect(() => () => clearTimer(), []);

  function parseQuantity(raw: string) {
    if (!/^\d+$/.test(raw.trim())) return null;
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }

  async function persist(quantity: number): Promise<boolean> {
    if (quantity === latestSaved.current) return true;
    if (inFlight.current) {
      queued.current = quantity;
      return false;
    }
    inFlight.current = true;
    setSaving(true);
    setError("");
    let saved = false;
    try {
      const result = await onSave(quantity);
      saved = result !== false;
      if (saved) {
        latestSaved.current = quantity;
        attempted.current = null;
      } else setError("Quantity could not be saved. Retry.");
    } catch {
      setError("Quantity could not be saved. Retry.");
    } finally {
      inFlight.current = false;
      setSaving(false);
      const next = queued.current;
      queued.current = null;
      if (next !== null && next !== latestSaved.current) void persist(next);
    }
    return saved;
  }

  function schedule(raw: string) {
    setValue(raw);
    setError("");
    clearTimer();
    const parsed = parseQuantity(raw);
    if (parsed === null) return;
    attempted.current = parsed;
    timer.current = window.setTimeout(() => {
      timer.current = null;
      void persist(parsed);
    }, 500);
  }

  function commit() {
    clearTimer();
    const parsed = parseQuantity(value);
    if (parsed === null) {
      setError(value.trim() ? "Enter a positive whole number." : "Quantity is required.");
      return;
    }
    void persist(parsed);
  }

  function retry() {
    const parsed = parseQuantity(value);
    if (parsed !== null) void persist(parsed);
  }

  const quantity = parseQuantity(value);
  const total = quantity ? itemSaleTotal(child.itemSaleUnitPrice!, quantity) : null;

  return <div className={styles.itemSaleCell}>
    <div className={styles.itemSaleQuantityRow}>
      <span>Qty</span>
      <input
        className={`ui-table-input ${styles.itemSaleQuantityInput}`}
        type="number"
        inputMode="numeric"
        min={1}
        step={1}
        value={value}
        disabled={disabled}
        aria-label={`Item quantity row ${row.rowNo}`}
        onChange={event => schedule(event.target.value)}
        onFocus={() => { focused.current = true; }}
        onBlur={() => { focused.current = false; commit(); }}
        onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}
      />
    </div>
    <div className={styles.itemSaleDetails}>
      <span>Unit {formatMoney(child.itemSaleUnitPrice!)}</span>
      <span>Stock {child.itemSaleStockOnHand ?? 0}</span>
    </div>
    <div className={styles.itemSaleMeta}>
      <span>{total ? `Total ${formatMoney(total)}` : "Quantity required"}</span>
      {row.itemSale?.status ? <span className={styles.itemSaleStatus}>{row.itemSale.status}</span> : null}
      {saving ? <span className={styles.itemSaleSaving}>Saving…</span> : null}
    </div>
    {error ? <div className={styles.itemSaleError} role="alert"><span>{error}</span><button type="button" onClick={retry} disabled={disabled || saving}>Retry</button></div> : null}
  </div>;
}

export function DraftTransactionReview({
  rows,
  eventCodes,
  eventCodeChildren,
  campaigns,
  search,
  statusFilter,
  eventCodeFilter,
  page,
  pageSize,
  loading,
  disabled,
  selectedStatementId,
  onSearchChange,
  onStatusFilterChange,
  onEventCodeFilterChange,
  onPageChange,
  onPageSizeChange,
  onReload,
  onFinalEventChange,
  onRemarkChange
  ,onItemSaleQuantityChange, onSenderNameChange, onDonorChange
}: Props) {
  const columns = useMemo<DataTableColumn<DraftTransaction>[]>(() => [
    {
      key: "transactionDate",
      header: "Date",
      minWidth: "112px",
      sticky: "left",
      render: (row) => <span className={styles.dateCell}>{formatDate(row.transactionDate)}</span>
    },
    {
      key: "description",
      header: "Description",
      minWidth: "260px",
      render: (row) => (
        <div className={styles.descriptionCell} title={row.description}>
          <strong>{row.description}</strong>
          <small>{[row.transactionType, row.referenceNo, row.senderName].filter(Boolean).join(" · ") || "-"}</small>
          {row.runningBalance != null && <small>CSV row {row.sourceWorksheetRow} · Branch {row.branchCode} · Balance {formatStatementMoney(row.runningBalance)}</small>}
        </div>
      )
    },
    {
      key: "originalAmount",
      header: "Amount",
      minWidth: "145px",
      align: "right",
      render: (row) => (
        <span className={`${styles.amountCell} ${row.direction === "DB" ? styles.debitAmount : ""}`}>
          {row.runningBalance != null ? formatStatementMoney(row.originalAmount) : formatMoney(row.originalAmount)}
        </span>
      )
    },
    {
      key: "senderName",
      header: "Sender Name",
      minWidth: "230px",
      render: row => <SenderNameCell row={row} disabled={disabled}
        onSave={name => onSenderNameChange(row.id, name)} />
    },
    {
      key: "donor",
      header: "Donor",
      minWidth: "235px",
      render: row => <DonorCell row={row} disabled={disabled}
        onSave={memberId => onDonorChange(row.id, memberId)} />
    },
    {
      key: "suffixCode",
      header: "Suffix",
      minWidth: "82px",
      align: "center",
      render: (row) => row.direction === "DB" ? <span className={styles.notApplicableText}>—</span> : requiresEventClassification(row)
        ? <span className={styles.suffixChip}>{row.suffixCode ?? "-"}</span>
        : <span className={styles.notApplicableText}>N/A</span>
    },
    {
      key: "suggestedEventCodeId",
      header: "Suggested Event",
      minWidth: "160px",
      render: (row) => {
        if (row.direction === "DB") return <span className={styles.notApplicableText}>Manual expense</span>;
        if (!requiresEventClassification(row)) return <span className={styles.notApplicableText}>Not applicable</span>;
        const suggested = getEventCode(eventCodes, row.suggestedEventCodeId);
        return suggested
          ? <span className={styles.suggestedEvent} title={getEventCodeLabel(suggested)}>{getEventCodeLabel(suggested)}</span>
          : <span className={styles.noMatch}>No Match</span>;
      }
    },
    {
      key: "eventCodeId",
      header: "Final Event",
      minWidth: "190px",
      editable: (row) => !disabled && (requiresEventClassification(row) || row.direction === "DB"),
      getValue: (row) => row.eventCodeId ?? "",
      renderEditor: ({ row, value, onChange }) => (
        <Select
          className={styles.eventSelect}
          value={String(value ?? "")}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value || null)}
          aria-label={`Final Event row ${row.rowNo}`}
        >
          <option value="">{row.direction === "DB" ? "Unallocated expense" : "Select Event..."}</option>
          {eventCodes.map((eventCode) => (
            <option value={eventCode.id} key={eventCode.id}>{eventCode.code} - {eventCode.eventName}</option>
          ))}
        </Select>
      ),
      render: (row) => {
        if (!requiresEventClassification(row) && row.direction !== "DB") return <span className={styles.notApplicableText}>Not required</span>;
        const finalEvent = getEventCode(eventCodes, row.eventCodeId);
        const label = finalEvent ? getEventCodeLabel(finalEvent) : row.direction === "DB" ? "Unallocated expense" : "Select Event...";
        return <span className={finalEvent ? styles.finalEvent : styles.noMatch} title={finalEvent ? label : undefined}>{label}</span>;
      }
    },
    {
      key: "eventCodeChildId",
      header: "Child",
      minWidth: "170px",
      render: (row) => {
        if ((!requiresEventClassification(row) && row.direction !== "DB") || !row.eventCodeId) return <span className={styles.notApplicableText}>—</span>;
        const parentChildren = childrenOfParent(eventCodeChildren, row.eventCodeId);
        if (parentChildren.length === 0) return <span className={styles.notApplicableText}>—</span>;
        if (parentChildren.length === 1 && parentChildren[0].standaloneItem) return <span className={styles.notApplicableText}>—</span>;
        if (disabled) {
          const selected = parentChildren.find((item) => item.id === row.eventCodeChildId) ?? null;
          return selected
            ? <span className={styles.finalEvent} title={childLabel(selected) ?? undefined}>{childLabel(selected)}{!selected.activeFlag ? " (historical)" : ""}</span>
            : <span className={styles.noMatch}>{row.direction === "DB" ? "Shared event expense" : "Select Child..."}</span>;
        }
        const eligible = parentChildren.filter((item) => item.activeFlag || item.id === row.eventCodeChildId);
        return (
          <Select
            className={styles.eventSelect}
            value={row.eventCodeChildId ?? ""}
            disabled={disabled}
            onChange={(event) => onFinalEventChange(row.id, row.eventCodeId ?? null, event.target.value || null, null)}
            aria-label={`Child row ${row.rowNo}`}
          >
            <option value="">{row.direction === "DB" ? "Shared event expense" : "Select Child..."}</option>
            {eligible.map((child) => (
              <option value={child.id} key={child.id}>{child.childCode} - {child.childName}{!child.activeFlag ? " (historical)" : ""}</option>
            ))}
          </Select>
        );
      }
    },
    {
      key: "itemSaleQuantity",
      header: "Item sale",
      minWidth: "210px",
      render: (row) => {
        if (row.direction === "DB") return <span className={styles.notApplicableText}>—</span>;
        const event = getEventCode(eventCodes, row.eventCodeId);
        if (event?.eventType !== "ITEM_SALE") return <span className={styles.notApplicableText}>—</span>;
        if (!row.eventCodeChildId) return <span className={styles.noMatch}>Select Child first</span>;
        const child = eventCodeChildren.find(item => item.id === row.eventCodeChildId);
        if (!child) return <span className={styles.noMatch}>Child configuration not found</span>;
        if (!child.itemSaleUnitPrice) return <span className={styles.noMatch} title={`Item config is missing for ${child.childCode}`}>Item config missing for {child.childCode}</span>;
        return <ItemSaleQuantityCell key={row.eventCodeChildId} row={row} child={child as EventCodeChildOption} disabled={disabled}
          onSave={(quantity) => onItemSaleQuantityChange(row.id, quantity)} />;
      }
    },
    {
      key: "program",
      header: "Program / Entitlement",
      minWidth: "190px",
      render: (row) => {
        if (row.direction === "DB") return <span className={styles.notApplicableText}>—</span>;
        const event = getEventCode(eventCodes, row.eventCodeId);
        if (event?.eventType === "TIME_BASED") {
          const child = eventCodeChildren.find(item => item.id === row.eventCodeChildId);
          const rule = child
            ? child.unitAmount && child.durationMonths ? { unitAmount: child.unitAmount, durationMonths: child.durationMonths, activeFlag: child.activeFlag } : null
            : event.timeRule;
          if (!rule?.activeFlag) return <span className={styles.notApplicableText}>Rule needed</span>;
          const preview = paymentOnlyTimePreview(row.originalAmount, rule.unitAmount, rule.durationMonths);
          return preview
            ? <span className={styles.entitlementCell}>
                <small>Rule: {formatMoney(rule.unitAmount)} / {rule.durationMonths} bln</small>
                <strong>Preview: {preview.months} bln · Carry {formatMoney(preview.remainder)}</strong>
              </span>
            : <span className={styles.noMatch}>Positive principal required</span>;
        }
        if (event?.eventType !== "CAMPAIGN") return <span className={styles.notApplicableText}>—</span>;
        const hasChildren = childrenOfParent(eventCodeChildren, row.eventCodeId).length > 0;
        if (hasChildren && !row.eventCodeChildId) return <span className={styles.noMatch}>Select Child first</span>;
        const eligible = eligibleCampaignsForOwner(campaigns, row.eventCodeId ?? null, row.eventCodeChildId ?? null, row.transactionDate);
        const selected = campaigns.find(item => item.id === row.eventCampaignId && item.eventCodeId === row.eventCodeId && item.eventCodeChildId === (row.eventCodeChildId ?? null));
        if (selected && !eligible.some(item => item.id === selected.id)) eligible.push(selected);
        if (!eligible.length) return <span className={styles.noMatch}>No active Campaign for this date</span>;
        return <Select className={styles.eventSelect} value={row.eventCampaignId ?? ""} disabled={disabled} onChange={(event) => { const selected = campaigns.find(item => item.id === event.target.value); onFinalEventChange(row.id, row.eventCodeId ?? null, selected?.eventCodeChildId ?? null, event.target.value || null); }} aria-label={`Campaign row ${row.rowNo}`}>
          <option value="">Select Campaign...</option>
          {eligible.map((item) => <option key={item.id} value={item.id}>{item.campaignName}{item.eventCodeChildId ? ` · ${eventCodeChildren.find(child => child.id === item.eventCodeChildId)?.childName ?? "Child"}` : ""}{!item.activeFlag ? " (historical)" : ""}</option>)}
        </Select>;
      }
    },
    {
      key: "remark",
      header: "Remark",
      minWidth: "180px",
      render: (row) => <RemarkCell row={row} disabled={disabled} onCommit={(remark) => onRemarkChange(row.id, remark)} />
    },
    {
      key: "finalEventCode",
      header: "Event Code",
      minWidth: "96px",
      align: "center",
      render: (row) => {
        const finalEvent = getEventCode(eventCodes, row.eventCodeId);
        return finalEvent
          ? <span className={styles.suffixChip}>{finalEvent.code}</span>
          : <span className={styles.notApplicableText}>-</span>;
      }
    },
    {
      key: "baseAmount",
      header: "Base Amount",
      minWidth: "145px",
      align: "right",
      render: (row) => <span className={styles.amountCell}>{row.baseAmount == null ? "-" : formatMoney(row.baseAmount)}</span>
    },
    {
      key: "status",
      header: "Status",
      minWidth: "120px",
      sticky: "right",
      render: (row) => <RowStatus status={getDraftRowStatus(row, eventCodes, eventCodeChildren)} />
    }
  ], [disabled, eventCodes, eventCodeChildren, campaigns, onFinalEventChange, onRemarkChange, onItemSaleQuantityChange, onSenderNameChange, onDonorChange]);

  return (
    <CollapsibleSection
      className={styles.tablePanel}
      title="Draft Transaction Review"
      description="Suggested Event is read-only. Final Event is the operator classification used for reconciliation."
      summary={`${rows.length} transactions`}
      defaultExpanded={false}
      actions={<div className={styles.tableToolbar}>
          <SearchInput
            value={search}
            disabled={loading}
            placeholder="Search description or reference"
            onChange={(event) => onSearchChange(event.target.value)}
          />
          <Select
            value={statusFilter}
            disabled={loading}
            onChange={(event) => onStatusFilterChange(event.target.value as DraftRowStatusFilter)}
            aria-label="Transaction review status"
          >
            <option value="ALL">All Status</option>
            <option value="MATCHED">Matched</option>
            <option value="READY">Ready</option>
            <option value="NEEDS_REVIEW">Needs Review</option>
            <option value="NOT_APPLICABLE">Outgoing / Not Applicable</option>
          </Select>
          <Select
            value={eventCodeFilter}
            disabled={loading}
            onChange={(event) => onEventCodeFilterChange(event.target.value)}
            aria-label="Final Event Code"
          >
            <option value="ALL">All Event Codes</option>
            {eventCodes.map((eventCode) => (
              <option key={eventCode.id} value={eventCode.id}>{eventCode.code} — {eventCode.eventName}</option>
            ))}
          </Select>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={<RotateCw size={14} className={loading ? "spin" : ""} />}
            disabled={loading}
            onClick={onReload}
          >
            Reload
          </Button>
        </div>}
    >

      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.id}
        loading={loading}
        disabled={disabled}
        minWidth="1220px"
        onCellChange={(row, columnKey, value) => {
          if (columnKey === "eventCodeId") onFinalEventChange(row.id, value ? String(value) : null);
        }}
        emptyState={selectedStatementId
          ? { title: "No draft transactions", description: "Try another search or review-status filter." }
          : { title: "No draft selected", description: "Select a statement draft above to continue." }}
        pagination={{
          page,
          pageSize,
          total: rows.length,
          pageSizeOptions: [10, 25, 50],
          onPageChange,
          onPageSizeChange
        }}
      />
    </CollapsibleSection>
  );
}
