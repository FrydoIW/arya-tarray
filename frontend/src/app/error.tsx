"use client";

import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/Button";
import { newGlobId, showErrorReport } from "@/lib/error-reporting";

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const reportedError = useRef<Error | null>(null);
  useEffect(() => {
    if (reportedError.current === error) return;
    reportedError.current = error;
    const report = {
      globId: newGlobId(),
      message: "The page could not be displayed. Try again.",
      errorTime: new Date().toISOString()
    };
    console.error(`[Arya] [glob=${report.globId}] | Page rendering failed`, { ...report, digest: error.digest });
    showErrorReport(report);
  }, [error]);

  return (
    <main id="main-content" className="ui-empty-state">
      <p>The page could not be displayed.</p>
      <Button type="button" onClick={reset}>Retry</Button>
    </main>
  );
}
