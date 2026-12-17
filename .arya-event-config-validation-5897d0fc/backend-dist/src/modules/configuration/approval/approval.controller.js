import { approvalWorkspaceExecuteSchema } from "./approval.schema.js";
import { executeApprovalWorkspace, getApprovalWorkspace } from "./approval.service.js";
export async function getApprovalWorkspaceController(_req, res) {
    res.json(await getApprovalWorkspace());
}
export async function executeApprovalWorkspaceController(req, res) {
    const input = approvalWorkspaceExecuteSchema.parse(req.body);
    res.json(await executeApprovalWorkspace(input, req.auth.userId));
}
