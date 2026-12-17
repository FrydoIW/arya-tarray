import { userWorkspaceExecuteSchema } from "./user.schema.js";
import { executeUserWorkspace, getUserWorkspace } from "./user.service.js";
export async function getUserWorkspaceController(_req, res) {
    res.json(await getUserWorkspace());
}
export async function executeUserWorkspaceController(req, res) {
    const input = userWorkspaceExecuteSchema.parse(req.body);
    res.json(await executeUserWorkspace(input, req.auth.userId));
}
