import { financialBaselineRouter } from "../financial-baseline/financial-baseline.routes.js";
import { Router } from "express";
import { asyncHandler } from "../../../lib/http.js";
import { createMemoryUpload } from "../../../middleware/upload.js";
import {
  downloadEventCodeTemplateController,
  executeEventCodeChangesController,
  listEventCodesController,
  listCampaignsController,
  executeCampaignsController,
  executeTimeRuleController,
  listTimeRulesController,
  listChildrenController,
  executeChildrenController,
  previewEventCodeBulkUploadController,
  getEventOpeningBalanceHistoryController,
  getEventInitialProfitHistoryController,
  childInitialProfitHistoryController,
  updateChildInitialProfitController,
  listItemVariantsController
} from "./event-code.controller.js";
import * as itemSaleController from "../../item-sale/item-sale.controller.js";

export const eventCodeRouter = Router();
eventCodeRouter.use("/financial-baselines", financialBaselineRouter);
const eventCodeUpload = createMemoryUpload(5);

eventCodeRouter.get("/", asyncHandler(listEventCodesController));
eventCodeRouter.get("/:eventCodeId/opening-balance-history", asyncHandler(getEventOpeningBalanceHistoryController));
eventCodeRouter.get("/:eventCodeId/initial-profit-history", asyncHandler(getEventInitialProfitHistoryController));
eventCodeRouter.get("/campaigns", asyncHandler(listCampaignsController));
eventCodeRouter.post("/campaigns/execute", asyncHandler(executeCampaignsController));
eventCodeRouter.get("/time-rules", asyncHandler(listTimeRulesController));
eventCodeRouter.post("/time-rules/execute", asyncHandler(executeTimeRuleController));
eventCodeRouter.get("/children", asyncHandler(listChildrenController));
eventCodeRouter.post("/children/execute", asyncHandler(executeChildrenController));
eventCodeRouter.get("/children/:childId/initial-profit-history", asyncHandler(childInitialProfitHistoryController));
eventCodeRouter.put("/children/:childId/initial-profit", asyncHandler(updateChildInitialProfitController));
eventCodeRouter.get("/children/:childId/item-sale", asyncHandler(itemSaleController.detail));
eventCodeRouter.post("/children/:childId/item-sale/configure", asyncHandler(itemSaleController.configure));
eventCodeRouter.patch("/children/:childId/item-sale/price", asyncHandler(itemSaleController.price));
eventCodeRouter.post("/children/:childId/item-sale/stock-adjustments", asyncHandler(itemSaleController.stock));
eventCodeRouter.get("/item-sale/items", asyncHandler(listItemVariantsController));
eventCodeRouter.post("/:eventCodeId/item-sale/configure", asyncHandler(itemSaleController.configureStandalone));
eventCodeRouter.get("/item-sale/wallet", asyncHandler(itemSaleController.wallet));
eventCodeRouter.get("/item-sale/wallet/funds/:fundId", asyncHandler(itemSaleController.walletFund));
eventCodeRouter.post("/item-sale/wallet/allocations", asyncHandler(itemSaleController.allocateWallet));
eventCodeRouter.post("/item-sale/wallet/flexible-allocations", asyncHandler(itemSaleController.allocateFlexibleWallet));
eventCodeRouter.post("/item-sale/wallet/allocations/:allocationId/reverse", asyncHandler(itemSaleController.reverseWalletAllocation));
eventCodeRouter.get("/template", asyncHandler(downloadEventCodeTemplateController));
eventCodeRouter.post("/bulk-preview", eventCodeUpload.single("file"), asyncHandler(previewEventCodeBulkUploadController));
eventCodeRouter.post("/execute", asyncHandler(executeEventCodeChangesController));
