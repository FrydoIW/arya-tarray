import assert from "node:assert/strict";
import { test } from "node:test";
import { mapWorkspaceCampaign } from "../src/modules/reconciliation/statement-upload/statement-upload.service.js";
import { eligibleCampaignsForOwner } from "../../frontend/src/features/reconciliation/statement-upload/utils/statement-upload.utils.js";

test("statement workspace retains Campaign owner and dates in its API payload", () => {
  const option = mapWorkspaceCampaign({
    id: "ancol", eventCodeId: "naga", eventCodeChildId: "a", campaignName: "Ancol",
    activeFlag: true, startDate: new Date("2026-12-19T00:00:00.000Z"), endDate: new Date("2027-02-19T00:00:00.000Z")
  });
  assert.equal(option.eventCodeChildId, "a");
  assert.deepEqual(eligibleCampaignsForOwner([option], "naga", "a", "2026-12-20").map(row => row.id), ["ancol"]);
  assert.equal(mapWorkspaceCampaign({ ...option, eventCodeId: "zhambala", eventCodeChildId: null,
    startDate: null, endDate: null }).eventCodeChildId, null);
});

test("campaign choices follow parent or child owner and transaction date", () => {
  const campaigns = [
    { id: "ancol", eventCodeId: "naga", eventCodeChildId: "a", campaignName: "Ancol", activeFlag: true, startDate: "2026-12-01", endDate: "2026-12-31" },
    { id: "danau", eventCodeId: "naga", eventCodeChildId: "b", campaignName: "Danau", activeFlag: true, startDate: "2026-12-01", endDate: "2026-12-31" },
    { id: "zhambala", eventCodeId: "zhambala", eventCodeChildId: null, campaignName: "Zhambala", activeFlag: true, startDate: null, endDate: null },
    { id: "inactive", eventCodeId: "naga", eventCodeChildId: "a", campaignName: "Inactive", activeFlag: false, startDate: null, endDate: null }
  ];
  assert.deepEqual(eligibleCampaignsForOwner(campaigns, "naga", "a", "2026-12-20").map(row => row.id), ["ancol"]);
  assert.deepEqual(eligibleCampaignsForOwner(campaigns, "naga", "b", "2026-12-20").map(row => row.id), ["danau"]);
  assert.deepEqual(eligibleCampaignsForOwner(campaigns, "zhambala", null, "2026-12-20").map(row => row.id), ["zhambala"]);
  assert.equal(eligibleCampaignsForOwner(campaigns, "naga", "a", "2027-01-01").length, 0);
  assert.equal(eligibleCampaignsForOwner([...campaigns, { ...campaigns[0], id: "another" }], "naga", "a", "2026-12-20").length, 2);
});
