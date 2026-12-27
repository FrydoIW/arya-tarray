"use client";

import { useState } from "react";
import { FileDown } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAuthSession } from "@/features/auth/context/AuthSessionContext";
import { useTransactionInquiry } from "../hooks/useTransactionInquiry";
import { GenerateReportModal } from "./GenerateReportModal";
import { FinancialIntegrityPreviewModal } from "./FinancialIntegrityPreviewModal";
import { EventProfitReportModal } from "./EventProfitReportModal";
import { TransactionDetailModal } from "./TransactionDetailModal";
import { TransactionInquirySummary } from "./TransactionInquirySummary";
import { TransactionInquiryTable } from "./TransactionInquiryTable";
import styles from "../styles/transaction-inquiry.module.css";

export function TransactionInquiryScreen() {
  const inquiry = useTransactionInquiry();
  const user = useAuthSession();
  const canViewMemberData = user.menuCodes.includes("MEMBER_DATA");
  const canRetryItemSale = user.menuCodes.includes("RECON_EDIT_INCOME");
  const [reportOpen, setReportOpen] = useState(false);
  const [financialOpen, setFinancialOpen] = useState(false);
  const [profitOpen, setProfitOpen] = useState(false);

  return (
    <div className={`${styles.page} page-stack`}>
      <PageHeader
        breadcrumb={["Reconciliation", "Transaction Inquiry"]}
        title="Transaction Inquiry"
        description="Review transactions, download the existing transaction PDF, or inspect financial evidence by bank and event."
        actions={<><Button type="button" variant="secondary" disabled={inquiry.loading} onClick={() => setProfitOpen(true)}>Event Profit Report</Button>
          <Button type="button" variant="secondary" disabled={inquiry.loading} onClick={() => setFinancialOpen(true)}>Financial Integrity Preview</Button>
          <Button type="button" icon={<FileDown size={16} />} disabled={inquiry.loading || inquiry.workspace.summary.totalTransactions === 0} onClick={() => setReportOpen(true)}>Generate Report</Button></>}
      />
      {inquiry.error ? <div className="ui-alert ui-alert-error">{inquiry.error}</div> : null}
      <TransactionInquirySummary summary={inquiry.workspace.summary} periodMode={inquiry.period.mode} month={inquiry.period.month} date={inquiry.period.date} />
      <TransactionInquiryTable
        rows={inquiry.workspace.transactions}
        bankAccounts={inquiry.workspace.bankAccounts}
        periodMode={inquiry.period.mode}
        month={inquiry.period.month}
        date={inquiry.period.date}
        maxMonth={inquiry.maxMonth}
        maxDate={inquiry.maxDate}
        search={inquiry.searchInput}
        status={inquiry.status}
        bankAccountId={inquiry.bankAccountId}
        finalEventId={inquiry.finalEventId}
        eventCodeChildId={inquiry.eventCodeChildId}
        eventCampaignId={inquiry.eventCampaignId}
        memberId={inquiry.memberId}
        memberLinkStatus={inquiry.memberLinkStatus}
        memberSearch={inquiry.memberSearch}
        memberOptions={inquiry.memberOptions}
        selectedMember={inquiry.selectedMember}
        memberOptionsLoading={inquiry.memberOptionsLoading}
        canViewMemberData={canViewMemberData}
        eventOptions={inquiry.workspace.eventOptions}
        eventCodeChildOptions={inquiry.workspace.eventCodeChildOptions}
        campaignOptions={inquiry.workspace.campaignOptions}
        page={inquiry.page}
        pageSize={inquiry.pageSize}
        total={inquiry.workspace.pagination.total}
        loading={inquiry.loading}
        detailLoading={inquiry.detailLoading}
        onPeriodChange={inquiry.changePeriod}
        onSearchChange={inquiry.setSearchInput}
        onStatusChange={inquiry.changeStatus}
        onBankAccountChange={inquiry.changeBankAccount}
        onFinalEventChange={inquiry.changeFinalEvent}
        onEventCodeChildChange={inquiry.changeEventCodeChild}
        onCampaignChange={inquiry.changeCampaign}
        onMemberSearchChange={inquiry.setMemberSearch}
        onMemberOptionsRequest={inquiry.requestMemberOptions}
        onMemberChange={inquiry.changeMember}
        onMemberLinkStatusChange={inquiry.changeMemberLinkStatus}
        onPageChange={inquiry.setPage}
        onPageSizeChange={inquiry.changePageSize}
        onReload={() => void inquiry.refresh()}
        onView={(id) => void inquiry.openDetail(id)}
      />
      <div className={styles.infoNote}><strong>Report information</strong><span>The existing PDF uses all active inquiry filters. Financial Integrity Preview uses the selected period and bank account, shows global Event attribution, and marks unverified allocation and wallet totals clearly.</span></div>
      <TransactionDetailModal detail={inquiry.detail} open={Boolean(inquiry.detail)} canViewMemberData={canViewMemberData} canRetryItemSale={canRetryItemSale} retrying={inquiry.detailLoading} onRetry={(id) => void inquiry.retryItemSale(id)} onClose={inquiry.closeDetail} />
      <GenerateReportModal
        open={reportOpen}
        period={inquiry.period}
        search={inquiry.activeSearch}
        status={inquiry.status}
        bankAccountId={inquiry.bankAccountId}
        finalEventId={inquiry.finalEventId}
        eventCodeChildId={inquiry.eventCodeChildId}
        eventCampaignId={inquiry.eventCampaignId}
        member={inquiry.selectedMember}
        memberLinkStatus={inquiry.memberLinkStatus}
        bankAccounts={inquiry.workspace.bankAccounts}
        eventOptions={inquiry.workspace.eventOptions}
        eventCodeChildOptions={inquiry.workspace.eventCodeChildOptions}
        campaignOptions={inquiry.workspace.campaignOptions}
        loading={inquiry.reportLoading}
        onClose={() => setReportOpen(false)}
        onGenerate={inquiry.generateReport}
      />
      <FinancialIntegrityPreviewModal open={financialOpen} onClose={() => setFinancialOpen(false)} period={inquiry.period} bankAccountId={inquiry.bankAccountId} />
      <EventProfitReportModal open={profitOpen} onClose={() => setProfitOpen(false)} month={inquiry.period.month} events={inquiry.workspace.eventOptions} />
    </div>
  );
}
