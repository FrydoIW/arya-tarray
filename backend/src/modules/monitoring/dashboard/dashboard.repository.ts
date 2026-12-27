import type { Prisma } from "@prisma/client";
import { prisma } from "../../../lib/prisma.js";

export type DashboardPeriodRange = {
  periodStart: Date;
  periodEnd: Date;
};

function transactionPeriodWhere(range: DashboardPeriodRange): Prisma.BankTransactionWhereInput {
  return {
    reconciliationExcludedAt: null,
    statementUpload: { is: { status: { not: "WITHDRAWN" } } },
    transactionDate: {
      gte: range.periodStart,
      lt: range.periodEnd
    }
  };
}

function statementPeriodWhere(range: DashboardPeriodRange): Prisma.BankStatementUploadWhereInput {
  return {
    status: { not: "WITHDRAWN" },
    AND: [
      { periodFrom: { lt: range.periodEnd } },
      { periodTo: { gte: range.periodStart } }
    ]
  };
}

export async function loadDashboardPeriodSummary(range: DashboardPeriodRange) {
  const transactionWhere = transactionPeriodWhere(range);
  const statementWhere = statementPeriodWhere(range);

  const [
    totalStatements,
    totalTransactions,
    incoming,
    outgoing,
    completeTransactions,
    transactionStatusGroups,
    statementStatusGroups,
    rawTransactions
  ] = await Promise.all([
    prisma.bankStatementUpload.count({ where: statementWhere }),
    prisma.bankTransaction.count({ where: transactionWhere }),
    prisma.bankTransaction.aggregate({
      where: { AND: [transactionWhere, { originalAmount: { gt: 0 } }] },
      _sum: { originalAmount: true },
      _count: { _all: true }
    }),
    prisma.bankTransaction.aggregate({
      where: { AND: [transactionWhere, { originalAmount: { lt: 0 } }] },
      _sum: { originalAmount: true },
      _count: { _all: true }
    }),
    prisma.bankTransaction.count({
      where: { AND: [transactionWhere, { status: "FINALIZED" }] }
    }),
    prisma.bankTransaction.groupBy({
      by: ["status"],
      where: transactionWhere,
      _count: { _all: true }
    }),
    prisma.bankStatementUpload.groupBy({
      by: ["status"],
      where: statementWhere,
      _count: { _all: true }
    }),
    prisma.bankTransaction.findMany({
      where: { AND: [transactionWhere, { status: "RAW" }] },
      select: {
        transactionType: true,
        originalAmount: true,
        eventCodeId: true,
        eventCodeChildId: true,
        eventCampaignId: true,
        eventCode: { select: { eventType: true } },
        eventCodeChild: { select: { id: true, activeFlag: true, eventCodeId: true } }
      }
    })
  ]);

  const rawChildParentIds = [...new Set(rawTransactions.map((transaction) => transaction.eventCodeId).filter((value): value is string => Boolean(value)))];
  const rawChildren = rawChildParentIds.length
    ? await prisma.eventCodeChild.findMany({
        where: { eventCodeId: { in: rawChildParentIds } },
        select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true }
      })
    : [];

  return {
    totalStatements,
    totalTransactions,
    incomingAmount: incoming._sum.originalAmount,
    incomingTransactions: incoming._count._all,
    outgoingAmount: outgoing._sum.originalAmount,
    outgoingTransactions: outgoing._count._all,
    completeTransactions,
    transactionStatusGroups,
    statementStatusGroups,
    rawTransactions,
    rawChildren
  };
}

export async function loadDashboardTrendMonth(range: DashboardPeriodRange) {
  const where = transactionPeriodWhere(range);
  const [totalTransactions, incoming, outgoing] = await Promise.all([
    prisma.bankTransaction.count({ where }),
    prisma.bankTransaction.aggregate({
      where: { AND: [where, { originalAmount: { gt: 0 } }] },
      _sum: { originalAmount: true }
    }),
    prisma.bankTransaction.aggregate({
      where: { AND: [where, { originalAmount: { lt: 0 } }] },
      _sum: { originalAmount: true }
    })
  ]);

  return {
    totalTransactions,
    incomingAmount: incoming._sum.originalAmount,
    outgoingAmount: outgoing._sum.originalAmount
  };
}

const finalizedExpenseWhere = (range: DashboardPeriodRange): Prisma.BankTransactionWhereInput => ({
  AND: [
    transactionPeriodWhere(range),
    { status: "FINALIZED", originalAmount: { lt: 0 }, eventCodeId: { not: null } }
  ]
});

