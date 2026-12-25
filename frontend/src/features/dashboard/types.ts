export type DashboardMetricValue = {
  value: number;
  changePercent: number | null;
};

export type DashboardMoneyMetricValue = {
  value: string;
  changePercent: number | null;
};

export type DashboardPeriodMode = "MONTH" | "DAY";

export type DashboardActivityType =
  | "STATEMENT_UPLOADED"
  | "APPROVAL_SUBMITTED"
  | "STATEMENT_FINALIZED"
  | "STATEMENT_RETURNED"
  | "INCOME_EDITED";

export interface DashboardSummary {
  viewer: {
    id: string;
    fullName: string;
    email: string;
  };
  filters: {
    periodMode: DashboardPeriodMode;
    month: string;
    date: string;
    monthLabel: string;
    periodLabel: string;
    comparisonLabel: string;
  };
  metrics: {
    totalStatements: DashboardMetricValue;
    totalTransactions: DashboardMetricValue;
    totalIncoming: DashboardMoneyMetricValue;
    totalOutgoing: DashboardMoneyMetricValue;
    completeTransactions: DashboardMetricValue;
  };
  itemSales: {
    confirmedPurchases: number;
    confirmedQuantity: number;
    confirmedAmount: string;
    pendingPurchases: number;
    reversedPurchases: number;
    items: Array<{ eventCodeChildId: string; childCode: string; childName: string; purchaseCount: number; quantity: number; amount: string; stockOnHand: number | null }>;
  };
  trend: Array<{
    month: string;
    label: string;
    transactions: number;
    incoming: string;
    outgoing: string;
  }>;
  transactionStatus: {
    draft: number;
    needsReview: number;
    pendingApproval: number;
    complete: number;
    total: number;
  };
  statementStatus: {
    draft: number;
    pendingApproval: number;
    complete: number;
    total: number;
  };
  eventGroups: Array<{
    category: string;
    transactionCount: number;
    totalAmount: string;
    expenseAmount: string;
    events: Array<{
      eventCodeId: string;
      code: string;
      eventName: string;
      transactionCount: number;
      totalAmount: string;
      expenseAmount: string;
      children: Array<{
        eventCodeChildId: string;
        childCode: string;
        childName: string;
        transactionCount: number;
        totalAmount: string;
        expenseAmount: string;
      }>;
    }>;
  }>;
  memberSummary: {
    linkedAmount: string;
    contributingMemberCount: number;
    linkedTransactionCount: number;
    linkedIdentityCount: number;
    unlinkedTransactionCount: number;
    unlinkedIdentityCount: number;
    unlinkedObservedAmount: string;
    unverifiedIdentityCount: number;
  };
  topMembers: Array<{
    memberId: string;
    memberCode: string;
    memberName: string;
    activeFlag: boolean;
    transactionCount: number;
    amount: string;
  }>;
  memberEventGroups: Array<{
    category: string;
    memberCount: number;
    transactionCount: number;
    amount: string;
    events: Array<{
      eventCodeId: string;
      eventCode: string;
      eventName: string;
      category: string;
      memberCount: number;
      transactionCount: number;
      amount: string;
      children: Array<{
        childCode: string;
        childName: string;
        memberCount: number;
        transactionCount: number;
        amount: string;
      }>;
    }>;
  }>;
  registrationFollowUp: {
    unverifiedIdentityCount: number;
    identities: Array<{
      memberIdentityId: string;
      accountName: string;
      firstSeenAt: string;
      lastSeenAt: string;
      transactionCount: number;
    }>;
  };
  recentActivities: Array<{
    id: string;
    type: DashboardActivityType;
    title: string;
    detail: string;
    actor: string;
    occurredAt: string;
  }>;
  lastUpdatedAt: string;
}
