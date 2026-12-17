import { HttpError, SanitizedInternalError } from "../../../lib/http.js";
import { duplicateParamsSchema, resolveDuplicateSchema, statementParamsSchema, transactionParamsSchema, updateFinalEventSchema, updateSenderNameSchema, uploadStatementBodySchema, withdrawStatementSchema, workspaceQuerySchema } from "./statement-upload.schema.js";
import { executeStatement, getStatementUploadWorkspace, resolveDuplicate, updateFinalEvent, updateSenderName, uploadStatement, withdrawStatement } from "./statement-upload.service.js";
async function withStatementDiagnostic(operation, message, work) {
    try {
        return await work();
    }
    catch (error) {
        if (error instanceof HttpError)
            throw error;
        throw new SanitizedInternalError(message, `statement-upload.${operation}`, error);
    }
}
export async function getStatementUploadWorkspaceController(req, res) {
    const { statementId } = workspaceQuerySchema.parse(req.query);
    res.json(await withStatementDiagnostic("workspace", "Unable to load the Statement Upload workspace. Use Reload to try again.", () => getStatementUploadWorkspace(statementId)));
}
export async function uploadStatementController(req, res) {
    const { bankAccountId } = uploadStatementBodySchema.parse(req.body);
    const result = await withStatementDiagnostic("upload", "Unable to confirm the upload. Use Reload to check the draft list before trying again.", () => uploadStatement({ file: req.file, bankAccountId, userId: req.auth.userId }));
    res.status(result.uploadResult.importedTransactions > 0 ? 201 : 200).json(result);
}
export async function updateFinalEventController(req, res) {
    const { statementId, transactionId } = transactionParamsSchema.parse(req.params);
    const input = updateFinalEventSchema.parse(req.body ?? {});
    res.json(await updateFinalEvent(statementId, transactionId, input, req.auth.userId));
}
export async function updateSenderNameController(req, res) {
    const { statementId, transactionId } = transactionParamsSchema.parse(req.params);
    const input = updateSenderNameSchema.parse(req.body ?? {});
    res.json(await updateSenderName(statementId, transactionId, input, req.auth.userId));
}
export async function executeStatementController(req, res) {
    const { statementId } = statementParamsSchema.parse(req.params);
    res.json(await executeStatement(statementId, req.auth.userId));
}
export async function withdrawStatementController(req, res) {
    const { statementId } = statementParamsSchema.parse(req.params);
    const input = withdrawStatementSchema.parse(req.body ?? {});
    res.json(await withdrawStatement(statementId, input, req.auth.userId));
}
export async function resolveDuplicateController(req, res) {
    const { statementId, duplicateId } = duplicateParamsSchema.parse(req.params);
    const input = resolveDuplicateSchema.parse(req.body ?? {});
    res.json(await resolveDuplicate(statementId, duplicateId, input, req.auth.userId));
}
