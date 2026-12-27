import { Prisma } from "@prisma/client";
import { HttpError } from "../../../lib/http.js";
import { logStep } from "../../../middleware/request-trace.js";
import { prisma } from "../../../lib/prisma.js";
import { storedTransactionIsExpense, storedTransactionNeedsFinalEvent, storedTransactionRequiresClassification } from "../reconciliation-classification.js";
import { effectiveSenderName, validDonationSenderName } from "../sender-name.js";
import { loadActiveStatementApprovalConfigWithEligibleApprovers } from "../reconciliation-approval.js";
import { discoverMemberIdentities } from "../../member/member-identity/member-identity.service.js";
import { recordMemberIdentityHistory } from "../../member/member-identity/member-identity-history.js";
import { matchStatementDonors, uniqueDonor } from "./statement-donor.js";
import { memberTransaction } from "../../member/member-identity/member-transaction.js";
import { buildApprovalApproverSnapshot, LEGACY_APPROVAL_SNAPSHOT_MESSAGE } from "../../approval/sign-approval/approval-snapshot.domain.js";
import { canonicalDatabaseFingerprint, canonicalDuplicateSignature, matchDuplicateTransactions, signedAmountCents } from "./statement-upload.duplicate.js";
import { centsToDecimalString } from "./statement-upload.classifier.js";
import { normalizeAccountNumber } from "./statement-upload.parser.js";
import { assertCampaignClassification, campaignChildId, selectSingleEligibleCampaign } from "../campaign-classification.js";
import { resolveTimeBasedUnits, selectTimeBasedClassificationRule } from "../time-based-classification.js";
import {
  assertChildClassification,
  selectSingleEligibleChild,
  storedChildAttentionReason,
  storedChildNeedsAttention,
  type ChildOption,
  type ChildParent
} from "../event-child-classification.js";
import { assertStatementItemSalesReady, stageRawItemSalePurchase, synchronizeItemSaleTransaction } from "../../item-sale/item-sale.service.js";

const bankAccountSelect = {
  id: true,
  bankCode: true,
  bankName: true,
  accountNo: true,
  accountName: true,
  currencyCode: true,
  activeFlag: true
} as const;

const eventCodeSelect = {
  id: true,
  code: true,
  eventName: true,
  eventType: true,
  activeFlag: true,
  timeRule: { select: { unitAmount: true, durationMonths: true, activeFlag: true } }
} as const;

const eventCodeChildSelect = {
  id: true,
  eventCodeId: true,
  childCode: true,
  childName: true,
  activeFlag: true,
  standaloneItem: true,
  displayOrder: true,
  capacity: true,
  unitAmount: true,
  durationMonths: true,
  itemSaleConfig: { select: { unitPrice: true, stockOnHand: true, version: true } }
} as const;

const statementInclude = {
  bankAccount: { select: bankAccountSelect },
  uploadedBy: { select: { id: true, fullName: true } },
  approval: {
    select: {
      id: true,
      status: true,
      remark: true,
      submittedAt: true,
      decidedAt: true
    }
  },
  transactions: {
    include: {
      suggestedEventCode: { select: eventCodeSelect },
      eventCode: { select: eventCodeSelect },
      eventCodeChild: { select: eventCodeChildSelect },
      eventCampaign: { select: { id: true, campaignName: true } }
      ,draftMember: { select: { id: true, memberCode: true, memberName: true } }
      ,memberIdentity: { select: { member: { select: { id: true, memberCode: true, memberName: true } } } }
      ,itemSalePurchase: { select: { id: true, quantity: true, unitPriceSnapshot: true, totalAmount: true, paymentAmountSnapshot: true, status: true, resolutionReason: true } }
    },
    orderBy: [{ rowNo: "asc" as const }, { createdAt: "asc" as const }]
  }
} satisfies Prisma.BankStatementUploadInclude;

export function loadRawStatementsForSummary() {
  return prisma.bankStatementUpload.findMany({
    where: { status: "RAW" },
    select: {
      id: true,
      bankAccountId: true,
      fileName: true,
      periodFrom: true,
      periodTo: true,
      totalTransaction: true,
      status: true,
      uploadedAt: true,
      bankAccount: { select: bankAccountSelect },
      uploadedBy: { select: { id: true, fullName: true } },
      transactions: {
        select: {
          transactionType: true,
          originalAmount: true,
          senderName: true,
          operatorSenderName: true,
          reconciliationExcludedAt: true,
          eventCodeId: true,
          eventCodeChildId: true,
          eventCampaignId: true,
          eventCode: { select: { eventType: true } },
          eventCodeChild: { select: { id: true, activeFlag: true, eventCodeId: true } }
          ,itemSalePurchase: { select: { quantity: true, status: true } }
        }
      }
    },
    orderBy: [{ uploadedAt: "desc" }, { createdAt: "desc" }]
  });
}

export function buildOverlapCandidateWhere(current: { id: string; bankAccountId: string; periodFrom: Date; periodTo: Date }): Prisma.BankStatementUploadWhereInput {
  return {
    id: { not: current.id },
    bankAccountId: current.bankAccountId,
    status: { not: "WITHDRAWN" },
    periodFrom: { lte: current.periodTo },
    periodTo: { gte: current.periodFrom }
  };
}

