import { HttpError } from "../../../lib/http.js";
import { Prisma } from "@prisma/client";
import type { EventCodeExecuteInput } from "./event-code.schema.js";
import { createEventCodeTemplate, parseEventCodeBulkWorkbook } from "./event-code.workbook.js";
import {
  applyEventCodeChangesAtomic,
  findEventCodeUsage,
  listEventOpeningBalanceHistory,
  listEventInitialProfitHistory,
  listEventCodes as listEventCodeRecords
} from "./event-code.repository.js";

type EventCodeRecord = {
  id: string;
  code: string;
  eventName: string;
  category: string | null;
  eventType: string;
  description: string | null;
  openingBalance: Prisma.Decimal | null;
  openingBalanceDate: Date | null;
  openingBalanceRemark: string | null;
  openingBalanceLockedAt: Date | null;
  openingBalanceHistory: Array<{ changedAt: Date; changedBy: { id: string; fullName: string } }>;
  initialAccumulatedProfit: Prisma.Decimal | null;
  lastProfitCalculationDate: Date | null;
  initialProfitRemark: string | null;
  children: Array<{ initialAccumulatedProfit: Prisma.Decimal | null; lastProfitCalculationDate: Date | null }>;
  initialProfitHistory: Array<{ changedAt: Date; changedBy: { id: string; fullName: string } }>;
  activeFlag: boolean;
  createdAt: Date;
  updatedAt: Date;
  updatedBy: {
    id: string;
    fullName: string;
  } | null;
};

export function assertEventTypeTransition(input: { currentType: string; nextType: string; transactionCount: number; subscriptionCount: number; hasTimeRule?: boolean }) {
  if (input.currentType !== "TIME_BASED" && input.nextType === "TIME_BASED" && input.transactionCount > 0) {
    throw new HttpError(409, "Event Code with transaction history cannot become TIME_BASED. Create a new Event Code instead.");
  }
  if (input.currentType === "TIME_BASED" && input.nextType !== "TIME_BASED" && (input.transactionCount > 0 || input.subscriptionCount > 0 || input.hasTimeRule)) {
    throw new HttpError(409, "TIME_BASED Event Code with a Time Rule, transaction or subscription history must remain TIME_BASED. Deactivate it instead.");
  }
}

function toResponse(item: EventCodeRecord) {
  return {
    id: item.id,
    code: item.code,
    eventName: item.eventName,
    category: item.category,
    eventType: item.eventType,
    description: item.description,
    openingBalance: item.openingBalance?.toFixed(2) ?? null,
    openingBalanceDate: item.openingBalanceDate?.toISOString().slice(0, 10) ?? null,
    openingBalanceRemark: item.openingBalanceRemark,
    openingBalanceLockedAt: item.openingBalanceLockedAt,
    openingBalanceEditable: item.openingBalanceLockedAt == null,
    openingBalanceUpdatedAt: item.openingBalanceHistory[0]?.changedAt ?? null,
    openingBalanceUpdatedBy: item.openingBalanceHistory[0]?.changedBy ?? null,
    initialAccumulatedProfit: item.initialAccumulatedProfit?.toFixed(2) ?? null,
    lastProfitCalculationDate: item.lastProfitCalculationDate?.toISOString().slice(0, 10) ?? null,
    initialProfitRemark: item.initialProfitRemark,
    childProfitCount: item.children.length,
    configuredChildProfitCount: item.children.filter(child => child.initialAccumulatedProfit != null && child.lastProfitCalculationDate != null).length,
    initialProfitUpdatedAt: item.initialProfitHistory[0]?.changedAt ?? null,
    initialProfitUpdatedBy: item.initialProfitHistory[0]?.changedBy ?? null,
    activeFlag: item.activeFlag,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    updatedBy: item.updatedBy
  };
}

