import { transactionInquiryParamsSchema, transactionInquiryMemberOptionsQuerySchema, transactionInquiryReportQuerySchema, transactionInquiryWorkspaceQuerySchema } from "./transaction-inquiry.schema.js";
import { financialIntegrityQuerySchema } from "./transaction-inquiry.schema.js";
import { getFinancialIntegrityPreview } from "./financial-integrity.service.js";
import { buildFinancialIntegrityPdf } from "./financial-integrity.pdf.js";
import { eventProfitQuerySchema } from "./event-profit-report.schema.js";
import { getEventProfitReport } from "./event-profit-report.service.js";
import { buildEventProfitPdf } from "./event-profit-report.pdf.js";
export async function getEventProfitController(req, res) {
    res.json(await getEventProfitReport(eventProfitQuerySchema.parse(req.query)));
}
export async function getEventProfitPdfController(req, res) {
    const report = await getEventProfitReport(eventProfitQuerySchema.parse(req.query));
    const pdf = buildEventProfitPdf(report);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="event-profit-${report.period.from}-${report.period.to}.pdf"`);
    res.send(pdf);
}
import { generateTransactionInquiryReport, getTransactionInquiryDetail, getTransactionInquiryMemberOptions, getTransactionInquiryWorkspace } from "./transaction-inquiry.service.js";
export async function getTransactionInquiryWorkspaceController(req, res) {
    const query = transactionInquiryWorkspaceQuerySchema.parse(req.query);
    res.json(await getTransactionInquiryWorkspace(query));
}
export async function getTransactionInquiryMemberOptionsController(req, res) {
    const query = transactionInquiryMemberOptionsQuerySchema.parse(req.query);
    res.json(await getTransactionInquiryMemberOptions(query));
}
export async function getTransactionInquiryDetailController(req, res) {
    const { transactionId } = transactionInquiryParamsSchema.parse(req.params);
    res.json(await getTransactionInquiryDetail(transactionId));
}
export async function getTransactionInquiryReportController(req, res) {
    const query = transactionInquiryReportQuerySchema.parse(req.query);
    const report = await generateTransactionInquiryReport(query, req.auth.userId);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${report.fileName}"`);
    res.setHeader("Content-Length", String(report.buffer.length));
    res.send(report.buffer);
}
export async function getFinancialIntegrityPreviewController(req, res) {
    res.json(await getFinancialIntegrityPreview(financialIntegrityQuerySchema.parse(req.query)));
}
export async function getFinancialIntegrityPdfController(req, res) {
    const report = await getFinancialIntegrityPreview(financialIntegrityQuerySchema.parse(req.query));
    const pdf = buildFinancialIntegrityPdf(report);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="financial-integrity-${report.period.from}-${report.period.to}.pdf"`);
    res.setHeader("Content-Length", String(pdf.length));
    res.send(pdf);
}
