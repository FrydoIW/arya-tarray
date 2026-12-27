import { Router } from "express";
import { asyncHandler } from "../../../lib/http.js";
import {
  getTransactionInquiryDetailController,
  getTransactionInquiryMemberOptionsController,
  getTransactionInquiryReportController,
  getTransactionInquiryWorkspaceController
} from "./transaction-inquiry.controller.js";
import { getFinancialIntegrityPdfController, getFinancialIntegrityPreviewController } from "./transaction-inquiry.controller.js";
import { getEventProfitController, getEventProfitPdfController } from "./transaction-inquiry.controller.js";

export const transactionInquiryRouter = Router();

transactionInquiryRouter.get("/workspace", asyncHandler(getTransactionInquiryWorkspaceController));
transactionInquiryRouter.get("/member-options", asyncHandler(getTransactionInquiryMemberOptionsController));
transactionInquiryRouter.get("/report", asyncHandler(getTransactionInquiryReportController));
transactionInquiryRouter.get("/financial-integrity", asyncHandler(getFinancialIntegrityPreviewController));
transactionInquiryRouter.get("/financial-integrity/report", asyncHandler(getFinancialIntegrityPdfController));
transactionInquiryRouter.get("/event-profit", asyncHandler(getEventProfitController));
transactionInquiryRouter.get("/event-profit/report", asyncHandler(getEventProfitPdfController));
transactionInquiryRouter.get("/:transactionId", asyncHandler(getTransactionInquiryDetailController));
