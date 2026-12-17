"use client";

import { useMemo } from "react";
import { CollapsibleSection } from "@/components/ui/CollapsibleSection";
import { DataTable, type DataTableColumn } from "@/components/ui/DataTable";
import { formatDate } from "@/lib/format";
import type { UploadAttemptResult, UploadDuplicateDetail } from "../types";
import { formatStatementMoney } from "../utils/statement-upload.utils";
import styles from "../styles/statement-upload.module.css";

export function UploadResultReport({ result }: { result: UploadAttemptResult | null }) {
  const columns = useMemo<DataTableColumn<UploadDuplicateDetail>[]>(() => [
    {
      key: "source",
      header: "Source",
      minWidth: "130px",
      render: (row) => (
        <span className={styles.primaryCell}>
          #{row.sourceTransactionNo}
          <small>{row.sourceWorksheetRow ? `${row.sourceSheetName ?? "Sheet"} row ${row.sourceWorksheetRow}` : row.sourceSheetName ?? ""}</small>
        </span>
      )
    },
    {
      key: "transactionDate",
      header: "Date",
      minWidth: "115px",
      render: (row) => row.transactionDate ? formatDate(row.transactionDate) : "—"
    },
    {
      key: "description",
      header: "Reference / Description",
      minWidth: "260px",
      render: (row) => (
        <div className={styles.descriptionCell}>
          <strong>{row.referenceNo || row.senderName || "—"}</strong>
          <small>{row.description || "—"}</small>
          {row.runningBalance != null && <small>Branch {row.branchCode} · Balance {formatStatementMoney(row.runningBalance)}</small>}
        </div>
      )
    },
    {
      key: "originalAmount",
      header: "Amount",
      minWidth: "140px",
      align: "right",
      render: (row) => <span className={styles.amountCell}>{formatStatementMoney(row.originalAmount)}</span>
    },
    {
      key: "matchType",
      header: "Match",
      minWidth: "130px",
      render: (row) => row.matchType === "POSSIBLE" ? "Possible · review" : "Exact · skipped"
    },
    {
      key: "matched",
      header: "Matched Statement",
      minWidth: "230px",
      render: (row) => <span className={styles.monospace}>{row.matchedStatementFileName ?? row.matchedStatementUploadId}</span>
    }
  ], []);

  if (!result) return null;

  return (
    <CollapsibleSection
      className={styles.tablePanel}
      title="Upload Result"
      description="Source statement totals and the amounts imported into the draft."
      summary={`${result.sourceTransactions} source · ${result.importedTransactions} imported · ${result.duplicateTransactions} exact skipped · ${result.possibleDuplicateTransactions} possible review`}
      defaultExpanded={false}
    >
      <div className={styles.uploadResultGrid}>
        <div><span>File format</span><strong>{result.fileFormat}</strong></div>
        <div><span>Statement period</span><strong>{formatDate(result.periodFrom)} – {formatDate(result.periodTo)}</strong></div>
        <div><span>Balance validation</span><strong>{result.balanceValidation === "PASSED" ? "Passed" : "Not available for XLSX"}</strong></div>
        {result.openingBalance != null && <div><span>Opening balance</span><strong>{formatStatementMoney(result.openingBalance)}</strong></div>}
        {result.closingBalance != null && <div><span>Closing balance</span><strong>{formatStatementMoney(result.closingBalance)}</strong></div>}
        <div><span>Source transactions</span><strong>{result.sourceTransactions.toLocaleString("id-ID")}</strong></div>
        <div><span>Source credit</span><strong>{formatStatementMoney(result.sourceTotalCredit)}</strong></div>
        <div><span>Source debit</span><strong>{formatStatementMoney(result.sourceTotalDebit)}</strong></div>
        <div><span>Imported</span><strong>{result.importedTransactions.toLocaleString("id-ID")}</strong></div>
        <div><span>Imported credit</span><strong>{formatStatementMoney(result.importedTotalCredit)}</strong></div>
        <div><span>Imported debit</span><strong>{formatStatementMoney(result.importedTotalDebit)}</strong></div>
        <div><span>Duplicates skipped</span><strong>{result.duplicateTransactions.toLocaleString("id-ID")}</strong></div>
        <div><span>Possible duplicates imported</span><strong>{result.possibleDuplicateTransactions.toLocaleString("id-ID")}</strong></div>
        <div><span>Distinct imported</span><strong>{Math.max(0, result.importedTransactions - result.possibleDuplicateTransactions).toLocaleString("id-ID")}</strong></div>
      </div>
      {result.duplicates.length > 0 ? (
        <DataTable
          rows={result.duplicates}
          columns={columns}
          rowKey={(row) => `${row.sourceTransactionNo}-${row.matchType}-${row.matchedBankTransactionId}`}
          minWidth="950px"
          ariaLabel="Skipped duplicate transactions"
        />
      ) : null}
    </CollapsibleSection>
  );
}
