import { Router } from "express";
import { asyncHandler } from "../../../lib/http.js";
import { createMemoryUpload } from "../../../middleware/upload.js";
import {
  executeStatementController,
  getStatementUploadWorkspaceController,
  resolveDuplicateController,
  updateFinalEventController,
  updateSenderNameController,
  updateDraftDonorController,
  searchDonorsController,
  uploadStatementController,
  withdrawStatementController
} from "./statement-upload.controller.js";

export const statementUploadRouter = Router();
const statementUpload = createMemoryUpload(50);

statementUploadRouter.get("/workspace", asyncHandler(getStatementUploadWorkspaceController));
statementUploadRouter.get("/donors", asyncHandler(searchDonorsController));
statementUploadRouter.post("/upload", statementUpload.single("file"), asyncHandler(uploadStatementController));
statementUploadRouter.patch(
  "/:statementId/transactions/:transactionId/final-event",
  asyncHandler(updateFinalEventController)
);
statementUploadRouter.patch("/:statementId/transactions/:transactionId/sender-name", asyncHandler(updateSenderNameController));
statementUploadRouter.patch("/:statementId/transactions/:transactionId/donor", asyncHandler(updateDraftDonorController));
statementUploadRouter.post("/:statementId/execute", asyncHandler(executeStatementController));
statementUploadRouter.post("/:statementId/withdraw", asyncHandler(withdrawStatementController));
statementUploadRouter.post("/:statementId/duplicates/:duplicateId/resolve", asyncHandler(resolveDuplicateController));
