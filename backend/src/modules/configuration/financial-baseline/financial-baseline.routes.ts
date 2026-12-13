import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../../../lib/http.js";
import { baselineCreateSchema, baselineDecisionSchema } from "./financial-baseline.schema.js";
import { createFinancialBaseline, decideFinancialBaseline, listFinancialBaselines } from "./financial-baseline.service.js";

export const financialBaselineRouter = Router();
financialBaselineRouter.get("/", asyncHandler(async (req, res) => {
  res.json(await listFinancialBaselines(req.auth!.userId));
}));
financialBaselineRouter.post("/", asyncHandler(async (req, res) => {
  res.status(201).json(await createFinancialBaseline(baselineCreateSchema.parse(req.body), req.auth!.userId));
}));
financialBaselineRouter.post("/:id/decision", asyncHandler(async (req, res) => {
  res.json(await decideFinancialBaseline(z.string().uuid().parse(req.params.id),
    baselineDecisionSchema.parse(req.body), req.auth!.userId));
}));
