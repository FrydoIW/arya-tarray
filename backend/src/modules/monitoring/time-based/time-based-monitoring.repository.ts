import type { Prisma } from "@prisma/client";
import { prisma } from "../../../lib/prisma.js";
import { centsToDecimal, decimalStringToCents } from "../../../lib/money.js";
import { coverageState, dateOnly, extendTimelineWindow, isTimelineSegmentVisible, type TimelineFilter } from "./time-based-monitoring.domain.js";

const cents = (value: { toString(): string } | null | undefined) => decimalStringToCents(value?.toString() ?? "0");
const activeCoverage = { coverageStatus: "ACTIVE" } as const;

export function summarizeTimeBasedCarry(groups: Array<{ _sum: { amountDelta: { toString(): string } | null } }>) {
  const positive = groups.map(row => cents(row._sum.amountDelta)).filter(value => value > 0n);
  return { outstandingCarry: centsToDecimal(positive.reduce((sum, value) => sum + value, 0n)), carrySourceCount: positive.length };
}

function timelineWhere(filter: TimelineFilter, today: Date, expiringUntil: Date, positiveIds: string[]): Prisma.MemberEventSubscriptionWhereInput {
  if (filter === "HAS_CARRY") return { id: { in: positiveIds } };
  if (filter === "EXPIRING") return { activeFlag: true, coverages: { some: {
    ...activeCoverage, coverageFrom: { lte: today }, coverageTo: { gte: today, lte: expiringUntil }
  } } };
  if (filter === "EXPIRED") return { activeFlag: true, coverages: { some: { ...activeCoverage, coverageTo: { lt: today } }, none: { ...activeCoverage, coverageTo: { gte: today } } } };
  if (filter === "NO_COVERAGE") return { activeFlag: true, coverages: { none: activeCoverage } };
  return { activeFlag: true };
}

