import { roleListSchema, roleWorkspaceExecuteSchema } from "./role.schema.js";
import { executeRoleWorkspace, getRoleWorkspace, listRoles } from "./role.service.js";
export async function listRolesController(req, res) {
    const query = roleListSchema.parse(req.query);
    res.json(await listRoles(query.search));
}
export async function getRoleWorkspaceController(_req, res) {
    res.json(await getRoleWorkspace());
}
export async function executeRoleWorkspaceController(req, res) {
    const input = roleWorkspaceExecuteSchema.parse(req.body);
    res.json(await executeRoleWorkspace(input, req.auth.userId));
}
