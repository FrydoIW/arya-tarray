import { Prisma } from "@prisma/client";
import { prisma } from "../../../lib/prisma.js";
import { HttpError } from "../../../lib/http.js";
import { currentBusinessDayValue, currentBusinessMonthValue } from "../../../lib/business-time.js";
import { openingFinancialBaselineEvidence } from "../../configuration/financial-baseline/financial-baseline.service.js";
import { allocatedEventFunds } from "./allocated-event-fund.service.js";
import type { EventProfitQuery } from "./event-profit-report.schema.js";

const utc = (day: string) => new Date(`${day}T00:00:00.000Z`);
const nextDay = (date: Date) => new Date(date.getTime() + 86_400_000);
const day = (date: Date) => date.toISOString().slice(0, 10);
const zero = new Prisma.Decimal(0);

function periodFor(query: EventProfitQuery) {
  const today = currentBusinessDayValue();
  if (query.periodMode === "ALL_TIME") return { start: utc("1900-01-01"), end: nextDay(utc(today)) };
  if (query.periodMode === "CUSTOM") return { start: utc(query.from!), end: nextDay(utc(query.to!)) };
  if (query.periodMode === "YEAR") {
    const year = query.year ?? today.slice(0, 4);
    return { start: utc(`${year}-01-01`), end: utc(`${Number(year) + 1}-01-01`) };
  }
  const month = query.month ?? currentBusinessMonthValue();
  const [year, number] = month.split("-").map(Number);
  return { start: utc(`${month}-01`), end: utc(`${year + (number === 12 ? 1 : 0)}-${String(number === 12 ? 1 : number + 1).padStart(2, "0")}-01`) };
}

type ProfitStatus = "CALCULATED" | "NOT_CONFIGURED" | "UNVERIFIED" | "HISTORICAL_UNAVAILABLE" | "PARTIAL_HISTORY" | "UNSUPPORTED_CURRENCY";
type ProfitAmounts = {
  initialAccumulatedProfit: string | null; lastProfitCalculationDate: string | null;
  accumulatedProfitBeforePeriod: string | null; periodAllocatedIncome: string | null;
  periodExpense: string | null; periodProfit: string | null; accumulatedProfit: string | null;
};
type ProfitRow = ProfitAmounts & {
  eventCodeId: string; childId: string | null; code: string; eventName: string; eventType: string; active: boolean;
  scope: "EVENT" | "CHILD" | "PARENT_TOTAL"; sharedPeriodExpense: string | null; sharedPeriodIncome: string | null;
  currencyCode: "IDR"; status: ProfitStatus; reason: string;
};

const unavailable = {
  accumulatedProfitBeforePeriod: null, periodAllocatedIncome: null,
  periodExpense: null, periodProfit: null, accumulatedProfit: null
};
const fmt = (value: Prisma.Decimal) => value.toFixed(2);
const sum = (values: Array<string | Prisma.Decimal>) => values.reduce<Prisma.Decimal>((total, value) => total.plus(value), zero);

