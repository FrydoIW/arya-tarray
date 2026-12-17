import { currentBusinessDayValue } from "../../lib/business-time.js";
function dateValue(value) { return value ? value.toISOString().slice(0, 10) : null; }
export function campaignDisplayStatus(campaign, today = currentBusinessDayValue()) {
    if (!campaign.activeFlag)
        return "CLOSED";
    if (campaign.startDate && today < dateValue(campaign.startDate))
        return "SCHEDULED";
    if (campaign.endDate && today > dateValue(campaign.endDate))
        return "ENDED";
    return "ACTIVE";
}
export { dateValue as campaignDateValue };
