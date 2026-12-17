import { z } from "zod";
import { childInitialProfitSchema, getChildInitialProfitHistory, updateChildInitialProfit } from "./event-child-initial-profit.js";
import { HttpError } from "../../../lib/http.js";
import { campaignExecuteSchema } from "./event-campaign.schema.js";
import { executeCampaignChanges, getCampaignSummaries } from "./event-campaign.service.js";
import { timeRuleBulkExecuteSchema } from "./event-time-rule.schema.js";
import { executeTimeRules, getTimeRuleSummaries } from "./event-time-rule.service.js";
import { childExecuteSchema } from "./event-code-child.schema.js";
import { executeChildChanges, getChildSummaries, getItemVariants } from "./event-code-child.service.js";
import { eventCodeBulkPreviewBodySchema, eventCodeExecuteSchema, eventCodeListSchema } from "./event-code.schema.js";
import { downloadEventCodeTemplate, executeEventCodeChanges, getEventOpeningBalanceHistory, getEventInitialProfitHistory, listEventCodes, previewEventCodeBulkUpload } from "./event-code.service.js";
export async function listEventCodesController(req, res) {
    const query = eventCodeListSchema.parse(req.query);
    res.json(await listEventCodes(query.search));
}
export async function listCampaignsController(_req, res) {
    res.json(await getCampaignSummaries());
}
export async function executeCampaignsController(req, res) {
    const input = campaignExecuteSchema.parse(req.body);
    res.json(await executeCampaignChanges(input, req.auth.userId));
}
export async function listTimeRulesController(_req, res) { res.json(await getTimeRuleSummaries()); }
export async function executeTimeRuleController(req, res) {
    res.json(await executeTimeRules(timeRuleBulkExecuteSchema.parse(req.body), req.auth.userId));
}
export async function listChildrenController(_req, res) { res.json(await getChildSummaries()); }
export async function executeChildrenController(req, res) {
    res.json(await executeChildChanges(childExecuteSchema.parse(req.body), req.auth.userId));
}
export async function listItemVariantsController(_req, res) { res.json(await getItemVariants()); }
export async function updateChildInitialProfitController(req, res) {
    const childId = z.string().uuid().parse(req.params.childId);
    await updateChildInitialProfit(childId, childInitialProfitSchema.parse(req.body), req.auth.userId);
    res.json({ saved: true });
}
export async function childInitialProfitHistoryController(req, res) {
    const childId = z.string().uuid().parse(req.params.childId);
    const page = z.coerce.number().int().min(1).max(1000000).parse(req.query.page ?? 1);
    res.json(await getChildInitialProfitHistory(childId, page));
}
export async function executeEventCodeChangesController(req, res) {
    const input = eventCodeExecuteSchema.parse(req.body);
    res.json(await executeEventCodeChanges(input, req.auth.userId));
}
export async function getEventOpeningBalanceHistoryController(req, res) {
    const eventCodeId = String(req.params.eventCodeId ?? "");
    const page = Number(req.query.page ?? 1);
    if (!/^[0-9a-f-]{36}$/i.test(eventCodeId) || !Number.isSafeInteger(page) || page < 1) {
        throw new HttpError(400, "Invalid Event Code or history page");
    }
    res.json(await getEventOpeningBalanceHistory(eventCodeId, page));
}
export async function getEventInitialProfitHistoryController(req, res) {
    const eventCodeId = String(req.params.eventCodeId ?? "");
    const page = Number(req.query.page ?? 1);
    if (!/^[0-9a-f-]{36}$/i.test(eventCodeId) || !Number.isSafeInteger(page) || page < 1) {
        throw new HttpError(400, "Invalid Event Code or history page");
    }
    res.json(await getEventInitialProfitHistory(eventCodeId, page));
}
export async function downloadEventCodeTemplateController(_req, res) {
    const buffer = await downloadEventCodeTemplate();
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="arya-tarray-event-code-template.xlsx"');
    res.send(buffer);
}
export async function previewEventCodeBulkUploadController(req, res) {
    const { stagedCodes } = eventCodeBulkPreviewBodySchema.parse(req.body ?? {});
    res.json(await previewEventCodeBulkUpload({ file: req.file, stagedCodes }));
}
