import { currentBusinessDayValue, currentBusinessMonthValue } from "../../../lib/business-time.js";
import { HttpError } from "../../../lib/http.js";
import { centsToDecimal } from "../../../lib/money.js";
import { formatPeriodLabel, resolvePeriod } from "../../../lib/period.js";
import { storedTransactionNeedsFinalEvent, storedTransactionRequiresClassification } from "../../reconciliation/reconciliation-classification.js";
import { storedChildNeedsAttention } from "../../reconciliation/event-child-classification.js";
import {
  loadDashboardMemberRecords,
  loadDashboardItemSales,
  loadDashboardPeriodSummary,
  loadDashboardRecentActivityCandidates,
  loadDashboardTrendMonth,
  loadDashboardViewer,
  loadTopFinalEvents,
  type DashboardPeriodRange
} from "./dashboard.repository.js";
import type { DashboardWorkspaceQuery } from "./dashboard.schema.js";
import { isRegistrationFollowUpIdentity, summarizeDashboardMemberDonations } from "./dashboard-member.domain.js";

const TREND_MONTHS = 6;
const RECENT_ACTIVITY_LIMIT = 6;

function parseMonth(value: string) {
  const [yearRaw, monthRaw] = value.split("-");
  return { year: Number(yearRaw), month: Number(monthRaw) };
}

function monthValue(date: Date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function shiftMonth(value: string, offset: number) {
  const { year, month } = parseMonth(value);
  return monthValue(new Date(Date.UTC(year, month - 1 + offset, 1)));
}

function monthRange(value: string): DashboardPeriodRange {
  const period = resolvePeriod("MONTH", value, `${value}-01`);
  return {
    periodStart: period.start,
    periodEnd: period.end
  };
}

function monthLabel(value: string) {
  const { year, month } = parseMonth(value);
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC"
  }).format(new Date(Date.UTC(year, month - 1, 1)));
}

function decimalToCents(value: { toString(): string } | null | undefined) {
  const raw = value?.toString() ?? "0";
  const negative = raw.startsWith("-");
  const normalized = negative ? raw.slice(1) : raw;
  const [whole = "0", fraction = ""] = normalized.split(".");
  const cents = BigInt(whole || "0") * 100n + BigInt((fraction + "00").slice(0, 2));
  return negative ? -cents : cents;
}

function absoluteDecimal(value: { toString(): string } | null | undefined) {
  const cents = decimalToCents(value);
  return centsToDecimal(cents < 0n ? -cents : cents);
}

function percentChange(current: bigint, previous: bigint) {
  if (previous === 0n) return current === 0n ? 0 : null;
  return Number(((current - previous) * 1000n) / previous) / 10;
}

