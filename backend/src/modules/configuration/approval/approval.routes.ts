import { recoverPendingApproval, approvalRecoverySchema } from "../../approval/sign-approval/approval-recovery.service.js";
import { Router } from "express";
import { asyncHandler } from "../../../lib/http.js";
import {
  executeApprovalWorkspaceController,
  getApprovalWorkspaceController
} from "./approval.controller.js";

export const approvalRouter = Router();
approvalRouter.post("/recover-pending", asyncHandler(async (req, res) => { res.json(await recoverPendingApproval(approvalRecoverySchema.parse(req.body), req.auth!.userId)); }));

approvalRouter.get("/workspace", asyncHandler(getApprovalWorkspaceController));
approvalRouter.post("/workspace/execute", asyncHandler(executeApprovalWorkspaceController));