export async function loadStatementUploadWorkspaceRecords(statementId?: string) {
  const [bankAccounts, activeEventCodes, campaigns, eventCodeChildren, rawStatements, currentStatement, duplicates] = await Promise.all([
    prisma.bankAccount.findMany({
      where: { activeFlag: true },
      select: bankAccountSelect,
      orderBy: [{ bankName: "asc" }, { accountNo: "asc" }]
    }),
    prisma.eventCode.findMany({
      where: { activeFlag: true },
      select: eventCodeSelect,
      orderBy: [{ code: "asc" }, { eventName: "asc" }]
    }),
    prisma.eventCampaign.findMany({
      where: { OR: [
        { activeFlag: true, eventCode: { activeFlag: true } },
        ...(statementId ? [{ transactions: { some: { statementUploadId: statementId } } }] : [])
      ] },
      select: { id: true, eventCodeId: true, eventCodeChildId: true, campaignName: true, startDate: true, endDate: true, activeFlag: true },
      orderBy: [{ startDate: "desc" }, { campaignName: "asc" }]
    }),
    prisma.eventCodeChild.findMany({
      where: { OR: [
        { activeFlag: true, eventCode: { activeFlag: true } },
        ...(statementId ? [{ transactions: { some: { statementUploadId: statementId } } }] : [])
      ] },
      select: eventCodeChildSelect,
      orderBy: [{ displayOrder: "asc" }, { childCode: "asc" }, { childName: "asc" }]
    }),
    loadRawStatementsForSummary(),
    statementId
      ? prisma.bankStatementUpload.findFirst({ where: { id: statementId, status: "RAW" }, include: statementInclude })
      : Promise.resolve(null),
    statementId
      ? prisma.bankStatementUploadDuplicate.findMany({
          where: { OR: [
            { importedBankTransaction: { is: { statementUploadId: statementId } } },
            { matchedStatementUploadId: statementId }
          ] },
          select: {
            id: true, matchType: true, resolutionStatus: true, resolutionReason: true, resolvedAt: true,
            sourceTransactionNo: true, sourceWorksheetRow: true, sourceSheetName: true, transactionDate: true,
            transactionType: true, referenceNo: true, senderName: true, sourceDescription: true, originalAmount: true,
            branchCode: true, runningBalance: true,
            signatureHash: true, matchedStatementUploadId: true, matchedBankTransactionId: true, importedBankTransactionId: true,
            matchedBankTransaction: { select: {
              id: true, rowNo: true, transactionDate: true, transactionType: true, referenceNo: true, senderName: true,
              description: true, originalAmount: true, branchCode: true, runningBalance: true, status: true, statementUploadId: true,
              statementUpload: { select: { fileName: true } }
            } },
            importedBankTransaction: { select: {
              id: true, rowNo: true, transactionDate: true, transactionType: true, referenceNo: true, senderName: true,
              description: true, originalAmount: true, branchCode: true, runningBalance: true, status: true, statementUploadId: true,
              statementUpload: { select: { fileName: true } }
            } },
            resolvedBy: { select: { id: true, fullName: true } },
            uploadAttempt: { select: { fileName: true } }
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }]
        })
      : Promise.resolve([])
  ]);

  const overlappingStatements = currentStatement?.periodFrom && currentStatement.periodTo
    ? await prisma.bankStatementUpload.findMany({
        where: buildOverlapCandidateWhere({
          id: currentStatement.id,
          bankAccountId: currentStatement.bankAccountId,
          periodFrom: currentStatement.periodFrom,
          periodTo: currentStatement.periodTo
        }),
        select: { id: true, fileName: true, periodFrom: true, periodTo: true, status: true },
        orderBy: [{ periodFrom: "asc" }, { uploadedAt: "asc" }]
      })
    : [];

  const donorMatches = await matchStatementDonors(prisma,
    currentStatement?.transactions.map(row => effectiveSenderName(row)) ?? []);
  return { bankAccounts, activeEventCodes, campaigns, eventCodeChildren, rawStatements, currentStatement, overlappingStatements, duplicates, donorMatches };
}

export function searchStatementDonors(search: string) {
  return prisma.member.findMany({ where: { activeFlag: true, ...(search ? { OR: [
    { memberName: { contains: search } }, { memberCode: { contains: search } }
  ] } : {}) }, select: { id: true, memberCode: true, memberName: true },
  orderBy: [{ memberName: "asc" }, { id: "asc" }], take: 25 });
}

