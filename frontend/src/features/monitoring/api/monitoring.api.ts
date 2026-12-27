import { apiFetch } from "@/lib/api";
import type { CampaignMonitoringWorkspace, ItemSaleMonitoringWorkspace, StandardMonitoringWorkspace, TimeBasedMonitoringWorkspace, TimeBasedTimelineFilter } from "../types";
export type TimeBasedMonitoringQuery = { timelinePage?: number; timelinePageSize?: number; timelineFilter?: TimeBasedTimelineFilter; windowStart?: string };
export const getTimeBasedMonitoring = (query: TimeBasedMonitoringQuery = {}, signal?: AbortSignal) => {
  const search = new URLSearchParams(Object.entries(query).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]));
  return apiFetch<TimeBasedMonitoringWorkspace>(`/monitoring/time-based/workspace${search.size ? `?${search}` : ""}`, { signal });
};
export const getCampaignMonitoring = (signal?: AbortSignal) => apiFetch<CampaignMonitoringWorkspace>("/monitoring/campaign/workspace", { signal });
export const getStandardMonitoring = (signal?: AbortSignal) => apiFetch<StandardMonitoringWorkspace>("/monitoring/standard/workspace", { signal });
export const getItemSaleMonitoring = (signal?: AbortSignal) => apiFetch<ItemSaleMonitoringWorkspace>("/monitoring/item-sale/workspace", { signal });