function normalizedOpening(input: EventCodeExecuteInput["creates"][number], existing?: EventCodeRecord) {
  const openingBalance = input.openingBalance === undefined ? existing?.openingBalance?.toFixed(2) ?? null
    : input.openingBalance === null ? null : new Prisma.Decimal(input.openingBalance).toFixed(2);
  const dateText = input.openingBalanceDate === undefined ? existing?.openingBalanceDate?.toISOString().slice(0, 10) ?? null : input.openingBalanceDate;
  const openingBalanceDate = dateText ? new Date(`${dateText}T00:00:00.000Z`) : null;
  const openingBalanceRemark = input.openingBalanceRemark === undefined ? existing?.openingBalanceRemark ?? null : input.openingBalanceRemark?.trim() || null;
  if ((openingBalance == null) !== (openingBalanceDate == null)) {
    throw new HttpError(400, "Opening Balance and Opening Balance Date must be supplied together or both omitted.");
  }
  if (openingBalance != null && !openingBalanceRemark) throw new HttpError(400, "Opening Balance Remark is required.");
  if (openingBalance == null && openingBalanceRemark && existing?.openingBalance == null) {
    throw new HttpError(400, "Opening Balance Remark requires a balance, except when removing an existing configuration.");
  }
  if (existing?.openingBalance != null && openingBalance == null && !openingBalanceRemark) {
    throw new HttpError(400, "A remark is required when removing an Opening Balance.");
  }
  return { openingBalance, openingBalanceDate, openingBalanceRemark };
}

function normalizedProfit(input: EventCodeExecuteInput["creates"][number], existing?: EventCodeRecord) {
  const initialAccumulatedProfit = input.initialAccumulatedProfit === undefined
    ? existing?.initialAccumulatedProfit?.toFixed(2) ?? null
    : input.initialAccumulatedProfit === null ? null : new Prisma.Decimal(input.initialAccumulatedProfit).toFixed(2);
  const dateText = input.lastProfitCalculationDate === undefined
    ? existing?.lastProfitCalculationDate?.toISOString().slice(0, 10) ?? null : input.lastProfitCalculationDate;
  const lastProfitCalculationDate = dateText ? new Date(`${dateText}T00:00:00.000Z`) : null;
  const initialProfitRemark = input.initialProfitRemark === undefined
    ? existing?.initialProfitRemark ?? null : input.initialProfitRemark?.trim() || null;
  if ((initialAccumulatedProfit == null) !== (lastProfitCalculationDate == null)) {
    throw new HttpError(400, "Initial Accumulated Profit and Last Profit Calculation Date must be supplied together or both omitted.");
  }
  if (initialAccumulatedProfit != null && !initialProfitRemark) {
    throw new HttpError(400, "Initial Profit Remark is required.");
  }
  if (initialAccumulatedProfit == null && initialProfitRemark && existing?.initialAccumulatedProfit == null
      && initialProfitRemark !== existing?.initialProfitRemark) {
    throw new HttpError(400, "Initial Profit Remark requires an amount, except when removing an existing configuration.");
  }
  if (existing?.initialAccumulatedProfit != null && initialAccumulatedProfit == null && !initialProfitRemark) {
    throw new HttpError(400, "A remark is required when removing Initial Accumulated Profit.");
  }
  return { initialAccumulatedProfit, lastProfitCalculationDate, initialProfitRemark };
}

export async function listEventCodes(search?: string) {
  const items = await listEventCodeRecords(search);
  return items.map(toResponse);
}

export async function getEventOpeningBalanceHistory(eventCodeId: string, page: number) {
  const result = await listEventOpeningBalanceHistory(eventCodeId, page);
  return { ...result, items: result.items.map(item => ({
    id: item.id, beforeBalance: item.beforeBalance?.toFixed(2) ?? null, afterBalance: item.afterBalance?.toFixed(2) ?? null,
    beforeDate: item.beforeDate?.toISOString().slice(0, 10) ?? null, afterDate: item.afterDate?.toISOString().slice(0, 10) ?? null,
    beforeRemark: item.beforeRemark, afterRemark: item.afterRemark, changedAt: item.changedAt, changedBy: item.changedBy
  })) };
}

export async function getEventInitialProfitHistory(eventCodeId: string, page: number) {
  const result = await listEventInitialProfitHistory(eventCodeId, page);
  return { ...result, items: result.items.map(item => ({
    id: item.id, beforeProfit: item.beforeProfit?.toFixed(2) ?? null, afterProfit: item.afterProfit?.toFixed(2) ?? null,
    beforeDate: item.beforeDate?.toISOString().slice(0, 10) ?? null, afterDate: item.afterDate?.toISOString().slice(0, 10) ?? null,
    beforeRemark: item.beforeRemark, afterRemark: item.afterRemark, changedAt: item.changedAt, changedBy: item.changedBy
  })) };
}

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export async function downloadEventCodeTemplate() {
  return createEventCodeTemplate();
}