export async function loadTopFinalEvents(range: DashboardPeriodRange) {
  const incomeWhere = {
    AND: [
      transactionPeriodWhere(range),
      { status: "FINALIZED", originalAmount: { gt: 0 }, eventCodeId: { not: null } }
    ]
  };
  const expenseWhere = finalizedExpenseWhere(range);
  const [groups, childGroups, expenseGroups, childExpenseGroups] = await Promise.all([
    prisma.bankTransaction.groupBy({
      by: ["eventCodeId"],
      where: incomeWhere,
      _count: { _all: true },
      _sum: { originalAmount: true },
      orderBy: { _sum: { originalAmount: "desc" } }
    }),
    prisma.bankTransaction.groupBy({
      by: ["eventCodeChildId"],
      where: { AND: [incomeWhere, { eventCodeChildId: { not: null } }] },
      _count: { _all: true },
      _sum: { originalAmount: true },
      orderBy: { _sum: { originalAmount: "desc" } }
    }),
    prisma.bankTransaction.groupBy({
      by: ["eventCodeId"],
      where: expenseWhere,
      _count: { _all: true },
      _sum: { originalAmount: true }
    }),
    prisma.bankTransaction.groupBy({
      by: ["eventCodeChildId"],
      where: { AND: [expenseWhere, { eventCodeChildId: { not: null } }] },
      _count: { _all: true },
      _sum: { originalAmount: true }
    })
  ]);

  const ids = [...groups, ...expenseGroups]
    .map((group) => group.eventCodeId)
    .filter((value): value is string => Boolean(value));
  const childIds = [...childGroups, ...childExpenseGroups]
    .map((group) => group.eventCodeChildId)
    .filter((value): value is string => Boolean(value));

  const [eventCodes, children] = await Promise.all([
    ids.length
      ? prisma.eventCode.findMany({
          where: { id: { in: [...new Set(ids)] } },
          select: { id: true, code: true, eventName: true, category: true }
        })
      : Promise.resolve([]),
    childIds.length
      ? prisma.eventCodeChild.findMany({
          where: { id: { in: [...new Set(childIds)] } },
          select: { id: true, eventCodeId: true, childCode: true, childName: true }
        })
      : Promise.resolve([])
  ]);

  return { groups, childGroups, expenseGroups, childExpenseGroups, eventCodes, children };
}

export async function loadDashboardRecentActivityCandidates() {
  const [statementUploads, approvalHistory, transactionHistory] = await Promise.all([
    prisma.bankStatementUpload.findMany({
      where: { status: { not: "WITHDRAWN" } },
      select: {
        id: true,
        fileName: true,
        periodFrom: true,
        periodTo: true,
        uploadedAt: true,
        bankAccount: { select: { bankCode: true, accountNo: true } },
        uploadedBy: { select: { fullName: true } }
      },
      orderBy: [{ uploadedAt: "desc" }, { id: "desc" }],
      take: 8
    }),
    prisma.reconciliationApprovalHistory.findMany({
      where: { action: { in: ["SUBMITTED", "APPROVED", "REJECTED"] } },
      select: {
        id: true,
        action: true,
        actionAt: true,
        remark: true,
        actionBy: { select: { fullName: true } },
        approval: {
          select: {
            statementUpload: {
              select: {
                id: true,
                fileName: true,
                periodFrom: true,
                periodTo: true,
                bankAccount: { select: { bankCode: true, accountNo: true } }
              }
            }
          }
        }
      },
      orderBy: [{ actionAt: "desc" }, { id: "desc" }],
      take: 10
    }),
    prisma.bankTransactionHistory.findMany({
      where: {
        fieldName: { in: ["event_code_id", "remark"] },
        transaction: { is: { statementUpload: { is: { status: { not: "WITHDRAWN" } } } } }
      },
      select: {
        id: true,
        fieldName: true,
        changedAt: true,
        remark: true,
        changedBy: { select: { fullName: true } },
        transaction: {
          select: {
            id: true,
            referenceNo: true,
            description: true,
            statementUpload: {
              select: {
                id: true,
                periodFrom: true,
                periodTo: true,
                bankAccount: { select: { bankCode: true, accountNo: true } }
              }
            }
          }
        }
      },
      orderBy: [{ changedAt: "desc" }, { id: "desc" }],
      take: 8
    })
  ]);

  return { statementUploads, approvalHistory, transactionHistory };
}

export function loadDashboardViewer(userId: string) {
  return prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, fullName: true, email: true }
  });
}
