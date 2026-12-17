"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { formatDate, formatDateTime, formatCurrency } from "@/lib/format";
import type { TransactionInquiryDetail } from "../types";
import { eventLabel } from "../utils/transaction-inquiry.utils";
import styles from "../styles/transaction-inquiry.module.css";

function DetailItem({ label, value, wide = false }: { label: string; value: ReactNode; wide?: boolean }) {
  return <div className={wide ? styles.detailWide : ""}><span>{label}</span><strong>{value || "-"}</strong></div>;
}

export function TransactionDetailModal({ detail, open, canViewMemberData, canRetryItemSale, retrying, onRetry, onClose }: { detail: TransactionInquiryDetail | null; open: boolean; canViewMemberData: boolean; canRetryItemSale: boolean; retrying: boolean; onRetry: (transactionId: string) => void; onClose: () => void }) {
  if (!detail) return null;
  const transaction = detail.transaction;
  const outgoing = transaction.originalAmount.trim().startsWith("-");
  return (
    <Modal open={open} title="Transaction Detail" description="Read-only bank source, reconciliation classification, and audit history." onClose={onClose}>
      <div className={styles.modalBody}>
        <section className={styles.detailSection}>
          <h3>Statement</h3>
          <div className={styles.detailGrid}>
            <DetailItem label="Statement ID" value={detail.statement.id} wide />
            <DetailItem label="Bank Account" value={`${detail.statement.bankAccount.bankCode} - ${detail.statement.bankAccount.accountNo}`} />
            <DetailItem label="Period" value={`${formatDate(detail.statement.periodFrom)} - ${formatDate(detail.statement.periodTo)}`} />
            <DetailItem label="Status" value={detail.statement.displayStatus} />
            <DetailItem label="File Name" value={detail.statement.fileName} />
          </div>
        </section>
        <section className={styles.detailSection}>
          <h3>Member</h3>
          <div className={styles.detailGrid}>
            <DetailItem label="Canonical Member" value={transaction.member ? (
              canViewMemberData
                ? <Link className={styles.memberDetailLink} href={`/member/data/${transaction.member.memberId}`}>{transaction.member.memberCode} - {transaction.member.memberName}</Link>
                : `${transaction.member.memberCode} - ${transaction.member.memberName}`
            ) : "Belum Terhubung"} wide />
            <DetailItem label="Member Status" value={transaction.member ? transaction.member.activeFlag ? "Active" : "Inactive" : "-"} />
            <DetailItem label="Identity Status" value={transaction.memberIdentity?.verificationStatus ?? "-"} />
            <DetailItem label="Identity ID" value={transaction.memberIdentity?.id ?? "-"} />
            <DetailItem label="Account / Sender Evidence" value={transaction.memberIdentity?.accountName ?? transaction.senderName ?? "-"} />
          </div>
        </section>
        <section className={styles.detailSection}>
          <h3>Bank Transaction</h3>
          <div className={styles.detailGrid}>
            <DetailItem label="Date" value={formatDate(transaction.transactionDate)} />
            <DetailItem label="Transaction Type" value={transaction.transactionType} />
            <DetailItem label="Reference No." value={transaction.referenceNo} />
            <DetailItem label="Sender" value={transaction.senderName} />
            <DetailItem label="Original Bank Sender" value={transaction.originalSenderName} />
            <DetailItem label="Original Amount" value={formatCurrency(transaction.originalAmount, detail.statement.bankAccount.currencyCode)} />
            <DetailItem label="Suffix" value={transaction.suffixCode} />
            <DetailItem label="Base Amount" value={transaction.baseAmount ? formatCurrency(transaction.baseAmount, detail.statement.bankAccount.currencyCode) : "-"} />
            <DetailItem label="Source" value={transaction.sourceType === "MANUAL" ? "Manual Adjustment" : "Bank Statement"} />
            <DetailItem label="Remark" value={transaction.remark} />
            {transaction.sourceType === "MANUAL" ? <DetailItem label="Correction Reason" value={transaction.correctionReason} /> : null}
            {transaction.sourceType === "MANUAL" ? <DetailItem label="Added By / At" value={`${transaction.manualAddedBy?.fullName ?? "-"} · ${transaction.manualAddedAt ? formatDateTime(transaction.manualAddedAt) : "-"}`} /> : null}
            {transaction.reconciliationExcludedAt ? <DetailItem label="Reconciliation State" value="Excluded" /> : null}
            {transaction.reconciliationExcludedAt ? <DetailItem label="Excluded By / At" value={`${transaction.reconciliationExcludedBy?.fullName ?? "-"} · ${formatDateTime(transaction.reconciliationExcludedAt)}`} /> : null}
            {transaction.reconciliationExcludedAt ? <DetailItem label="Exclusion Reason" value={transaction.reconciliationExclusionReason} wide /> : null}
            <DetailItem label="Description" value={transaction.description} wide />
          </div>
        </section>
        <section className={styles.detailSection}>
          <h3>Classification</h3>
          <div className={styles.classificationGrid}>
            <div><span>Suggested Event</span><strong>{outgoing ? "Manual expense" : eventLabel(transaction.suggestedEvent)}</strong><small>{outgoing ? "Expense Event Code is selected by the operator" : "Machine suggestion at upload"}</small></div>
            <div><span>Final Event</span><strong>{eventLabel(transaction.finalEvent)}</strong><small>Current operator-approved classification</small></div>
            <div><span>Child</span><strong>{outgoing ? "—" : transaction.eventCodeChild ? `${transaction.eventCodeChild.childCode} - ${transaction.eventCodeChild.childName}` : "—"}</strong><small>Event Code child classification</small></div>
            <div><span>Campaign</span><strong>{transaction.eventCampaign?.campaignName ?? "—"}</strong><small>Official Campaign assignment</small></div>
          </div>
        </section>
        {transaction.sponsorship ? <section className={styles.detailSection}><h3>Rupang sponsorship</h3><div className={styles.detailGrid}>
          <DetailItem label="Rule snapshot / rate" value={`${formatCurrency(transaction.sponsorship.unitAmount, detail.statement.bankAccount.currencyCode)} = ${transaction.sponsorship.durationMonths} month`} />
          <DetailItem label="Dana masuk (full payment)" value={formatCurrency(transaction.sponsorship.principalAmount, detail.statement.bankAccount.currencyCode)} />
          <DetailItem label="Payment credited to subscription" value={transaction.sponsorship.paymentCredited ? formatCurrency(transaction.sponsorship.paymentCredited, detail.statement.bankAccount.currencyCode) : "Pending allocation"} />
          <DetailItem label="Allocation" value={transaction.sponsorship.allocation ? transaction.sponsorship.allocation.referenceNo || transaction.sponsorship.allocation.displayName || "Allocated" : "Pending allocation"} />
          <DetailItem label={transaction.sponsorship.allocation ? "Coverage generated after this payment" : "Months from payment alone"} value={`${transaction.sponsorship.grantedMonths} months`} />
          <DetailItem label="Coverage period" value={transaction.sponsorship.allocation?.coverageFrom && transaction.sponsorship.allocation.coverageTo ? `${formatDate(transaction.sponsorship.allocation.coverageFrom)} – ${formatDate(transaction.sponsorship.allocation.coverageTo)}` : "No coverage generated"} />
          <DetailItem label="Subscription carry balance after processing" value={transaction.sponsorship.carryBalanceAfterPayment !== null ? formatCurrency(transaction.sponsorship.carryBalanceAfterPayment, detail.statement.bankAccount.currencyCode) : "—"} />
        </div></section> : null}
        {transaction.itemSale ? <section className={styles.detailSection}><h3>Physical item sale</h3><div className={styles.detailGrid}>
          <DetailItem label="Quantity" value={String(transaction.itemSale.quantity)} />
          <DetailItem label="Unit price snapshot" value={formatCurrency(transaction.itemSale.unitPrice, detail.statement.bankAccount.currencyCode)} />
          <DetailItem label="Sale total" value={formatCurrency(transaction.itemSale.totalAmount, detail.statement.bankAccount.currencyCode)} />
          <DetailItem label="Bank payment" value={transaction.itemSale.paymentAmount ? formatCurrency(transaction.itemSale.paymentAmount, detail.statement.bankAccount.currencyCode) : "—"} />
          <DetailItem label="Wallet applied" value={formatCurrency(transaction.itemSale.walletAppliedAmount, detail.statement.bankAccount.currencyCode)} />
          <DetailItem label="Purchase status" value={transaction.itemSale.status} />
          <DetailItem label="Resolution" value={transaction.itemSale.resolutionReason ?? "—"} wide />
          <DetailItem label="Confirmed" value={transaction.itemSale.confirmedAt ? `${formatDateTime(transaction.itemSale.confirmedAt)} · ${transaction.itemSale.confirmedBy?.fullName ?? "—"}` : "Pending"} />
          <DetailItem label="Reversed" value={transaction.itemSale.reversedAt ? `${formatDateTime(transaction.itemSale.reversedAt)} · ${transaction.itemSale.reversedBy?.fullName ?? "—"}` : "No"} />
        </div>{canRetryItemSale && ["DRAFT", "REVIEW_REQUIRED", "PENDING_BUYER", "PENDING_STOCK"].includes(transaction.itemSale.status) ? <Button disabled={retrying} onClick={() => onRetry(transaction.id)}>{retrying ? "Retrying…" : "Retry purchase confirmation"}</Button> : null}{transaction.itemSale.movements.length ? <div className={styles.historyList}>{transaction.itemSale.movements.map(movement => <div key={movement.id} className={styles.historyItem}><strong>{movement.movementType}: {movement.quantityDelta > 0 ? "+" : ""}{movement.quantityDelta}</strong><span>{movement.stockBefore} → {movement.stockAfter} · {movement.reason}</span><small>{formatDateTime(movement.createdAt)} · {movement.createdBy.fullName}</small></div>)}</div> : null}</section> : null}
        {transaction.itemSaleWallet ? <section className={styles.detailSection}><h3>ITEM_SALE wallet / liability</h3><div className={styles.detailGrid}>
          <DetailItem label="Fund status" value={transaction.itemSaleWallet.status} />
          <DetailItem label="Ownership" value={transaction.itemSaleWallet.ownershipStatus} />
          <DetailItem label="Original bank amount" value={formatCurrency(transaction.itemSaleWallet.originalAmount, detail.statement.bankAccount.currencyCode)} />
          <DetailItem label="Sale allocation" value={formatCurrency(transaction.itemSaleWallet.allocatedSaleAmount, detail.statement.bankAccount.currencyCode)} />
          <DetailItem label="Wallet allocated to purchases" value={formatCurrency(transaction.itemSaleWallet.otherAllocatedAmount, detail.statement.bankAccount.currencyCode)} />
          <DetailItem label="Unallocated wallet / liability" value={formatCurrency(transaction.itemSaleWallet.unallocatedAmount, detail.statement.bankAccount.currencyCode)} />
          <DetailItem label="Owner member" value={transaction.itemSaleWallet.ownerMemberId ?? "SUSPENSE — verify owner"} wide />
        </div>
          {transaction.itemSaleWallet.entries.length ? <div className={styles.historyList}>{transaction.itemSaleWallet.entries.map(entry => <div key={entry.id} className={styles.historyItem}><strong>{entry.entryType}: {formatCurrency(entry.amountDelta)}</strong><span>Balance {formatCurrency(entry.balanceAfter)} · {entry.reason}</span><small>{formatDateTime(entry.createdAt)} · {entry.createdBy.fullName}</small></div>)}</div> : null}
          {transaction.itemSaleWallet.allocations.length ? <div className={styles.historyList}>{transaction.itemSaleWallet.allocations.map(allocation => <div key={allocation.id} className={styles.historyItem}><strong>Wallet allocation: {formatCurrency(allocation.amount)} · {allocation.status}</strong><span>{allocation.reason}{allocation.purchase ? ` · purchase ${allocation.purchase.id}` : ""}</span><small>{formatDateTime(allocation.createdAt)} · {allocation.createdBy.fullName}{allocation.reversedAt ? ` · reversed ${formatDateTime(allocation.reversedAt)} by ${allocation.reversedBy?.fullName ?? "—"}` : ""}</small></div>)}</div> : null}
        </section> : null}
        <section className={styles.detailSection}>
          <h3>Transaction History</h3>
          {detail.history.length === 0 ? <div className={styles.emptyHistory}>No manual changes have been recorded for this transaction.</div> : (
            <div className={styles.historyList}>
              {detail.history.map((item) => (
                <article key={item.id}>
                  <div><strong>{item.fieldName === "event_code_id" ? "Final Event" : item.fieldName === "event_code_child_id" ? "Child" : item.fieldName === "event_campaign_id" ? "Campaign" : item.fieldName === "remark" ? "Remark" : item.fieldName || "Change"}</strong><span>{formatDateTime(item.changedAt)}</span></div>
                  <p><b>{item.oldValueLabel || "-"}</b><i>→</i><b>{item.newValueLabel || "-"}</b></p>
                  <small>{item.changedBy.fullName}{item.remark ? ` · ${item.remark}` : ""}</small>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </Modal>
  );
}
