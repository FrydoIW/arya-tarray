import type { Request, Response } from "express";
import { getStandardMonitoringWorkspace } from "./standard-monitoring.service.js";

export async function getStandardMonitoringWorkspaceController(_req: Request, res: Response) {
  res.json(await getStandardMonitoringWorkspace());
}