export async function updateDraftDonor(input: { statementId: string; transactionId: string; memberId: string | null; userId: string }) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT statement_upload_id FROM arya_bank_statement_upload
      WHERE statement_upload_id = ${input.statementId} FOR UPDATE`;
    const row = await tx.bankTransaction.findFirst({ where: { id: input.transactionId, statementUploadId: input.statementId },
      include: { statementUpload: { select: { status: true } } } });
    if (!row) throw new HttpError(404, "Transaction not found in this statement.");
    if (row.statementUpload.status !== "RAW" || row.reconciliationExcludedAt || !storedTransactionRequiresClassification(row))
      throw new HttpError(409, "Donor selection is available only for active income draft rows.");
    if (input.memberId) {
      const member = await tx.member.findFirst({ where: { id: input.memberId, activeFlag: true }, select: { id: true } });
      if (!member) throw new HttpError(400, "Select an active donor.");
    }
    if (row.draftMemberSelectionSource === "MANUAL" && row.draftMemberId === input.memberId) return;
    await tx.bankTransaction.update({ where: { id: row.id },
      data: { draftMemberId: input.memberId, draftMemberSelectionSource: "MANUAL" } });
    await tx.bankTransactionHistory.create({ data: { bankTransactionId: row.id, fieldName: "draft_donor",
      oldValue: row.draftMemberId, newValue: input.memberId,
      remark: "Donor selected during Statement Upload review", changedById: input.userId } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export function loadChildrenForParents(parentIds: string[]): Promise<ChildOption[]> {
  if (parentIds.length === 0) return Promise.resolve([]);
  return prisma.eventCodeChild.findMany({
    where: { eventCodeId: { in: parentIds } },
    select: eventCodeChildSelect
  });
}

export function findActiveBankAccount(bankAccountId: string) {
  return prisma.bankAccount.findFirst({
    where: { id: bankAccountId, activeFlag: true },
    select: bankAccountSelect
  });
}

export function listActiveEventCodesForClassification() {
  return prisma.eventCode.findMany({
    where: { activeFlag: true },
    select: eventCodeSelect,
    orderBy: { code: "asc" }
  });
}

export type PersistParsedStatementInput = {
  bankAccountId: string;
  sourceAccountNo: string;
  fileName: string;
  sourceFileFormat: "CSV" | "XLSX";
  sourceCurrencyCode: string | null;
  sourceOpeningBalance: string | null;
  sourceClosingBalance: string | null;
  periodFrom: Date;
  periodTo: Date;
  totalTransaction: number;
  totalCredit: string;
  totalDebit: string;
  uploadedById: string;
  transactions: Array<{
    sourceTransactionNo: number;
    sourceWorksheetRow: number | null;
    sourceSheetName: string | null;
    transactionDate: Date;
    transactionType: string;
    referenceNo: string | null;
    senderName: string | null;
    description: string | null;
    originalAmount: string;
    branchCode: string | null;
    runningBalance: string | null;
    suffixCode: string | null;
    suggestedEventCodeId: string | null;
    eventCodeId: string | null;
    baseAmount: string;
  }>;
};

export type PersistParsedStatementResult = {
  attemptId: string;
  statementId: string | null;
  sourceTransactionCount: number;
  importedTransactionCount: number;
  duplicateTransactionCount: number;
  possibleDuplicateTransactionCount: number;
  sourceTotalCredit: string;
  sourceTotalDebit: string;
  importedTotalCredit: string;
  importedTotalDebit: string;
  duplicates: Array<{
    matchedStatementUploadId: string;
    matchedStatementFileName: string | null;
    matchedBankTransactionId: string;
    sourceTransactionNo: number;
    sourceWorksheetRow: number | null;
    sourceSheetName: string | null;
    transactionDate: string | null;
    transactionType: string | null;
    referenceNo: string | null;
    senderName: string | null;
    description: string | null;
    originalAmount: string;
    branchCode: string | null;
    runningBalance: string | null;
    signatureHash: string;
    matchType: "EXACT" | "POSSIBLE";
    resolutionStatus: "CONFIRMED" | "PENDING_REVIEW";
  }>;
};

export async function persistParsedStatement(input: PersistParsedStatementInput): Promise<PersistParsedStatementResult> {
  const validEmptyEvidence = input.sourceFileFormat === "CSV" && input.transactions.length === 0
    && input.totalTransaction === 0 && input.totalCredit === "0.00" && input.totalDebit === "0.00"
    && input.sourceOpeningBalance != null && input.sourceOpeningBalance === input.sourceClosingBalance
    && input.sourceCurrencyCode != null;
  if (input.transactions.length === 0 && !validEmptyEvidence) {
    throw new HttpError(400, "An empty statement requires verified CSV account, currency, period, and equal opening and closing footers.");
  }
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        const [lockedAccount] = await tx.$queryRaw<Array<{ account_no: string; currency_code: string }>>`
          SELECT account_no, currency_code FROM arya_bank_account WHERE bank_account_id = ${input.bankAccountId} AND active_flag = TRUE FOR UPDATE
        `;
        if (!lockedAccount) {
          throw new HttpError(400, "Selected bank account is inactive or no longer available.");
        }
        if (normalizeAccountNumber(lockedAccount.account_no) !== normalizeAccountNumber(input.sourceAccountNo)
          || (input.sourceCurrencyCode && lockedAccount.currency_code !== input.sourceCurrencyCode)) {
          throw new HttpError(400, "Statement account number or currency does not match the selected bank account.");
        }

        const minDate = input.periodFrom;
        const maxDate = input.periodTo;

        const existingStatements = await tx.bankStatementUpload.findMany({
          where: { bankAccountId: input.bankAccountId, status: { not: "WITHDRAWN" } },
          select: { id: true, fileName: true }
        });
        const statementIds = existingStatements.map((statement) => statement.id);
        const fileNameByStatementId = new Map(existingStatements.map((statement) => [statement.id, statement.fileName]));

        const existingEvidence = statementIds.length ? await tx.bankTransaction.findMany({
          where: {
            statementUploadId: { in: statementIds },
            sourceType: "BANK",
            transactionDate: { gte: minDate, lte: maxDate }
          },
          select: {
            id: true,
            statementUploadId: true,
            transactionDate: true,
            transactionType: true,
            referenceNo: true,
            senderName: true,
            description: true,
            originalAmount: true,
            branchCode: true,
            runningBalance: true
          },
          orderBy: { id: "asc" }
        }) : [];

        const { exactDuplicates, possibleDuplicates, newRows } = matchDuplicateTransactions(input.transactions, existingEvidence);
        const existingEmpty = validEmptyEvidence ? await tx.bankStatementUploadAttempt.findFirst({ where: {
          bankAccountId: input.bankAccountId, sourceFileFormat: "CSV", sourceTotalTransaction: 0,
          sourcePeriodFrom: input.periodFrom, sourcePeriodTo: input.periodTo,
          sourceCurrencyCode: input.sourceCurrencyCode,
          sourceOpeningBalance: new Prisma.Decimal(input.sourceOpeningBalance!),
          sourceClosingBalance: new Prisma.Decimal(input.sourceClosingBalance!),
          statementUpload: { is: { status: { not: "WITHDRAWN" }, totalTransaction: 0 } }
        }, select: { id: true } }) : null;

        const attemptRecord = await tx.bankStatementUploadAttempt.create({
          data: {
            bankAccountId: input.bankAccountId,
            fileName: input.fileName,
            sourceTotalTransaction: input.totalTransaction,
            sourceTotalCredit: new Prisma.Decimal(input.totalCredit),
            sourceTotalDebit: new Prisma.Decimal(input.totalDebit),
            sourceFileFormat: input.sourceFileFormat,
            sourcePeriodFrom: input.periodFrom,
            sourcePeriodTo: input.periodTo,
            sourceCurrencyCode: input.sourceCurrencyCode,
            sourceOpeningBalance: input.sourceOpeningBalance,
            sourceClosingBalance: input.sourceClosingBalance,
            importedTransactionCount: newRows.length,
            duplicateTransactionCount: exactDuplicates.length,
            uploadedById: input.uploadedById
          },
          select: { id: true }
        });

        let statement: { id: string } | null = null;
        const importedBySourceNo = new Map<number, string>();
        let importedCreditCents = 0n;
        let importedDebitCents = 0n;
        if (newRows.length > 0 || (validEmptyEvidence && !existingEmpty)) {
          for (const transaction of newRows) {
            const cents = signedAmountCents(transaction.originalAmount);
            if (cents >= 0n) importedCreditCents += cents;
            else importedDebitCents += -cents;
          }

          const createdStatement = await tx.bankStatementUpload.create({
            data: {
              bankAccountId: input.bankAccountId,
              fileName: input.fileName,
              periodFrom: input.periodFrom,
              periodTo: input.periodTo,
              totalTransaction: newRows.length,
              totalCredit: new Prisma.Decimal(centsToDecimalString(importedCreditCents)),
              totalDebit: new Prisma.Decimal(centsToDecimalString(importedDebitCents)),
              status: "RAW",
              uploadedById: input.uploadedById
            },
            select: { id: true }
          });
          statement = createdStatement;

          const classifiedEventCodeIds = [...new Set(newRows.flatMap((transaction) => transaction.eventCodeId ? [transaction.eventCodeId] : []))];
          const classifiedEventCodes = classifiedEventCodeIds.length ? await tx.eventCode.findMany({
            where: { id: { in: classifiedEventCodeIds } },
            select: { id: true, eventType: true, activeFlag: true }
          }) : [];
          const campaignEventCodeIds = classifiedEventCodes.filter((eventCode) => eventCode.eventType === "CAMPAIGN").map((eventCode) => eventCode.id);
          const campaigns = campaignEventCodeIds.length ? await tx.eventCampaign.findMany({
            where: { eventCodeId: { in: campaignEventCodeIds } },
            select: { id: true, eventCodeId: true, eventCodeChildId: true, activeFlag: true, startDate: true, endDate: true }
          }) : [];
          const classifiedEventCodeById = new Map(classifiedEventCodes.map((eventCode) => [eventCode.id, eventCode]));
          const childRecords = classifiedEventCodeIds.length ? await tx.eventCodeChild.findMany({
            where: { eventCodeId: { in: classifiedEventCodeIds } },
            select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true, displayOrder: true }
          }) : [];
          const childrenByParent = new Map<string, typeof childRecords>();
          for (const child of childRecords) {
            const group = childrenByParent.get(child.eventCodeId) ?? [];
            group.push(child);
            childrenByParent.set(child.eventCodeId, group);
          }

          if (newRows.length > 0) await tx.bankTransaction.createMany({
            data: newRows.map((transaction) => ({
              statementUploadId: createdStatement.id,
              rowNo: transaction.sourceTransactionNo,
              transactionDate: transaction.transactionDate,
              transactionType: transaction.transactionType,
              referenceNo: transaction.referenceNo,
              senderName: transaction.senderName,
              description: transaction.description,
              originalAmount: new Prisma.Decimal(transaction.originalAmount),
              sourceWorksheetRow: input.sourceFileFormat === "CSV" ? transaction.sourceWorksheetRow : null,
              branchCode: transaction.branchCode,
              runningBalance: transaction.runningBalance,
              evidenceFingerprint: canonicalDatabaseFingerprint(input.bankAccountId, transaction),
              suffixCode: transaction.suffixCode,
              suggestedEventCodeId: transaction.suggestedEventCodeId,
              eventCodeId: transaction.eventCodeId,
              eventCodeChildId: (() => {
                const selectedCampaignId = selectSingleEligibleCampaign({ eventCode: transaction.eventCodeId ? classifiedEventCodeById.get(transaction.eventCodeId) ?? null : null, campaigns, transactionDate: transaction.transactionDate });
                return selectedCampaignId ? campaigns.find(campaign => campaign.id === selectedCampaignId)?.eventCodeChildId ?? null
                  : selectSingleEligibleChild(transaction.eventCodeId ? classifiedEventCodeById.get(transaction.eventCodeId) ?? null : null,
                    transaction.eventCodeId ? childrenByParent.get(transaction.eventCodeId) ?? [] : []);
              })(),
              eventCampaignId: selectSingleEligibleCampaign({
                eventCode: transaction.eventCodeId ? classifiedEventCodeById.get(transaction.eventCodeId) ?? null : null,
                campaigns,
                transactionDate: transaction.transactionDate
              }),
              baseAmount: new Prisma.Decimal(transaction.baseAmount),
              status: "RAW"
            }))
          });

          const importedRows = await tx.bankTransaction.findMany({ where: { statementUploadId: createdStatement.id }, select: { id: true, rowNo: true } });
          importedRows.forEach(row => { if (row.rowNo !== null) importedBySourceNo.set(row.rowNo, row.id); });

          await tx.bankAccount.updateMany({
            where: {
              id: input.bankAccountId,
              openingBalanceLockedAt: null
            },
            data: { openingBalanceLockedAt: new Date() }
          });

          await tx.bankStatementUploadAttempt.update({
            where: { id: attemptRecord.id },
            data: { statementUploadId: createdStatement.id }
          });
        }

        const duplicateEvidence = [
          ...exactDuplicates.map(item => ({ ...item, matchType: "EXACT" as const, resolutionStatus: "CONFIRMED" as const })),
          ...possibleDuplicates.map(item => ({ ...item, matchType: "POSSIBLE" as const, resolutionStatus: "PENDING_REVIEW" as const }))
        ];
        const resolveMatched = (matched: (typeof duplicateEvidence)[number]["matched"]) => matched.kind === "EXISTING"
          ? { statementUploadId: matched.row.statementUploadId, bankTransactionId: matched.row.id }
          : { statementUploadId: statement!.id, bankTransactionId: importedBySourceNo.get(matched.row.sourceTransactionNo)! };

        if (duplicateEvidence.length > 0) {
          await tx.bankStatementUploadDuplicate.createMany({
            data: duplicateEvidence.map(({ incoming, matched, matchType, resolutionStatus }) => {
              const target = resolveMatched(matched);
              return {
              uploadAttemptId: attemptRecord.id,
              matchedStatementUploadId: target.statementUploadId,
              matchedBankTransactionId: target.bankTransactionId,
              importedBankTransactionId: matchType === "POSSIBLE" ? importedBySourceNo.get(incoming.sourceTransactionNo) ?? null : null,
              sourceTransactionNo: incoming.sourceTransactionNo,
              sourceWorksheetRow: incoming.sourceWorksheetRow,
              sourceSheetName: incoming.sourceSheetName,
              transactionDate: incoming.transactionDate,
              transactionType: incoming.transactionType,
              referenceNo: incoming.referenceNo,
              senderName: incoming.senderName,
              sourceDescription: incoming.description,
              branchCode: incoming.branchCode,
              runningBalance: incoming.runningBalance,
              originalAmount: new Prisma.Decimal(incoming.originalAmount),
              signatureHash: canonicalDuplicateSignature(incoming),
              matchType,
              resolutionStatus
            }; })
          });
        }

        const statementResult: PersistParsedStatementResult = {
          attemptId: attemptRecord.id,
          statementId: statement?.id ?? null,
          sourceTransactionCount: input.totalTransaction,
          importedTransactionCount: newRows.length,
          duplicateTransactionCount: exactDuplicates.length,
          possibleDuplicateTransactionCount: possibleDuplicates.length,
          sourceTotalCredit: input.totalCredit,
          sourceTotalDebit: input.totalDebit,
          importedTotalCredit: centsToDecimalString(importedCreditCents),
          importedTotalDebit: centsToDecimalString(importedDebitCents),
          duplicates: duplicateEvidence.map(({ incoming, matched, matchType, resolutionStatus }) => {
            const target = resolveMatched(matched);
            return {
            matchedStatementUploadId: target.statementUploadId,
            matchedStatementFileName: matched.kind === "EXISTING" ? fileNameByStatementId.get(target.statementUploadId) ?? null : input.fileName,
            matchedBankTransactionId: target.bankTransactionId,
            sourceTransactionNo: incoming.sourceTransactionNo,
            sourceWorksheetRow: incoming.sourceWorksheetRow,
            sourceSheetName: incoming.sourceSheetName,
            transactionDate: incoming.transactionDate ? incoming.transactionDate.toISOString().slice(0, 10) : null,
            transactionType: incoming.transactionType,
            referenceNo: incoming.referenceNo,
            senderName: incoming.senderName,
            description: incoming.description,
            originalAmount: incoming.originalAmount,
            branchCode: incoming.branchCode,
            runningBalance: incoming.runningBalance,
            signatureHash: canonicalDuplicateSignature(incoming),
            matchType,
            resolutionStatus
          }; })
        };
        return statementResult;
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        // Concurrent imports for the same bank account serialize on its row.
        timeout: 30_000
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError)) throw error;
      const mysqlCode = String(error.meta?.code);
      const conflict = error.code === "P2034" || (error.code === "P2010" && mysqlCode === "1213");
      if (conflict && attempt < 4) continue;
      if (conflict || ["P2024", "P2028"].includes(error.code) || (error.code === "P2010" && mysqlCode === "1205")) {
        throw new HttpError(503, "Statement import is temporarily busy. Use Reload to check the draft list before trying again.");
      }
      throw error;
    }
  }

  throw new Error("Statement persistence retry limit reached");
}

export async function resolveStatementDuplicateAtomic(input: {
  statementId: string;
  duplicateId: string;
  decision: "DISTINCT" | "DUPLICATE";
  reason: string;
  userId: string;
}) {
  const reason = input.reason.trim();
  if (reason.length < 3) throw new HttpError(400, "A duplicate decision reason of at least 3 characters is required.");
  return prisma.$transaction(async (tx) => {
    const statementRows = await tx.$queryRaw<Array<{ statement_upload_id: string }>>`
      SELECT statement_upload_id FROM arya_bank_statement_upload WHERE statement_upload_id = ${input.statementId} FOR UPDATE
    `;
    if (statementRows.length === 0) throw new HttpError(404, "Statement not found");
    const statement = await tx.bankStatementUpload.findUniqueOrThrow({
      where: { id: input.statementId },
      select: { id: true, status: true, totalTransaction: true, totalCredit: true, totalDebit: true }
    });
    if (statement.status !== "RAW") throw new HttpError(409, "Duplicate decisions are only allowed while the statement is a Draft.");

    const duplicateRows = await tx.$queryRaw<Array<{ duplicate_id: string }>>`
      SELECT duplicate_id FROM arya_bank_statement_upload_duplicate WHERE duplicate_id = ${input.duplicateId} FOR UPDATE
    `;
    if (duplicateRows.length === 0) throw new HttpError(404, "Duplicate record not found");
    const duplicate = await tx.bankStatementUploadDuplicate.findUniqueOrThrow({
      where: { id: input.duplicateId },
      include: {
        importedBankTransaction: { select: { id: true, statementUploadId: true, originalAmount: true, reconciliationExcludedAt: true, itemSalePurchase: { select: { id: true } } } },
        matchedBankTransaction: { select: { id: true, statementUploadId: true } }
      }
    });
    const belongs = duplicate.importedBankTransaction?.statementUploadId === input.statementId
      || duplicate.matchedStatementUploadId === input.statementId
      || duplicate.matchedBankTransaction.statementUploadId === input.statementId;
    if (!belongs) throw new HttpError(404, "Duplicate record does not belong to this statement");
    if (duplicate.matchType !== "POSSIBLE") throw new HttpError(409, "Only POSSIBLE duplicates require a manual decision.");
    if (duplicate.resolutionStatus !== "PENDING_REVIEW") {
      if (duplicate.resolutionStatus === input.decision) return duplicate;
      throw new HttpError(409, `This duplicate was already resolved as ${duplicate.resolutionStatus}. Reload the workspace.`);
    }

    const now = new Date();
    if (input.decision === "DUPLICATE") {
      const imported = duplicate.importedBankTransaction;
      if (!imported || imported.statementUploadId !== input.statementId) {
        throw new HttpError(409, "The incoming transaction for this duplicate is not part of the selected statement.");
      }
      if (imported.reconciliationExcludedAt) throw new HttpError(409, "The incoming transaction is already excluded.");
      const amount = imported.originalAmount;
      const nextCredit = amount.greaterThan(0) ? statement.totalCredit.minus(amount) : statement.totalCredit;
      const nextDebit = amount.lessThan(0) ? statement.totalDebit.minus(amount.abs()) : statement.totalDebit;
      if (nextCredit.lessThan(0) || nextDebit.lessThan(0)) {
        throw new HttpError(409, "Duplicate exclusion would make the statement totals negative. Reload and verify the draft.");
      }
      await tx.bankTransaction.update({
        where: { id: imported.id },
        data: {
          reconciliationExcludedAt: now,
          reconciliationExcludedById: input.userId,
          exclusionCategory: "INVALID_DUPLICATE",
          reconciliationExclusionReason: `Duplicate of ${duplicate.matchedBankTransactionId}: ${reason}`
        }
      });
      await tx.bankTransactionHistory.create({ data: {
        bankTransactionId: imported.id,
        fieldName: "reconciliation_excluded_at",
        oldValue: null,
        newValue: now.toISOString(),
        remark: `Duplicate resolution: ${reason}`,
        changedAt: now,
        changedById: input.userId
      } });
      if (imported.itemSalePurchase) {
        await synchronizeItemSaleTransaction(tx, imported.id, input.userId, {
          reason: `Duplicate resolved by admin: ${reason}`
        });
      }
      await tx.bankStatementUpload.update({
        where: { id: statement.id },
        data: {
          totalCredit: nextCredit,
          totalDebit: nextDebit,
          totalTransaction: Math.max(0, statement.totalTransaction - 1)
        }
      });
    } else {
      const imported = duplicate.importedBankTransaction;
      if (imported) {
        await tx.bankTransactionHistory.create({ data: {
          bankTransactionId: imported.id,
          fieldName: "duplicate_resolution",
          oldValue: "PENDING_REVIEW",
          newValue: "DISTINCT",
          remark: `Admin kept as distinct: ${reason}`,
          changedAt: now,
          changedById: input.userId
        } });
      }
    }

    return tx.bankStatementUploadDuplicate.update({
      where: { id: duplicate.id },
      data: {
        resolutionStatus: input.decision,
        resolutionReason: reason,
        resolvedAt: now,
        resolvedById: input.userId
      }
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export function resolveRemarkUpdate(current: string | null, incoming: string | undefined) {
  const next = incoming === undefined ? current : incoming.trim() || null;
  return { next: next ?? null, changed: (current ?? null) !== (next ?? null) };
}

export async function updateTransactionSenderNameAtomic(input: {
  statementId: string; transactionId: string; senderName: string | null; reason: string; userId: string;
}) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT statement_upload_id FROM arya_bank_statement_upload
      WHERE statement_upload_id = ${input.statementId} FOR UPDATE`;
    const current = await tx.bankTransaction.findFirst({
      where: { id: input.transactionId, statementUploadId: input.statementId },
      include: { statementUpload: { select: { status: true } } }
    });
    if (!current) throw new HttpError(404, "Bank transaction not found in the selected statement.");
    if (current.statementUpload.status !== "RAW" || current.reconciliationExcludedAt)
      throw new HttpError(409, "Sender name can only be edited on an active Draft transaction.");
    if (!storedTransactionRequiresClassification(current))
      throw new HttpError(400, "Sender name correction applies only to donation income requiring classification.");
    if (input.senderName !== null && !validDonationSenderName(input.senderName))
      throw new HttpError(400, "Enter a real sender name; generic QRIS or anonymous placeholders are not valid.");
    const next = input.senderName?.replace(/\s+/g, " ").trim() ?? null;
    if (current.operatorSenderName === next) return current;
    const updated = await tx.bankTransaction.update({ where: { id: current.id }, data: { operatorSenderName: next } });
    await tx.bankTransactionHistory.create({ data: { bankTransactionId: current.id,
      fieldName: "operator_sender_name", oldValue: current.operatorSenderName, newValue: next,
      remark: input.reason.trim(), changedById: input.userId } });
    return updated;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function updateTransactionFinalEventAtomic(input: {
  statementId: string;
  transactionId: string;
  eventCodeId: string | null;
  eventCodeChildId?: string | null;
  eventCampaignId?: string | null;
  itemSaleQuantity?: number | null;
  remark?: string;
  userId: string;
}) {
  return prisma.$transaction(async (tx) => {
    const current = await tx.bankTransaction.findFirst({
      where: { id: input.transactionId, statementUploadId: input.statementId },
      include: {
        statementUpload: { select: { id: true, status: true } },
        suggestedEventCode: { select: eventCodeSelect },
        eventCode: { select: eventCodeSelect },
        eventCodeChild: { select: eventCodeChildSelect },
        eventCampaign: { select: { id: true, campaignName: true } },
        draftMember: { select: { id: true, memberCode: true, memberName: true } },
        memberIdentity: { select: { member: { select: { id: true, memberCode: true, memberName: true } } } },
        itemSalePurchase: true
      }
    });

    if (!current) throw new HttpError(404, "Bank transaction not found in the selected statement");
    if (current.statementUpload.status !== "RAW") {
      throw new HttpError(409, "This statement is no longer a Draft. Reload the Statement Upload workspace.");
    }
    if (current.reconciliationExcludedAt) {
      throw new HttpError(409, "This transaction was excluded by duplicate resolution and cannot be classified again.");
    }
    const incoming = storedTransactionRequiresClassification(current);
    const expense = storedTransactionIsExpense(current);
    if (!incoming && !expense && input.eventCodeId) {
      throw new HttpError(400, "Final Event is not applicable to this bank transaction.");
    }
    if (expense && (input.eventCampaignId || input.itemSaleQuantity != null)) {
      throw new HttpError(400, "Expense classification accepts a Final Event and an optional Child.");
    }

    let effectiveChildId: string | null = null;
    if (input.eventCodeId) {
      const eventCode = await tx.eventCode.findFirst({
        where: { id: input.eventCodeId, activeFlag: true },
        select: { id: true, eventType: true, activeFlag: true, timeRule: { select: { unitAmount: true, durationMonths: true, activeFlag: true } } }
      });
      if (!eventCode) throw new HttpError(400, "The selected Final Event is inactive or no longer available.");
      const children = incoming || input.eventCodeChildId ? await tx.eventCodeChild.findMany({
        where: { eventCodeId: eventCode.id },
        select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true, displayOrder: true, capacity: true, unitAmount: true, durationMonths: true }
      }) : [];
      const childId = input.eventCodeChildId ?? null;
      const child = childId ? children.find((item) => item.id === childId) ?? null : null;
      assertChildClassification({
        eventCode,
        childId,
        child,
        children,
        requiresClassification: incoming || (expense && childId != null),
        requireComplete: false,
        historicalChildId: current.eventCodeId === input.eventCodeId ? current.eventCodeChildId : null
      });
      effectiveChildId = incoming ? childId ?? selectSingleEligibleChild(eventCode, children) : childId;
      const campaign = input.eventCampaignId ? await tx.eventCampaign.findUnique({
        where: { id: input.eventCampaignId },
        select: { id: true, eventCodeId: true, eventCodeChildId: true, activeFlag: true, startDate: true, endDate: true }
      }) : null;
      assertCampaignClassification({
        eventCode,
        campaignId: input.eventCampaignId ?? null,
        campaign,
        transactionDate: current.transactionDate,
        requiresClassification: incoming,
        requireComplete: false,
        historicalCampaignId: current.eventCodeId === input.eventCodeId ? current.eventCampaignId : null
      });
      if (incoming && campaign) effectiveChildId = campaignChildId(campaign, childId);
      if (incoming && (effectiveChildId || children.length === 0)) {
        const effectiveChild = children.find(item => item.id === effectiveChildId) ?? null;
        resolveTimeBasedUnits({ eventCode, rule: selectTimeBasedClassificationRule(eventCode, effectiveChild),
          transaction: current, requiresClassification: true });
      }
    } else {
      if (input.eventCodeChildId) {
        throw new HttpError(400, "Child requires a Final Event");
      }
      if (input.eventCampaignId) {
        throw new HttpError(400, "Campaign requires a Final Event");
      }
    }

    const remarkUpdate = resolveRemarkUpdate(current.remark, input.remark);
    const sameClassification = current.eventCodeId === input.eventCodeId
      && current.eventCodeChildId === effectiveChildId
      && current.eventCampaignId === (input.eventCampaignId ?? null)
      && !remarkUpdate.changed;
    const effectiveItemSaleQuantity = input.itemSaleQuantity === undefined
      ? current.itemSalePurchase?.quantity ?? null
      : input.itemSaleQuantity;
    if (sameClassification && (current.itemSalePurchase?.quantity ?? null) === effectiveItemSaleQuantity) return current;

    const updated = await tx.bankTransaction.update({
      where: { id: current.id },
      data: {
        eventCodeId: input.eventCodeId,
        eventCodeChildId: effectiveChildId,
        eventCampaignId: input.eventCampaignId ?? null,
        remark: remarkUpdate.next
      },
      include: {
        statementUpload: { select: { id: true, status: true } },
        suggestedEventCode: { select: eventCodeSelect },
        eventCode: { select: eventCodeSelect },
        eventCodeChild: { select: eventCodeChildSelect },
        eventCampaign: { select: { id: true, campaignName: true } },
        draftMember: { select: { id: true, memberCode: true, memberName: true } },
        memberIdentity: { select: { member: { select: { id: true, memberCode: true, memberName: true } } } },
        itemSalePurchase: true
      }
    });

    if (current.eventCodeId !== input.eventCodeId) await tx.bankTransactionHistory.create({
      data: {
        bankTransactionId: current.id,
        fieldName: "event_code_id",
        oldValue: current.eventCodeId,
        newValue: input.eventCodeId,
        remark: input.remark ?? null,
        changedById: input.userId
      }
    });
    if (current.eventCodeChildId !== effectiveChildId) await tx.bankTransactionHistory.create({
      data: {
        bankTransactionId: current.id,
        fieldName: "event_code_child_id",
        oldValue: current.eventCodeChildId,
        newValue: effectiveChildId,
        remark: input.remark ?? null,
        changedById: input.userId
      }
    });
    if (current.eventCampaignId !== (input.eventCampaignId ?? null)) await tx.bankTransactionHistory.create({
      data: {
        bankTransactionId: current.id,
        fieldName: "event_campaign_id",
        oldValue: current.eventCampaignId,
        newValue: input.eventCampaignId ?? null,
        remark: input.remark ?? null,
        changedById: input.userId
      }
    });
    if (remarkUpdate.changed) await tx.bankTransactionHistory.create({
      data: {
        bankTransactionId: current.id,
        fieldName: "remark",
        oldValue: current.remark ?? null,
        newValue: remarkUpdate.next,
        remark: null,
        changedById: input.userId
      }
    });

    if (expense) return updated;
    if (updated.eventCode?.eventType === "ITEM_SALE") {
      // Selecting a Child before entering quantity must persist the
      // classification. A purchase can only be staged once both Child and a
      // positive quantity exist.
      if (updated.eventCodeChildId && effectiveItemSaleQuantity !== null && effectiveItemSaleQuantity > 0) {
        await stageRawItemSalePurchase(tx, {
          transactionId: updated.id,
          quantity: effectiveItemSaleQuantity,
          userId: input.userId,
          reason: input.remark?.trim() || "Statement Upload ITEM_SALE classification"
        });
      }
    } else {
      await stageRawItemSalePurchase(tx, {
        transactionId: updated.id,
        quantity: null,
        userId: input.userId,
        reason: input.remark?.trim() || "Statement Upload ITEM_SALE classification"
      });
    }
    return tx.bankTransaction.findUniqueOrThrow({ where: { id: updated.id }, include: {
      statementUpload: { select: { id: true, status: true } }, suggestedEventCode: { select: eventCodeSelect }, eventCode: { select: eventCodeSelect },
      eventCodeChild: { select: eventCodeChildSelect }, eventCampaign: { select: { id: true, campaignName: true } },
      draftMember: { select: { id: true, memberCode: true, memberName: true } },
      memberIdentity: { select: { member: { select: { id: true, memberCode: true, memberName: true } } } },
      itemSalePurchase: { select: { id: true, quantity: true, unitPriceSnapshot: true, totalAmount: true, paymentAmountSnapshot: true, status: true, resolutionReason: true } }
    } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function executeStatementAtomic(input: { statementId: string; userId: string }) {
  return memberTransaction(async (tx) => {
    const statement = await tx.bankStatementUpload.findUnique({
      where: { id: input.statementId },
      select: {
        id: true,
        status: true,
        totalTransaction: true,
        periodFrom: true,
        periodTo: true,
        bankAccount: { select: { currencyCode: true } },
        uploadAttempt: { select: { sourceFileFormat: true, sourceTotalTransaction: true,
          sourceTotalCredit: true, sourceTotalDebit: true, sourcePeriodFrom: true, sourcePeriodTo: true,
          sourceCurrencyCode: true, sourceOpeningBalance: true, sourceClosingBalance: true,
          importedTransactionCount: true, duplicateTransactionCount: true } },
        transactions: {
          select: {
            id: true,
            senderName: true,
            operatorSenderName: true,
            statementUploadId: true,
            createdAt: true,
            memberIdentityId: true,
            draftMemberId: true,
            draftMemberSelectionSource: true,
            transactionType: true,
            originalAmount: true,
            baseAmount: true,
            reconciliationExcludedAt: true,
            eventCodeId: true,
            eventCodeChildId: true,
            eventCampaignId: true,
            eventCode: { select: { id: true, eventType: true, activeFlag: true, timeRule: { select: { unitAmount: true, durationMonths: true, activeFlag: true } } } },
            eventCodeChild: { select: { id: true, eventCodeId: true, activeFlag: true, capacity: true, unitAmount: true, durationMonths: true } },
            eventCampaign: { select: { id: true, eventCodeId: true, eventCodeChildId: true, activeFlag: true, startDate: true, endDate: true } },
            transactionDate: true
            ,itemSalePurchase: { select: { id: true, quantity: true } }
          }
        },
        approval: {
          select: {
            id: true,
            status: true,
            _count: { select: { approvers: true } }
          }
        }
      }
    });

    if (!statement) throw new HttpError(404, "Statement not found");
    if (statement.status !== "RAW") {
      throw new HttpError(409, "This statement is no longer a Draft. Reload the Statement Upload workspace.");
    }
    const unresolvedDuplicates = await tx.bankStatementUploadDuplicate.count({
      where: {
        matchType: "POSSIBLE",
        resolutionStatus: "PENDING_REVIEW",
        importedBankTransaction: { is: { statementUploadId: statement.id } }
      }
    });
    if (unresolvedDuplicates > 0) {
      throw new HttpError(400, `${unresolvedDuplicates} POSSIBLE duplicate${unresolvedDuplicates === 1 ? " requires" : "s require"} an admin decision before Execute.`);
    }
    const activeTransactions = statement.transactions.filter(transaction => !transaction.reconciliationExcludedAt);
    const evidence = statement.uploadAttempt;
    const verifiedEmpty = statement.transactions.length === 0 && statement.totalTransaction === 0
      && evidence?.sourceFileFormat === "CSV" && evidence.sourceTotalTransaction === 0
      && evidence.importedTransactionCount === 0 && evidence.duplicateTransactionCount === 0
      && evidence.sourceTotalCredit.equals(0) && evidence.sourceTotalDebit.equals(0)
      && evidence.sourceCurrencyCode === statement.bankAccount.currencyCode
      && evidence.sourceOpeningBalance != null && evidence.sourceClosingBalance != null
      && evidence.sourceOpeningBalance.equals(evidence.sourceClosingBalance)
      && evidence.sourcePeriodFrom?.getTime() === statement.periodFrom?.getTime()
      && evidence.sourcePeriodTo?.getTime() === statement.periodTo?.getTime();
    if (activeTransactions.length === 0 && !verifiedEmpty) {
      throw new HttpError(400, "This statement has no active transactions or verified empty-statement evidence to submit for approval.");
    }

    const unresolvedCount = activeTransactions.filter((transaction) =>
      storedTransactionNeedsFinalEvent(transaction) && (!transaction.eventCodeId || (storedTransactionRequiresClassification(transaction) && transaction.eventCode?.eventType === "CAMPAIGN" && !transaction.eventCampaignId))
    ).length;

    if (unresolvedCount > 0) {
      throw new HttpError(
        400,
        `${unresolvedCount} transaction${unresolvedCount === 1 ? "" : "s"} still require Final Event classification.`
      );
    }

    const missingSender = activeTransactions.filter(transaction =>
      storedTransactionRequiresClassification(transaction)
      && !validDonationSenderName(effectiveSenderName(transaction)));
    if (missingSender.length > 0) {
      throw new HttpError(400, `${missingSender.length} donation income transaction${missingSender.length === 1 ? "" : "s"} require a sender name before Execute. Review the QRIS or unknown-sender rows.`);
    }

    const childParentIds = [...new Set(activeTransactions.map((transaction) => transaction.eventCodeId).filter((value): value is string => Boolean(value)))];
    const childRecords = childParentIds.length
      ? await tx.eventCodeChild.findMany({
          where: { eventCodeId: { in: childParentIds } },
          select: { id: true, eventCodeId: true, childCode: true, childName: true, activeFlag: true, displayOrder: true }
        })
      : [];
    const childrenByParent = new Map<string, ChildOption[]>();
    for (const child of childRecords) {
      const group = childrenByParent.get(child.eventCodeId) ?? [];
      group.push(child);
      childrenByParent.set(child.eventCodeId, group);
    }

    const childBlocked = activeTransactions.filter((transaction) => {
      if (!transaction.eventCodeId
        || (!storedTransactionRequiresClassification(transaction) && !(storedTransactionIsExpense(transaction) && transaction.eventCodeChildId))) return false;
      return storedChildNeedsAttention({
        requiresClassification: true,
        eventCodeId: transaction.eventCodeId,
        childId: transaction.eventCodeChildId,
        child: transaction.eventCodeChild,
        children: childrenByParent.get(transaction.eventCodeId) ?? []
      });
    });

    if (childBlocked.length > 0) {
      const firstReason = storedChildAttentionReason({
        requiresClassification: true,
        eventCodeId: childBlocked[0].eventCodeId,
        childId: childBlocked[0].eventCodeChildId,
        child: childBlocked[0].eventCodeChild,
        children: childrenByParent.get(childBlocked[0].eventCodeId!) ?? []
      });
      throw new HttpError(
        400,
        `${childBlocked.length} transaction${childBlocked.length === 1 ? "" : "s"} require a valid Child selection before Execute. First issue: ${firstReason ?? "invalid Child state"}. Reopen the draft review.`
      );
    }

    await assertStatementItemSalesReady(tx, activeTransactions.filter(storedTransactionRequiresClassification).map(transaction => transaction.id));

    for (const transaction of activeTransactions) {
      if (!storedTransactionRequiresClassification(transaction) || !transaction.eventCodeId) continue;
      assertCampaignClassification({
        eventCode: transaction.eventCode,
        campaignId: transaction.eventCampaignId,
        campaign: transaction.eventCampaign,
        transactionDate: transaction.transactionDate,
        requiresClassification: true,
        requireComplete: true,
        historicalCampaignId: null
      });
      if (transaction.eventCampaign && transaction.eventCodeChildId !== campaignChildId(transaction.eventCampaign, transaction.eventCodeChildId))
        throw new HttpError(400, "Transaction Child must match its Campaign");
      resolveTimeBasedUnits({ eventCode: transaction.eventCode,
        rule: selectTimeBasedClassificationRule(transaction.eventCode, transaction.eventCodeChild),
        transaction, requiresClassification: true });
    }

    logStep("statement.execute.check_approvers", "Checking approval configuration and eligible approvers");
    const approvalConfig = await loadActiveStatementApprovalConfigWithEligibleApprovers(tx);
    if (!approvalConfig) {
      throw new HttpError(400, "Active Approval Configuration for Statement Upload is required before Execute.");
    }
    if (approvalConfig.approvers.length === 0) {
      throw new HttpError(400, "No current eligible configured approver is available for Statement Upload.");
    }
    const now = new Date();
    const statementUpdate = await tx.bankStatementUpload.updateMany({
      where: { id: statement.id, status: "RAW" },
      data: {
        status: "CHECK",
        executedAt: now,
        executedById: input.userId
      }
    });

    if (statementUpdate.count !== 1) {
      throw new HttpError(409, "This statement changed while Execute was running. Reload the Statement Upload workspace.");
    }

    await tx.bankTransaction.updateMany({
      where: { statementUploadId: statement.id },
      data: { status: "CHECK" }
    });

    logStep("statement.execute.save_approval", "Saving pending approval and approver snapshot");
    let approvalId: string;
    if (!statement.approval) {
      const approval = await tx.reconciliationApproval.create({
        data: {
          statementUploadId: statement.id,
          status: "PENDING",
          submittedAt: now,
          submittedById: input.userId
        },
        select: { id: true }
      });
      approvalId = approval.id;
      await tx.reconciliationApprovalApprover.createMany({
        data: buildApprovalApproverSnapshot(approvalId, approvalConfig.approvers)
      });
    } else if (statement.approval.status === "REJECTED") {
      if (statement.approval._count.approvers === 0) {
        throw new HttpError(409, LEGACY_APPROVAL_SNAPSHOT_MESSAGE);
      }
      const approval = await tx.reconciliationApproval.update({
        where: { id: statement.approval.id },
        data: {
          status: "PENDING",
          submittedAt: now,
          submittedById: input.userId,
          decidedAt: null,
          decidedById: null,
          remark: null
        },
        select: { id: true }
      });
      approvalId = approval.id;
    } else {
      throw new HttpError(409, "This statement already has an active or completed approval request.");
    }

    await tx.reconciliationApprovalHistory.create({
      data: {
        approvalId,
        action: "SUBMITTED",
        actionAt: now,
        actionById: input.userId
      }
    });

    const memberDiscovery = await discoverMemberIdentities(tx, activeTransactions.map(transaction => ({
      ...transaction, senderName: effectiveSenderName(transaction)
    })), input.userId);
    const donorMatches = await matchStatementDonors(tx, activeTransactions.map(row => effectiveSenderName(row)));
    for (const transaction of activeTransactions) {
      if (!storedTransactionRequiresClassification(transaction)) continue;
      const identity = await tx.memberIdentity.findUnique({ where: { identityKey: `TX|${transaction.id}` },
        select: { id: true, memberId: true, verificationStatus: true } });
      if (!identity) throw new HttpError(409, "Donor identity changed during submission. Reload the draft.");
      const chosenId = transaction.draftMemberSelectionSource === "MANUAL"
        ? transaction.draftMemberId
        : identity.memberId ?? uniqueDonor(donorMatches, effectiveSenderName(transaction))?.id ?? null;
      if (chosenId) {
        const member = await tx.member.findFirst({ where: { id: chosenId, activeFlag: true }, select: { id: true } });
        if (!member) throw new HttpError(409, "A selected donor is no longer active. Reload and review the draft.");
      }
      const nextStatus = chosenId ? "VERIFIED" : "UNVERIFIED";
      if (identity.memberId === chosenId && identity.verificationStatus === nextStatus) continue;
      await tx.memberIdentity.update({ where: { id: identity.id }, data: { memberId: chosenId,
        verificationStatus: nextStatus, verifiedAt: chosenId ? now : null,
        verifiedById: chosenId ? input.userId : null, updatedById: input.userId } });
      await recordMemberIdentityHistory(tx, { memberIdentityId: identity.id,
        action: !chosenId ? "DETACH" : identity.memberId ? "MOVE" : "LINK",
        before: { memberId: identity.memberId, verificationStatus: identity.verificationStatus },
        after: { memberId: chosenId, verificationStatus: nextStatus },
        reason: transaction.draftMemberSelectionSource === "MANUAL" ? "Statement Upload donor selection" : "Statement Upload unique exact-name match",
        actionById: input.userId, actionAt: now });
    }
    return { statementId: statement.id, approvalId, memberDiscovery };
  });
}

export type WithdrawStatementResult = {
  statementId: string;
  bankAccountId: string;
  remainingStatementCount: number;
  openingBalanceUnlocked: boolean;
};

export async function withdrawStatementAtomic(input: { statementId: string; reason: string; userId: string }): Promise<WithdrawStatementResult> {
  const reason = input.reason.trim();
  if (!reason) throw new HttpError(400, "Withdrawal reason is required.");

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        const statement = await tx.bankStatementUpload.findUnique({
          where: { id: input.statementId },
          select: { id: true, bankAccountId: true }
        });
        if (!statement) throw new HttpError(404, "Statement not found");

        const lockedAccount = await tx.$queryRaw<Array<{ bank_account_id: string }>>`
          SELECT bank_account_id FROM arya_bank_account WHERE bank_account_id = ${statement.bankAccountId} FOR UPDATE
        `;
        if (lockedAccount.length === 0) {
          throw new HttpError(409, "The bank account for this draft is no longer available.");
        }

        const now = new Date();
        const withdrawal = await tx.bankStatementUpload.updateMany({
          where: { id: statement.id, status: "RAW" },
          data: {
            status: "WITHDRAWN",
            withdrawnAt: now,
            withdrawnById: input.userId,
            withdrawalReason: reason
          }
        });
        if (withdrawal.count !== 1) {
          throw new HttpError(409, "Only a RAW draft can be withdrawn. Reload the Statement Upload workspace.");
        }
        const itemSaleRows = await tx.bankTransaction.findMany({ where: { statementUploadId: statement.id, itemSalePurchase: { isNot: null } }, select: { id: true } });
        for (const row of itemSaleRows) await synchronizeItemSaleTransaction(tx, row.id, input.userId, { reason: `Statement withdrawn: ${input.reason}` });

        const remainingStatementCount = await tx.bankStatementUpload.count({
          where: { bankAccountId: statement.bankAccountId, status: { not: "WITHDRAWN" } }
        });

        let openingBalanceUnlocked = false;
        if (remainingStatementCount === 0) {
          const unlocked = await tx.bankAccount.updateMany({
            where: { id: statement.bankAccountId, openingBalanceLockedAt: { not: null } },
            data: { openingBalanceLockedAt: null }
          });
          openingBalanceUnlocked = unlocked.count === 1;
        }

        return { statementId: statement.id, bankAccountId: statement.bankAccountId, remainingStatementCount, openingBalanceUnlocked };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      const retryableConflict = error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === "P2034" || (error.code === "P2010" && ["1213", "1205"].includes(String(error.meta?.code))));
      if (!retryableConflict || attempt === 4) throw error;
    }
  }

  throw new Error("Statement withdrawal retry limit reached");
}
