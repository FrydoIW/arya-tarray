import { Router } from "express";
import { asyncHandler } from "../../../lib/http.js";
import { getStandardMonitoringWorkspaceController } from "./standard-monitoring.controller.js";

export const standardMonitoringRouter = Router();
standardMonitoringRouter.get("/workspace", asyncHandler(getStandardMonitoringWorkspaceController));