/** Caller owns the repeatable-read snapshot and supplies its cutoff. */
export async function getEventProfitReportInSnapshot(tx: Prisma.TransactionClient, query: EventProfitQuery, snapshotAt: Date) {
  const period = periodFor(query);
  const profitFields = { initialAccumulatedProfit: true, lastProfitCalculationDate: true } as const;
  const events = await tx.eventCode.findMany({ where: query.eventCodeId ? { id: query.eventCodeId } : {},
    select: { id: true, code: true, eventName: true, eventType: true, activeFlag: true, ...profitFields,
      children: { where: { standaloneItem: false }, orderBy: [{ displayOrder: "asc" }, { childCode: "asc" }],
        select: { id: true, childCode: true, childName: true, activeFlag: true, ...profitFields } } }, orderBy: { code: "asc" } });
  if (query.eventCodeId && events.length === 0) throw new HttpError(404, "Event Code not found.");
  const currencies = await tx.bankAccount.findMany({ select: { currencyCode: true } });
  const idrOnly = currencies.every(account => account.currencyCode === "IDR");
  const baseline = await openingFinancialBaselineEvidence(tx, period.start);
  const proofByCutoff = new Map<string, ReturnType<typeof allocatedEventFunds>>();
  const rows: ProfitRow[] = [];

  async function evidenceFor(cutoff: Date) {
    const key = day(cutoff);
    const cached = proofByCutoff.get(key);
    if (cached) return cached;
    const movementFrom = nextDay(cutoff);
    const proof = allocatedEventFunds(tx, { baseline, movementFrom,
      start: new Date(Math.max(period.start.getTime(), movementFrom.getTime())), end: period.end,
      postingCutoff: new Date(Math.min(snapshotAt.getTime() + 1, period.end.getTime() - 7 * 3_600_000)),
      currencySupported: idrOnly, bankFilter: false, allBanksMatched: false,
      matchedBankIds: new Set(), itemEvidenceComplete: true });
    proofByCutoff.set(key, proof);
    return proof;
  }

  function rowFor(event: typeof events[number], child?: typeof event.children[number]): ProfitRow {
    const owner = child ?? event;
    return {
      eventCodeId: event.id, childId: child?.id ?? null, code: child ? `${event.code} / ${child.childCode}` : event.code,
      eventName: child?.childName ?? event.eventName, active: event.activeFlag && owner.activeFlag, eventType: event.eventType,
      scope: child ? "CHILD" : "EVENT", currencyCode: "IDR",
      initialAccumulatedProfit: owner.initialAccumulatedProfit?.toFixed(2) ?? null,
      lastProfitCalculationDate: owner.lastProfitCalculationDate ? day(owner.lastProfitCalculationDate) : null,
      ...unavailable, sharedPeriodExpense: null, sharedPeriodIncome: null,
      status: idrOnly ? "NOT_CONFIGURED" : "UNSUPPORTED_CURRENCY",
      reason: idrOnly ? "Initial profit and cutoff are required." : "Mixed bank currencies cannot be combined into an IDR profit report."
    };
  }

  async function calculate(event: typeof events[number], child?: typeof event.children[number]): Promise<ProfitRow> {
    const row = rowFor(event, child);
    const owner = child ?? event;
    const { initialAccumulatedProfit: initial, lastProfitCalculationDate: cutoff } = owner;
    if (!idrOnly || initial == null || cutoff == null) return row;
    const movementFrom = nextDay(cutoff);
    if (movementFrom >= period.end) return { ...row, status: "HISTORICAL_UNAVAILABLE",
      reason: "The selected period ends before or on the last historical profit calculation date." };
    const proof = await evidenceFor(cutoff);
    const evidence = proof.events.find(value => value.eventCodeId === event.id)!;
    const income = child ? proof.childIncome.get(child.id) ?? zero : new Prisma.Decimal(evidence.allocatedIncome);
    const expense = child ? proof.childExpense.get(child.id) ?? zero : new Prisma.Decimal(evidence.expense);
    const periodIncome = child ? proof.childPeriodIncome.get(child.id) ?? zero : new Prisma.Decimal(evidence.periodIncome);
    const periodExpense = child ? proof.childPeriodExpense.get(child.id) ?? zero : new Prisma.Decimal(evidence.periodExpense);
    const crossesCutoff = period.start < movementFrom;
    const allocationIssue = evidence.allocationReason !== "INCOMPLETE_BANK_EVIDENCE";
    return { ...row, accumulatedProfitBeforePeriod: crossesCutoff ? null : fmt(initial.plus(income).minus(expense).minus(periodIncome).plus(periodExpense)),
      periodAllocatedIncome: fmt(periodIncome), periodExpense: fmt(periodExpense), periodProfit: fmt(periodIncome.minus(periodExpense)),
      accumulatedProfit: fmt(initial.plus(income).minus(expense)),
      status: crossesCutoff ? "PARTIAL_HISTORY" : allocationIssue ? "UNVERIFIED" : "CALCULATED",
      reason: crossesCutoff ? "Historical period breakdown before the cutoff is unavailable."
        : allocationIssue ? evidence.allocationReason : "Calculated from finalized allocation and expense evidence." };
  }

  for (const event of events) {
    if (!event.children.length) {
      rows.push(await calculate(event));
      continue;
    }
    const children = await Promise.all(event.children.map(child => calculate(event, child)));
    const summary: ProfitRow = { ...rowFor(event), scope: "PARENT_TOTAL",
      initialAccumulatedProfit: null, lastProfitCalculationDate: null };
    if (!idrOnly) {
      rows.push(summary, ...children);
      continue;
    }
    if (event.initialAccumulatedProfit != null) {
      rows.push({ ...summary, status: "UNVERIFIED",
        reason: "Legacy parent profit requires review before combining the child results." }, ...children);
      continue;
    }
    if (children.some(child => child.accumulatedProfit == null)) {
      rows.push({ ...summary, status: children.some(child => child.status === "NOT_CONFIGURED") ? "NOT_CONFIGURED" : "HISTORICAL_UNAVAILABLE",
        reason: "Each child needs profit evidence for the selected period." }, ...children);
      continue;
    }
    const cutoffs = event.children.map(child => child.lastProfitCalculationDate!);
    const earliest = new Date(Math.min(...cutoffs.map(date => date.getTime())));
    const proof = await evidenceFor(earliest);
    const evidence = proof.events.find(row => row.eventCodeId === event.id)!;
    const shared = (total: string, byChild: Map<string, Prisma.Decimal>) =>
      new Prisma.Decimal(total).minus(sum(event.children.map(child => byChild.get(child.id) ?? zero)));
    const sharedIncome = shared(evidence.allocatedIncome, proof.childIncome);
    const sharedExpense = shared(evidence.expense, proof.childExpense);
    const sharedPeriodIncome = shared(evidence.periodIncome, proof.childPeriodIncome);
    const sharedPeriodExpense = shared(evidence.periodExpense, proof.childPeriodExpense);
    const commonDate = cutoffs.every(date => date.getTime() === earliest.getTime());
    if (!commonDate && [sharedIncome, sharedExpense, sharedPeriodIncome, sharedPeriodExpense].some(value => !value.isZero())) {
      rows.push({ ...summary, status: "UNVERIFIED",
        reason: "Shared movement cannot be combined with child profit values that have different cutoffs." }, ...children);
      continue;
    }
    const sumChildren = (field: "initialAccumulatedProfit" | "accumulatedProfit" | "accumulatedProfitBeforePeriod" | "periodAllocatedIncome" | "periodExpense") =>
      sum(children.map(row => row[field] ?? zero));
    const periodIncome = sumChildren("periodAllocatedIncome").plus(sharedPeriodIncome);
    const periodExpense = sumChildren("periodExpense").plus(sharedPeriodExpense);
    const partial = children.some(child => child.status === "PARTIAL_HISTORY");
    const unverified = children.some(child => child.status === "UNVERIFIED");
    const sharedNet = sharedIncome.minus(sharedExpense);
    const sharedPeriodNet = sharedPeriodIncome.minus(sharedPeriodExpense);
    rows.push({ ...summary, initialAccumulatedProfit: fmt(sumChildren("initialAccumulatedProfit")),
      lastProfitCalculationDate: commonDate ? day(earliest) : null,
      accumulatedProfitBeforePeriod: partial ? null : fmt(sumChildren("accumulatedProfitBeforePeriod").plus(sharedNet).minus(sharedPeriodNet)),
      periodAllocatedIncome: fmt(periodIncome), periodExpense: fmt(periodExpense), periodProfit: fmt(periodIncome.minus(periodExpense)),
      accumulatedProfit: fmt(sumChildren("accumulatedProfit").plus(sharedNet)),
      sharedPeriodIncome: fmt(sharedPeriodIncome), sharedPeriodExpense: fmt(sharedPeriodExpense),
      status: partial ? "PARTIAL_HISTORY" : unverified ? "UNVERIFIED" : "CALCULATED",
      reason: partial ? "Some historical period details are unavailable."
        : unverified ? "Some child allocations have unverified evidence." : "Child profit and shared event movement are included once."
    }, ...children);
  }

  const totals = rows.filter(row => row.scope !== "CHILD");
  const complete = totals.length > 0 && totals.every(row => row.accumulatedProfit != null && row.status !== "PARTIAL_HISTORY");
  return { reportKind: "EVENT_PROFIT_REPORT", generatedAt: new Date().toISOString(), dataCutoff: snapshotAt.toISOString(),
    periodMode: query.periodMode, period: { from: day(period.start), to: day(new Date(period.end.getTime() - 86_400_000)) },
    currencyCode: "IDR", aggregateAccumulatedProfit: complete ? fmt(sum(totals.map(row => row.accumulatedProfit!))) : null,
    aggregateStatus: !complete ? "PARTIAL" : totals.some(row => row.status === "UNVERIFIED") ? "UNVERIFIED" : "CALCULATED",
    rows, notes: ["Initial profit is a historical reporting value; it never changes bank cash or donor wallets.",
      "Parent totals include child profit and shared event movement. Child rows are detail.",
      "Reports are restated from currently approved ledger and correction state. Missing statement evidence remains unverified."] };
}

/** Uses the same repeatable-read allocation ledger evidence as Financial Integrity Preview. */
export async function getEventProfitReport(query: EventProfitQuery) {
  return prisma.$transaction(async tx => {
    const [snapshot] = await tx.$queryRaw<Array<{ at: Date }>>`
      SELECT UTC_TIMESTAMP(3) AS at, (SELECT COUNT(*) FROM arya_event_code) AS snapshot_guard`;
    return getEventProfitReportInSnapshot(tx, query, snapshot.at);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 });
}
