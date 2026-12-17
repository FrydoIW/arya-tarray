import { bankAccountWorkspaceExecuteSchema } from "./bank-account.schema.js";
import { executeBankAccountWorkspace, getBankAccountWorkspace } from "./bank-account.service.js";
export async function getBankAccountWorkspaceController(_req, res) {
    res.json(await getBankAccountWorkspace());
}
export async function executeBankAccountWorkspaceController(req, res) {
    const input = bankAccountWorkspaceExecuteSchema.parse(req.body);
    res.json(await executeBankAccountWorkspace(input, req.auth.userId));
}