export async function previewEventCodeBulkUpload(input: {
  file?: Express.Multer.File;
  stagedCodes: string[];
}) {
  const file = input.file;
  if (!file) throw new HttpError(400, "Choose an XLSX workbook to upload.");
  if (file.size <= 0) throw new HttpError(400, "The uploaded workbook is empty.");
  if (!file.originalname.toLowerCase().endsWith(".xlsx")) {
    throw new HttpError(400, "Unsupported file type. Please upload an .xlsx workbook.");
  }
  if (file.mimetype !== XLSX_MIME && file.mimetype !== "application/octet-stream") {
    throw new HttpError(400, "Unsupported file type. Please upload a valid XLSX workbook.");
  }

  const existingItems = await listEventCodeRecords();
  const preview = await parseEventCodeBulkWorkbook(file.buffer, {
    existingCodes: existingItems.map((item) => item.code),
    stagedCodes: input.stagedCodes
  });
  const fileName = file.originalname.split(/[\\/]/).pop() || "event-codes.xlsx";
  return { fileName, ...preview };
}

export async function executeEventCodeChanges(input: EventCodeExecuteInput, userId: string) {
  const existingItems = await listEventCodeRecords();
  const existingById = new Map(existingItems.map((item) => [item.id, item]));

  const deleteIds = new Set<string>();
  for (const id of input.deletes) {
    if (deleteIds.has(id)) {
      throw new HttpError(400, `Event Code ${id} dikirim untuk delete lebih dari satu kali`);
    }
    if (!existingById.has(id)) {
      throw new HttpError(404, "Salah satu Event Code yang dihapus tidak ditemukan");
    }
    deleteIds.add(id);
  }

  const updatedIds = new Set<string>();
  for (const update of input.updates) {
    if (updatedIds.has(update.id)) {
      throw new HttpError(400, `Event Code ${update.id} dikirim lebih dari satu kali`);
    }
    if (deleteIds.has(update.id)) {
      throw new HttpError(400, "Event Code yang sama tidak boleh di-update dan di-delete dalam satu Execute");
    }
    if (!existingById.has(update.id)) {
      throw new HttpError(404, "Salah satu Event Code yang diubah tidak ditemukan");
    }
    updatedIds.add(update.id);
  }

  if (input.deletes.length > 0) {
    const usageRows = await findEventCodeUsage(input.deletes);
    const used = usageRows.find((item) => item._count.suggestedTransactions > 0 || item._count.transactions > 0 || item._count.campaigns > 0
      || item._count.memberSubscriptions > 0 || item._count.itemSalePurchases > 0 || item._count.openingBalanceHistory > 0
      || item._count.initialProfitHistory > 0 || item.openingBalance != null || item.initialAccumulatedProfit != null
      || item.timeRule || item.children.some(child => child.itemSaleConfig));
    if (used) {
      throw new HttpError(
        409,
        `Event Code ${used.code} sudah dipakai transaksi. Ubah status menjadi Inactive daripada menghapusnya.`
      );
    }
  }

  const changedAwayFromCampaign = input.updates.filter((update) =>
    existingById.get(update.id)?.eventType === "CAMPAIGN" && update.input.eventType !== "CAMPAIGN"
  );
  if (changedAwayFromCampaign.length > 0) {
    const usage = await findEventCodeUsage(changedAwayFromCampaign.map((item) => item.id));
    if (usage.some((item) => item._count.campaigns > 0)) {
      throw new HttpError(409, "Event Code with Campaign history must remain CAMPAIGN. Deactivate it instead.");
    }
  }
  const changedAwayFromTimeBased = input.updates.filter((update) =>
    existingById.get(update.id)?.eventType === "TIME_BASED" && update.input.eventType !== "TIME_BASED"
  );
  if (changedAwayFromTimeBased.length > 0) {
    const usage = await findEventCodeUsage(changedAwayFromTimeBased.map((item) => item.id));
    if (usage.some((item) => item._count.memberSubscriptions > 0 || item.timeRule)) {
      throw new HttpError(409, "Event Code with a Time Rule or Time-Based subscription history must remain TIME_BASED. Deactivate it instead.");
    }
  }
  const changedAwayFromItemSale = input.updates.filter((update) =>
    existingById.get(update.id)?.eventType === "ITEM_SALE" && update.input.eventType !== "ITEM_SALE"
  );
  if (changedAwayFromItemSale.length > 0) {
    const usage = await findEventCodeUsage(changedAwayFromItemSale.map((item) => item.id));
    if (usage.some((item) => item._count.transactions > 0 || item._count.itemSalePurchases > 0 || item.children.some(child => child.itemSaleConfig))) {
      throw new HttpError(409, "Event Code with ITEM_SALE configuration, purchase or transaction history must remain ITEM_SALE. Deactivate it instead.");
    }
  }
  const changedToItemSale = input.updates.filter((update) =>
    existingById.get(update.id)?.eventType !== "ITEM_SALE" && update.input.eventType === "ITEM_SALE"
  );
  if (changedToItemSale.length > 0) {
    const usage = await findEventCodeUsage(changedToItemSale.map((item) => item.id));
    if (usage.some((item) => item._count.transactions > 0)) {
      throw new HttpError(409, "Event Code with transaction history cannot become ITEM_SALE. Create a new Event Code instead.");
    }
  }
  const typeChanges = input.updates.filter(update => existingById.get(update.id)?.eventType !== update.input.eventType);
  if (typeChanges.length > 0) {
    const usage = new Map((await findEventCodeUsage(typeChanges.map(item => item.id))).map(item => [item.id, item]));
    for (const change of typeChanges) {
      const current = existingById.get(change.id)!; const row = usage.get(change.id)!;
      assertEventTypeTransition({ currentType: current.eventType, nextType: change.input.eventType, transactionCount: row._count.transactions, subscriptionCount: row._count.memberSubscriptions, hasTimeRule: Boolean(row.timeRule) });
    }
  }

  const finalRows = new Map(
    existingItems
      .filter((item) => !deleteIds.has(item.id))
      .map((item) => [item.id, { id: item.id, code: item.code }])
  );

  for (const update of input.updates) {
    finalRows.set(update.id, {
      id: update.id,
      code: update.input.code
    });
  }

  const codeOwners = new Map<string, string>();
  for (const row of finalRows.values()) {
    const owner = codeOwners.get(row.code);
    if (owner && owner !== row.id) {
      throw new HttpError(409, `Event Code ${row.code} muncul lebih dari satu kali`);
    }
    codeOwners.set(row.code, row.id);
  }

  input.creates.forEach((create, index) => {
    if (codeOwners.has(create.code)) {
      throw new HttpError(409, `Event Code ${create.code} sudah digunakan`);
    }
    codeOwners.set(create.code, `create-${index}`);
  });

  const items = await applyEventCodeChangesAtomic({
    creates: input.creates.map(create => ({ ...create, ...normalizedOpening(create), ...normalizedProfit(create) })),
    updates: input.updates.map(update => {
      const existing = existingById.get(update.id)!;
      const opening = normalizedOpening(update.input, existing);
      const profit = normalizedProfit(update.input, existing);
      const initialProfitChanged = profit.initialAccumulatedProfit !== (existing.initialAccumulatedProfit?.toFixed(2) ?? null)
        || profit.lastProfitCalculationDate?.toISOString().slice(0, 10) !== existing.lastProfitCalculationDate?.toISOString().slice(0, 10)
        || profit.initialProfitRemark !== existing.initialProfitRemark;
      const openingBalanceChanged = opening.openingBalance !== (existing.openingBalance?.toFixed(2) ?? null)
        || opening.openingBalanceDate?.toISOString().slice(0, 10) !== existing.openingBalanceDate?.toISOString().slice(0, 10)
        || opening.openingBalanceRemark !== existing.openingBalanceRemark;
      if (openingBalanceChanged && !update.input.openingBalanceRemark?.trim()) {
        throw new HttpError(400, "Opening Balance Remark must be supplied for every change.");
      }
      return { id: update.id, input: { ...update.input, ...opening, ...profit, initialProfitChanged,
        beforeInitialProfit: existing.initialAccumulatedProfit?.toFixed(2) ?? null,
        beforeInitialProfitDate: existing.lastProfitCalculationDate,
        beforeInitialProfitRemark: existing.initialProfitRemark,
        openingBalanceChanged,
        beforeOpeningBalance: existing.openingBalance?.toFixed(2) ?? null,
        beforeOpeningBalanceDate: existing.openingBalanceDate,
        beforeOpeningBalanceRemark: existing.openingBalanceRemark
      } };
    }),
    deletes: input.deletes,
    userId
  });

  return {
    changedCount: input.creates.length + input.updates.length + input.deletes.length,
    items: items.map(toResponse)
  };
}
