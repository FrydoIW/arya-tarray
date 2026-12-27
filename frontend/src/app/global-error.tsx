"use client";

import { ErrorReportDialog } from "@/components/ui/ErrorReportDialog";
import AppError from "./error";
import "./globals.css";

export default function GlobalError(props: Parameters<typeof AppError>[0]) {
  return (
    <html lang="en">
      <body>
        <AppError {...props} />
        <ErrorReportDialog />
      </body>
    </html>
  );
}
