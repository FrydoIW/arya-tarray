import { prisma } from "../../../lib/prisma.js";
import { centsToDecimal, decimalStringToCents } from "../../../lib/money.js";
import { officialDonationTransactionWhere } from "../../member/member-donation.rules.js";

function add(map: Map<string, bigint>, key: string | null | undefined, amount: bigint) {
  if (!key) return;
  map.set(key, (map.get(key) ?? 0n) + amount);
}

function money(map: Map<string, bigint>, key: string) {
  return centsToDecimal(map.get(key) ?? 0n);
}

export async function getStandardMonitoringWorkspace() {
  const events = await prisma.eventCode.findMany({
    where: { eventType: "STANDARD" },
    select: {
      id: true, code: true, eventName: true, activeFlag: true,
      children: { where: { standaloneItem: false }, select: { id: true, childCode: true, childName: true, activeFlag: true },
        orderBy: [{ displayOrder: "asc" }, { childCode: "asc" }] }
    },
    orderBy: { code: "asc" }
  });
  const eventIds = events.map(event => event.id);
  const [bankGroups, childBankGroups, carryGroups, expenseGroups, childExpenseGroups, wallets] = await Promise.all([
    eventIds.length ? prisma.bankTransaction.groupBy({
      by: ["eventCodeId"],
      where: { AND: [officialDonationTransactionWhere(), { eventCodeId: { in: eventIds } }] },
      _sum: { originalAmount: true }
    }) : [],
    eventIds.length ? prisma.bankTransaction.groupBy({
      by: ["eventCodeChildId"],
      where: { AND: [officialDonationTransactionWhere(), { eventCodeId: { in: eventIds }, eventCodeChildId: { not: null } }] },
      _sum: { originalAmount: true }
    }) : [],
    eventIds.length ? prisma.standardFundAllocation.groupBy({
      by: ["eventCodeId", "eventCodeChildId"],
      where: { eventCodeId: { in: eventIds } },
      _sum: { amountDelta: true }
    }) : [],
    eventIds.length ? prisma.bankTransaction.groupBy({
      by: ["eventCodeId"],
      where: { status: "FINALIZED", originalAmount: { lt: 0 }, reconciliationExcludedAt: null, eventCodeId: { in: eventIds } },
      _sum: { originalAmount: true }
    }) : [],
    eventIds.length ? prisma.bankTransaction.groupBy({
      by: ["eventCodeChildId"],
      where: { status: "FINALIZED", originalAmount: { lt: 0 }, reconciliationExcludedAt: null, eventCodeId: { in: eventIds }, eventCodeChildId: { not: null } },
      _sum: { originalAmount: true }
    }) : [],
    eventIds.length ? prisma.memberFlexibleWallet.groupBy({
      by: ["eventCodeId"],
      where: { eventCodeId: { in: eventIds }, walletType: "STANDARD" },
      _sum: { balance: true }
    }) : []
  ]);

  const bankByEvent = new Map<string, bigint>();
  const bankByChild = new Map<string, bigint>();
  const carryByEvent = new Map<string, bigint>();
  const carryByChild = new Map<string, bigint>();
  const expenseByEvent = new Map<string, bigint>();
  const expenseByChild = new Map<string, bigint>();
  const parkedByEvent = new Map<string, bigint>();

  for (const row of bankGroups) add(bankByEvent, row.eventCodeId, decimalStringToCents(row._sum.originalAmount?.toString() ?? "0"));
  for (const row of childBankGroups) add(bankByChild, row.eventCodeChildId, decimalStringToCents(row._sum.originalAmount?.toString() ?? "0"));
  for (const row of carryGroups) {
    const cents = decimalStringToCents(row._sum.amountDelta?.toString() ?? "0");
    add(carryByEvent, row.eventCodeId, cents);
    add(carryByChild, row.eventCodeChildId, cents);
  }
  for (const row of expenseGroups) add(expenseByEvent, row.eventCodeId, decimalStringToCents(row._sum.originalAmount?.toString() ?? "0") * -1n);
  for (const row of childExpenseGroups) add(expenseByChild, row.eventCodeChildId, decimalStringToCents(row._sum.originalAmount?.toString() ?? "0") * -1n);
  for (const row of wallets) add(parkedByEvent, row.eventCodeId, decimalStringToCents(row._sum.balance?.toString() ?? "0"));

  const eventRows = events.map(event => ({
    eventCodeId: event.id,
    code: event.code,
    eventName: event.eventName,
    activeFlag: event.activeFlag,
    bankDonation: money(bankByEvent, event.id),
    carryDonation: money(carryByEvent, event.id),
    expense: money(expenseByEvent, event.id),
    parkedWallet: money(parkedByEvent, event.id),
    children: event.children.map(child => ({
      eventCodeChildId: child.id,
      childCode: child.childCode,
      childName: child.childName,
      activeFlag: child.activeFlag,
      bankDonation: money(bankByChild, child.id),
      carryDonation: money(carryByChild, child.id),
      expense: money(expenseByChild, child.id)
    }))
  }));

  const sum = (pick: (row: typeof eventRows[number]) => string) =>
    centsToDecimal(eventRows.reduce((total, row) => total + decimalStringToCents(pick(row)), 0n));

  return {
    summary: {
      eventCount: eventRows.length,
      bankDonation: sum(row => row.bankDonation),
      carryDonation: sum(row => row.carryDonation),
      parkedWallet: sum(row => row.parkedWallet),
      expense: sum(row => row.expense)
    },
    events: eventRows,
    generatedAt: new Date()
  };
}
