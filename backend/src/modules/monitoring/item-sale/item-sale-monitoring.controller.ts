import type { Request, Response } from "express";
import { getItemSaleMonitoringWorkspace } from "./item-sale-monitoring.service.js";

export async function getItemSaleMonitoringWorkspaceController(_req: Request, res: Response) {
  res.json(await getItemSaleMonitoringWorkspace());
}
