import { timeBasedMonitoringQuerySchema } from "./time-based-monitoring.schema.js";
import { getTimeBasedMonitoringWorkspace } from "./time-based-monitoring.service.js";
export async function getTimeBasedMonitoringWorkspaceController(req, res) { res.json(await getTimeBasedMonitoringWorkspace(timeBasedMonitoringQuerySchema.parse(req.query))); }
