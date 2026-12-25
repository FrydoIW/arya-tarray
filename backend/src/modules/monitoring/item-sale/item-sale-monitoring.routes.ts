import { Router } from "express";
import { asyncHandler } from "../../../lib/http.js";
import { getItemSaleMonitoringWorkspaceController } from "./item-sale-monitoring.controller.js";

export const itemSaleMonitoringRouter = Router();
itemSaleMonitoringRouter.get("/workspace", asyncHandler(getItemSaleMonitoringWorkspaceController));