function numberChange(current: number, previous: number) {
  if (previous === 0) return current === 0 ? 0 : null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

function statusCount(groups: Array<{ status: string; _count: { _all: number } }>, status: string) {
  return groups.find((group) => group.status === status)?._count._all ?? 0;
}

function summarizeTransactionStatus(records: Awaited<ReturnType<typeof loadDashboardPeriodSummary>>) {
  const raw = statusCount(records.transactionStatusGroups, "RAW");
  const pendingApproval = statusCount(records.transactionStatusGroups, "CHECK");
  const complete = statusCount(records.transactionStatusGroups, "FINALIZED");
  const childrenByParent = new Map<string, typeof records.rawChildren>();
  for (const child of records.rawChildren) {
    const group = childrenByParent.get(child.eventCodeId) ?? [];
    group.push(child);
    childrenByParent.set(child.eventCodeId, group);
  }
  const needsReview = records.rawTransactions.filter((transaction) =>
    storedTransactionNeedsFinalEvent(transaction) && (!transaction.eventCodeId || (storedTransactionRequiresClassification(transaction) && transaction.eventCode?.eventType === "CAMPAIGN" && !transaction.eventCampaignId))
  ).length + records.rawTransactions.filter((transaction) => {
    if (!storedTransactionRequiresClassification(transaction) || !transaction.eventCodeId) return false;
    if (transaction.eventCode?.eventType === "CAMPAIGN" && !transaction.eventCampaignId) return false;
    return storedChildNeedsAttention({
      requiresClassification: true,
      eventCodeId: transaction.eventCodeId,
      childId: transaction.eventCodeChildId,
      child: transaction.eventCodeChild,
      children: childrenByParent.get(transaction.eventCodeId) ?? []
    });
  }).length;
  const draft = Math.max(0, raw - needsReview);

  return {
    draft,
    needsReview,
    pendingApproval,
    complete,
    total: draft + needsReview + pendingApproval + complete
  };
}

function summarizeStatementStatus(records: Awaited<ReturnType<typeof loadDashboardPeriodSummary>>) {
  const draft = statusCount(records.statementStatusGroups, "RAW");
  const pendingApproval = statusCount(records.statementStatusGroups, "CHECK");
  const complete = statusCount(records.statementStatusGroups, "FINALIZED");
  return { draft, pendingApproval, complete, total: draft + pendingApproval + complete };
}

function statementPeriodLabel(input: { periodFrom: Date | null; periodTo: Date | null }) {
  const target = input.periodTo ?? input.periodFrom;
  if (!target) return "Statement";
  return new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" }).format(target);
}

function statementDetail(input: {
  periodFrom: Date | null;
  periodTo: Date | null;
  bankAccount: { bankCode: string; accountNo: string };
}) {
  return `${input.bankAccount.bankCode} ${statementPeriodLabel(input)} · ${input.bankAccount.accountNo}`;
}

function mapRecentActivities(records: Awaited<ReturnType<typeof loadDashboardRecentActivityCandidates>>) {
  const statementActivities = records.statementUploads.map((item) => ({
    id: `upload-${item.id}`,
    type: "STATEMENT_UPLOADED" as const,
    title: "New statement uploaded",
    detail: statementDetail(item),
    actor: item.uploadedBy.fullName,
    occurredAt: item.uploadedAt
  }));

  const approvalActivities = records.approvalHistory.map((item) => {
    const statement = item.approval.statementUpload;
    const type = item.action === "APPROVED"
      ? "STATEMENT_FINALIZED" as const
      : item.action === "REJECTED"
        ? "STATEMENT_RETURNED" as const
        : "APPROVAL_SUBMITTED" as const;
    const title = item.action === "APPROVED"
      ? "Statement finalized"
      : item.action === "REJECTED"
        ? "Statement returned"
        : "Statement submitted for approval";

    return {
      id: `approval-${item.id}`,
      type,
      title,
      detail: statementDetail(statement),
      actor: item.actionBy.fullName,
      occurredAt: item.actionAt
    };
  });

  const editActivities = records.transactionHistory.map((item) => {
    const transaction = item.transaction;
    const reference = transaction.referenceNo || transaction.description?.split("\n")[0] || transaction.id;
    return {
      id: `edit-${item.id}`,
      type: "INCOME_EDITED" as const,
      title: "Income edited",
      detail: `${statementDetail(transaction.statementUpload)} · ${reference}`,
      actor: item.changedBy.fullName,
      occurredAt: item.changedAt
    };
  });

  return [...statementActivities, ...approvalActivities, ...editActivities]
    .sort((left, right) => right.occurredAt.getTime() - left.occurredAt.getTime())
    .slice(0, RECENT_ACTIVITY_LIMIT);
}

export async function getDashboardWorkspace(input: DashboardWorkspaceQuery, userId: string) {
  const periodMode = input.periodMode ?? "MONTH";
  const month = input.month ?? currentBusinessMonthValue();
  const date = input.date ?? (periodMode === "DAY" ? currentBusinessDayValue() : `${month}-01`);
  const period = resolvePeriod(periodMode, month, date);
  const previousMonth = shiftMonth(month, -1);
  const currentRange = { periodStart: period.start, periodEnd: period.end };
  const previousRange = periodMode === "DAY"
    ? { periodStart: new Date(period.start.getTime() - 86_400_000), periodEnd: period.start }
    : monthRange(previousMonth);
  const trendMonths = Array.from({ length: TREND_MONTHS }, (_, index) => shiftMonth(period.month, index - (TREND_MONTHS - 1)));

  const [viewer, current, previous, trendRecords, topEventsRecords, recentCandidates, memberRecords, itemSaleRecords] = await Promise.all([
    loadDashboardViewer(userId),
    loadDashboardPeriodSummary(currentRange),
    loadDashboardPeriodSummary(previousRange),
    Promise.all(trendMonths.map(async (trendMonth) => ({
      month: trendMonth,
      record: await loadDashboardTrendMonth(monthRange(trendMonth))
    }))),
    loadTopFinalEvents(currentRange),
    loadDashboardRecentActivityCandidates(),
    loadDashboardMemberRecords(currentRange),
    loadDashboardItemSales(currentRange)
  ]);

  if (!viewer) throw new HttpError(401, "Current user is no longer available");

  const eventCodeById = new Map(topEventsRecords.eventCodes.map((event) => [event.id, event]));
  const childGroupsByEventId = new Map<string, Array<{ eventCodeChildId: string; transactionCount: number; amountCents: bigint }>>();
  for (const childGroup of topEventsRecords.childGroups) {
    if (!childGroup.eventCodeChildId) continue;
    const child = topEventsRecords.children.find((item) => item.id === childGroup.eventCodeChildId);
    if (!child) continue;
    const rows = childGroupsByEventId.get(child.eventCodeId) ?? [];
    rows.push({
      eventCodeChildId: child.id,
      transactionCount: childGroup._count._all,
      amountCents: decimalToCents(childGroup._sum.originalAmount)
    });
    childGroupsByEventId.set(child.eventCodeId, rows);
  }
  const expenseByEventId = new Map(topEventsRecords.expenseGroups.flatMap((group) => {
    if (!group.eventCodeId) return [];
    const cents = decimalToCents(group._sum.originalAmount);
    return [[group.eventCodeId, { count: group._count._all, cents: cents < 0n ? -cents : cents }] as const];
  }));
  const childExpenseById = new Map(topEventsRecords.childExpenseGroups.flatMap((group) => {
    if (!group.eventCodeChildId) return [];
    const cents = decimalToCents(group._sum.originalAmount);
    return [[group.eventCodeChildId, { count: group._count._all, cents: cents < 0n ? -cents : cents }] as const];
  }));
  const incomeByEventId = new Map(topEventsRecords.groups.flatMap((group) =>
    group.eventCodeId ? [[group.eventCodeId, group] as const] : []
  ));
  const currentIncoming = decimalToCents(current.incomingAmount);
  const previousIncoming = decimalToCents(previous.incomingAmount);
  const currentOutgoing = decimalToCents(current.outgoingAmount);
  const previousOutgoing = decimalToCents(previous.outgoingAmount);
  const memberAnalytics = summarizeDashboardMemberDonations(
    memberRecords.donationGroups,
    memberRecords.identities,
    memberRecords.eventCodes,
    memberRecords.childDonationGroups,
    memberRecords.children
  );
  const followUpCounts = new Map(memberRecords.followUpTransactionGroups.flatMap(group =>
    group.memberIdentityId ? [[group.memberIdentityId, group._count._all] as const] : []
  ));
  const eventGroupsByCategory = new Map<string, {
    category: string;
    transactionCount: number;
    totalAmountCents: bigint;
    expenseAmountCents: bigint;
    events: Array<{
      eventCodeId: string;
      code: string;
      eventName: string;
      transactionCount: number;
      totalAmount: string;
      expenseAmount: string;
      amountCents: bigint;
      expenseCents: bigint;
      children: Array<{ eventCodeChildId: string; childCode: string; childName: string; transactionCount: number; totalAmount: string; expenseAmount: string }>;
    }>;
  }>();

  for (const event of topEventsRecords.eventCodes) {
    const income = incomeByEventId.get(event.id);
    const expense = expenseByEventId.get(event.id) ?? { count: 0, cents: 0n };
    const category = event.category?.trim() || "Uncategorized";
    const amountCents = decimalToCents(income?._sum.originalAmount);
    const currentGroup = eventGroupsByCategory.get(category) ?? {
      category,
      transactionCount: 0,
      totalAmountCents: 0n,
      expenseAmountCents: 0n,
      events: []
    };
    currentGroup.transactionCount += income?._count._all ?? 0;
    currentGroup.totalAmountCents += amountCents;
    currentGroup.expenseAmountCents += expense.cents;
    const childIncome = new Map((childGroupsByEventId.get(event.id) ?? []).map((child) => [child.eventCodeChildId, child]));
    const childIds = new Set([
      ...childIncome.keys(),
      ...topEventsRecords.children.filter((child) => child.eventCodeId === event.id && childExpenseById.has(child.id)).map((child) => child.id)
    ]);
    const childRows = [...childIds].map((childId) => {
      const label = topEventsRecords.children.find((item) => item.id === childId);
      const incomeChild = childIncome.get(childId);
      const expenseChild = childExpenseById.get(childId);
      return {
        eventCodeChildId: childId,
        childCode: label?.childCode ?? "?",
        childName: label?.childName ?? "Unknown Child",
        transactionCount: incomeChild?.transactionCount ?? 0,
        totalAmount: centsToDecimal(incomeChild?.amountCents ?? 0n),
        expenseAmount: centsToDecimal(expenseChild?.cents ?? 0n)
      };
    }).sort((left, right) => left.childCode.localeCompare(right.childCode));
    currentGroup.events.push({
      eventCodeId: event.id,
      code: event.code,
      eventName: event.eventName,
      transactionCount: income?._count._all ?? 0,
      totalAmount: centsToDecimal(amountCents),
      expenseAmount: centsToDecimal(expense.cents),
      amountCents,
      expenseCents: expense.cents,
      children: childRows
    });
    eventGroupsByCategory.set(category, currentGroup);
  }

  return {
    viewer,
    filters: {
      periodMode,
      month: period.month,
      date: period.date,
      monthLabel: formatPeriodLabel(period),
      periodLabel: formatPeriodLabel(period),
      comparisonLabel: periodMode === "DAY" ? "vs previous day" : "vs last month"
    },
    metrics: {
      totalStatements: {
        value: current.totalStatements,
        changePercent: numberChange(current.totalStatements, previous.totalStatements)
      },
      totalTransactions: {
        value: current.totalTransactions,
        changePercent: numberChange(current.totalTransactions, previous.totalTransactions)
      },
      totalIncoming: {
        value: centsToDecimal(currentIncoming),
        changePercent: percentChange(currentIncoming, previousIncoming)
      },
      totalOutgoing: {
        value: centsToDecimal(currentOutgoing < 0n ? -currentOutgoing : currentOutgoing),
        changePercent: percentChange(
          currentOutgoing < 0n ? -currentOutgoing : currentOutgoing,
          previousOutgoing < 0n ? -previousOutgoing : previousOutgoing
        )
      },
      completeTransactions: {
        value: current.completeTransactions,
        changePercent: numberChange(current.completeTransactions, previous.completeTransactions)
      }
    },
    itemSales: {
      confirmedPurchases: itemSaleRecords.confirmed._count._all,
      confirmedQuantity: itemSaleRecords.confirmed._sum.quantity ?? 0,
      confirmedAmount: itemSaleRecords.confirmed._sum.totalAmount?.toString() ?? "0.00",
      pendingPurchases: itemSaleRecords.statusGroups.filter(group => ["DRAFT", "REVIEW_REQUIRED", "PENDING_BUYER", "PENDING_STOCK"].includes(group.status)).reduce((sum, group) => sum + group._count._all, 0),
      reversedPurchases: itemSaleRecords.statusGroups.find(group => group.status === "REVERSED")?._count._all ?? 0,
      items: itemSaleRecords.items.map(group => {
        const child = itemSaleRecords.children.find(item => item.id === group.eventCodeChildId);
        return { eventCodeChildId: group.eventCodeChildId, childCode: child?.childCode ?? "?", childName: child?.childName ?? "Unknown item",
          purchaseCount: group._count._all, quantity: group._sum.quantity ?? 0, amount: group._sum.totalAmount?.toString() ?? "0.00", stockOnHand: child?.itemSaleConfig?.stockOnHand ?? null };
      })
    },
    trend: trendRecords.map(({ month: trendMonth, record }) => ({
      month: trendMonth,
      label: monthLabel(trendMonth),
      transactions: record.totalTransactions,
      incoming: record.incomingAmount?.toString() ?? "0.00",
      outgoing: absoluteDecimal(record.outgoingAmount)
    })),
    transactionStatus: summarizeTransactionStatus(current),
    statementStatus: summarizeStatementStatus(current),
    eventGroups: [...eventGroupsByCategory.values()]
      .sort((left, right) => right.totalAmountCents === left.totalAmountCents
        ? left.category.localeCompare(right.category)
        : right.totalAmountCents > left.totalAmountCents ? 1 : -1)
      .map((group) => ({
        category: group.category,
        transactionCount: group.transactionCount,
        totalAmount: centsToDecimal(group.totalAmountCents),
        expenseAmount: centsToDecimal(group.expenseAmountCents),
        events: group.events
          .sort((left, right) => right.amountCents === left.amountCents
            ? left.code.localeCompare(right.code)
            : right.amountCents > left.amountCents ? 1 : -1)
          .map(({ amountCents: _amountCents, expenseCents: _expenseCents, ...event }) => event)
      })),
    memberSummary: {
      linkedAmount: memberAnalytics.linkedAmount,
      contributingMemberCount: memberAnalytics.contributingMemberCount,
      linkedTransactionCount: memberAnalytics.linkedTransactionCount,
      linkedIdentityCount: memberAnalytics.linkedIdentityCount,
      unlinkedTransactionCount: memberAnalytics.unlinkedTransactionCount,
      unlinkedIdentityCount: memberAnalytics.unlinkedIdentityCount,
      unlinkedObservedAmount: memberAnalytics.unlinkedObservedAmount,
      unverifiedIdentityCount: memberRecords.unverifiedIdentityCount
    },
    topMembers: memberAnalytics.topMembers,
    memberEventGroups: memberAnalytics.eventGroups,
    registrationFollowUp: {
      unverifiedIdentityCount: memberRecords.unverifiedIdentityCount,
      identities: memberRecords.followUpIdentities.filter(isRegistrationFollowUpIdentity).map(identity => ({
        memberIdentityId: identity.id,
        accountName: identity.accountName,
        firstSeenAt: identity.firstSeenAt,
        lastSeenAt: identity.lastSeenAt,
        transactionCount: followUpCounts.get(identity.id) ?? 0
      }))
    },
    recentActivities: mapRecentActivities(recentCandidates),
    lastUpdatedAt: new Date()
  };
}