export async function loadTimeBasedMonitoring(today: Date, expiringUntil: Date, input: {
  timelinePage: number; timelinePageSize: number; timelineFilter: TimelineFilter;
  window: { start: Date; end: Date; monthCount: number };
}) {
  const [ledgerGroups, subscriptions, childRecords] = await Promise.all([
    prisma.memberEventBalanceLedger.groupBy({ by: ["subscriptionId"], where: { entryStatus: "ACTIVE" }, _sum: { amountDelta: true } }),
    prisma.memberEventSubscription.findMany({ where: { activeFlag: true }, select: {
      id: true, eventCodeId: true, eventCodeChildId: true,
      coverages: { where: activeCoverage, select: { coverageFrom: true, coverageTo: true, coverageStatus: true } },
      eventCode: { select: { code: true, eventName: true, activeFlag: true, timeRule: { select: { unitAmount: true, durationMonths: true, activeFlag: true } } } },
      eventCodeChild: { select: { id: true, childCode: true, childName: true, activeFlag: true, capacity: true, unitAmount: true, durationMonths: true, displayOrder: true } }
    } }),
    prisma.eventCodeChild.findMany({ where: { eventCode: { is: { eventType: "TIME_BASED" } }, OR: [
      { capacity: { not: null } },
      { subscriptions: { some: {} } }
    ] }, select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true, capacity: true, unitAmount: true, durationMonths: true, displayOrder: true } }),
  ]);

  const activePrograms = subscriptions.map(({ coverages, ...row }) => ({
    ...row, ...coverageState(coverages, today, expiringUntil),
    validUntil: coverages.reduce<Date | null>((end, segment) => !end || segment.coverageTo > end ? segment.coverageTo : end, null)
  }));
  const covered = activePrograms.filter(row => row.currentlyCovered).length;
  const expiring = activePrograms.filter(row => row.expiring).length;
  const expired = activePrograms.filter(row => row.expired).length;
  const withoutCoverage = activePrograms.filter(row => row.noCoverage).length;

  const balanceById = new Map(ledgerGroups.map(row => [row.subscriptionId, cents(row._sum.amountDelta)]));
  const positiveIds = [...balanceById].filter(([, balance]) => balance > 0n).map(([subscriptionId]) => subscriptionId);
  const where = timelineWhere(input.timelineFilter, today, expiringUntil, positiveIds);
  const [carrySubscriptions, timelineTotal, furthestCoverage] = await Promise.all([
    positiveIds.length ? prisma.memberEventSubscription.findMany({ where: { id: { in: positiveIds } }, select: { id: true, eventCodeId: true } }) : [],
    prisma.memberEventSubscription.count({ where }),
    prisma.memberEventCoverage.aggregate({ where: { ...activeCoverage, coverageTo: { gte: input.window.start }, subscription: { is: where } }, _max: { coverageTo: true } })
  ]);
  const window = extendTimelineWindow(input.window, furthestCoverage._max.coverageTo);
  const timelineSubscriptions = await prisma.memberEventSubscription.findMany({ where, skip: (input.timelinePage - 1) * input.timelinePageSize, take: input.timelinePageSize,
      orderBy: [{ member: { memberName: "asc" } }, { id: "asc" }], select: {
        id: true, activeFlag: true, validUntil: true,
        member: { select: { id: true, memberCode: true, memberName: true } },
        eventCode: { select: { id: true, code: true, eventName: true } },
        eventCodeChild: { select: { id: true, childCode: true, childName: true } },
        coverages: { where: { ...activeCoverage, coverageFrom: { lte: window.end }, coverageTo: { gte: window.start } }, orderBy: [{ coverageFrom: "asc" }, { id: "asc" }], select: { id: true, coverageFrom: true, coverageTo: true, coverageSource: true, coverageStatus: true } }
      } });

  const programById = new Map(activePrograms.map(program => [program.id, program]));

  const carryByEvent = new Map<string, bigint>();
  for (const subscription of carrySubscriptions) carryByEvent.set(subscription.eventCodeId, (carryByEvent.get(subscription.eventCodeId) ?? 0n) + (balanceById.get(subscription.id) ?? 0n));
  const groups = new Map<string, { code: string; eventName: string; rule: { unitAmount: string; durationMonths: number } | null; activePrograms: number; currentlyCovered: number; expiringSoon: number }>();
  for (const row of activePrograms) {
    const current = groups.get(row.eventCodeId) ?? { code: row.eventCode.code, eventName: row.eventCode.eventName,
      rule: row.eventCode.timeRule?.activeFlag ? { unitAmount: row.eventCode.timeRule.unitAmount.toString(), durationMonths: row.eventCode.timeRule.durationMonths } : null,
      activePrograms: 0, currentlyCovered: 0, expiringSoon: 0 };
    current.activePrograms += 1;
    if (row.currentlyCovered) current.currentlyCovered += 1;
    if (row.expiring) current.expiringSoon += 1;
    groups.set(row.eventCodeId, current);
  }

  // Child subscription item stock: capacity is slot count, occupied is the
  // number of active enrollments currently holding a slot, pending means an
  // enrollment without coverage evidence, expired means coverage end has passed.
  const childSubscriptionsByChild = new Map<string, typeof activePrograms>();
  for (const row of activePrograms) {
    if (!row.eventCodeChildId) continue;
    const list = childSubscriptionsByChild.get(row.eventCodeChildId) ?? [];
    list.push(row);
    childSubscriptionsByChild.set(row.eventCodeChildId, list);
  }
  const childGroups = childRecords.map((child) => {
    const subs = childSubscriptionsByChild.get(child.id) ?? [];
    const expiredSubscriptions = subs.filter(sub => sub.expired).length;
    const occupied = subs.length - expiredSubscriptions;
    const pendingEnrollment = subs.filter(sub => sub.noCoverage).length;
    const activeSubscriptions = occupied - pendingEnrollment;
    const currentlyCovered = subs.filter(sub => sub.currentlyCovered).length;
    const expiringSoon = subs.filter(sub => sub.expiring).length;
    const outstandingCarry = centsToDecimal(subs.reduce((sum, sub) => sum + (balanceById.get(sub.id) ?? 0n), 0n));
    const configurationComplete = child.capacity !== null && child.capacity > 0 && child.durationMonths !== null && child.durationMonths > 0 && child.unitAmount !== null;
    return {
      eventCodeId: child.eventCodeId,
      eventCodeChildId: child.id,
      childCode: child.childCode,
      childName: child.childName,
      activeFlag: child.activeFlag,
      capacity: child.capacity,
      occupiedSlots: occupied,
      availableSlots: child.capacity !== null ? Math.max(0, child.capacity - occupied) : null,
      pendingEnrollment,
      activeSubscriptions,
      expiredSubscriptions,
      activePrograms: subs.length,
      currentlyCovered,
      expiringSoon,
      outstandingCarry,
      configurationComplete,
      unitAmount: child.unitAmount?.toString() ?? null,
      durationMonths: child.durationMonths
    };
  }).sort((left, right) => left.childCode.localeCompare(right.childCode));

  const carrySummary = summarizeTimeBasedCarry(ledgerGroups);
  return {
    summary: { activePrograms: activePrograms.length, currentlyCovered: covered, expiringSoon: expiring, expiredCoverage: expired, programsWithoutCoverage: withoutCoverage, ...carrySummary },
    eventGroups: [...groups.entries()].map(([eventCodeId, row]) => ({ ...row, notCurrentlyCovered: row.activePrograms - row.currentlyCovered,
      outstandingCarry: centsToDecimal(carryByEvent.get(eventCodeId) ?? 0n),
      children: childGroups.filter((child) => child.eventCodeId === eventCodeId) })).sort((left, right) => left.code.localeCompare(right.code)),
    timeline: {
      window: { start: dateOnly(window.start), end: dateOnly(window.end), monthCount: window.monthCount },
      rows: timelineSubscriptions.map(subscription => {
        const program = programById.get(subscription.id);
        const currentlyCovered = program?.currentlyCovered ?? false;
        const coverageStatus = !subscription.activeFlag ? "INACTIVE" : currentlyCovered ? "COVERED"
          : program?.expired ? "EXPIRED" : program?.noCoverage ? "NO_COVERAGE" : "SCHEDULED";
        return { member: subscription.member, subscriptionId: subscription.id, activeFlag: subscription.activeFlag, program: subscription.eventCode,
          eventCodeChild: subscription.eventCodeChild ? { eventCodeChildId: subscription.eventCodeChild.id, childCode: subscription.eventCodeChild.childCode, childName: subscription.eventCodeChild.childName } : null,
          currentlyCovered, coverageStatus, validUntil: dateOnly(program ? program.validUntil : subscription.validUntil), carryBalance: centsToDecimal(balanceById.get(subscription.id) ?? 0n),
          coverageSegments: subscription.coverages.filter(coverage => isTimelineSegmentVisible(coverage, window)).map(coverage => ({
            coverageId: coverage.id, coverageFrom: dateOnly(coverage.coverageFrom), coverageTo: dateOnly(coverage.coverageTo), source: coverage.coverageSource
          })) };
      }),
      pagination: { page: input.timelinePage, pageSize: input.timelinePageSize, total: timelineTotal, totalPages: Math.max(1, Math.ceil(timelineTotal / input.timelinePageSize)) }
    }
  };
}
