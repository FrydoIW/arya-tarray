"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { AlertCircle } from "lucide-react";
import { dismissErrorReport, getErrorReport, restoreLoginErrorReport, subscribeToErrorReport, type ErrorReport } from "@/lib/error-reporting";
import { Button } from "./Button";
import styles from "./ErrorReportDialog.module.css";

const errorTimeFormat = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "Asia/Jakarta"
});

function Report({ report }: { report: ErrorReport }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const messageId = useId();
  const [copyStatus, setCopyStatus] = useState("");
  const timestamp = new Date(report.errorTime);
  const errorTime = Number.isNaN(timestamp.getTime()) ? report.errorTime : errorTimeFormat.format(timestamp) + " WIB";

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  async function copyDetails() {
    try {
      await navigator.clipboard.writeText([
        "Glob ID: " + report.globId,
        "Error Message: " + report.message,
        "Error Time: " + errorTime
      ].join("\n"));
      setCopyStatus("Copied.");
    } catch {
      setCopyStatus("Select the details to copy them.");
    }
  }

  return (
    <dialog ref={dialogRef} className={styles.dialog} aria-labelledby={titleId} aria-describedby={messageId}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        dismissErrorReport();
      }}>
      <header className={styles.heading}>
        <AlertCircle aria-hidden="true" size={20} />
        <h2 id={titleId}>Error details</h2>
      </header>
      <dl className={styles.details}>
        <dt>Glob ID</dt>
        <dd><code>{report.globId}</code></dd>
        <dt>Error Message</dt>
        <dd id={messageId}>{report.message}</dd>
        <dt>Error Time</dt>
        <dd><time dateTime={report.errorTime}>{errorTime}</time></dd>
      </dl>
      <footer className={styles.actions}>
        <span role="status">{copyStatus}</span>
        <Button type="button" variant="secondary" onClick={() => void copyDetails()}>Copy details</Button>
        <Button type="button" autoFocus onClick={dismissErrorReport}>Close</Button>
      </footer>
    </dialog>
  );
}

export function ErrorReportDialog() {
  const report = useSyncExternalStore(subscribeToErrorReport, getErrorReport, () => null);
  useEffect(restoreLoginErrorReport, []);
  return report ? <Report key={report.globId} report={report} /> : null;
}
