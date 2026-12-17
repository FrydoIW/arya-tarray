import type { EventCode, EventCodeInput } from "../types";

export function normalizeInput(item: EventCode): EventCodeInput {
  return {
    code: item.code.trim(),
    eventName: item.eventName.trim(),
    category: item.category?.trim() || null,
    eventType: item.eventType,
    description: item.description?.trim() || null,
    openingBalance: item.openingBalance?.trim() || null,
    openingBalanceDate: item.openingBalanceDate || null,
    openingBalanceRemark: item.openingBalanceRemark?.trim() || null,
    initialAccumulatedProfit: item.initialAccumulatedProfit?.trim() || null,
    lastProfitCalculationDate: item.lastProfitCalculationDate || null,
    initialProfitRemark: item.initialProfitRemark?.trim() || null,
    activeFlag: item.activeFlag
  };
}

export function sameInput(a: EventCodeInput, b: EventCodeInput) {
  return a.code === b.code
    && a.eventName === b.eventName
    && a.category === b.category
    && a.eventType === b.eventType
    && a.description === b.description
    && a.openingBalance === b.openingBalance
    && a.openingBalanceDate === b.openingBalanceDate
    && a.openingBalanceRemark === b.openingBalanceRemark
    && a.initialAccumulatedProfit === b.initialAccumulatedProfit
    && a.lastProfitCalculationDate === b.lastProfitCalculationDate
    && a.initialProfitRemark === b.initialProfitRemark
    && a.activeFlag === b.activeFlag;
}

export function validateRows(rows: EventCode[]) {
  const usedCodes = new Set<string>();

  for (const [index, row] of rows.entries()) {
    const code = row.code.trim();
    const eventName = row.eventName.trim();
    const category = row.category?.trim() ?? "";

    if (!/^\d{3}$/.test(code)) {
      return `Row ${index + 1}: Event Code harus tepat 3 digit.`;
    }
    if (!eventName || eventName.length > 150) {
      return `Row ${index + 1}: Event Name wajib diisi dan maksimal 150 karakter.`;
    }
    if (category.length > 50) {
      return `Row ${index + 1}: Category maksimal 50 karakter.`;
    }
    if ((row.description?.trim().length ?? 0) > 500) return `Row ${index + 1}: Description maksimal 500 karakter.`;
    const balance = row.openingBalance?.trim() || null;
    const date = row.openingBalanceDate || null;
    if ((balance == null) !== (date == null)) return `Row ${index + 1}: Opening Balance dan tanggalnya harus diisi bersama.`;
    if (balance != null && !/^-?\d{1,17}(?:\.\d{1,2})?$/.test(balance)) return `Row ${index + 1}: Opening Balance harus maksimal 17 digit dan 2 desimal.`;
    if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))
      || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)) return `Row ${index + 1}: Opening Balance Date tidak valid.`;
    if (balance != null && !row.openingBalanceRemark?.trim()) return `Row ${index + 1}: Opening Balance Remark wajib diisi.`;
    if ((row.openingBalanceRemark?.length ?? 0) > 1000) return `Row ${index + 1}: Opening Balance Remark maksimal 1000 karakter.`;
    const profit = row.initialAccumulatedProfit?.trim() || null;
    const profitDate = row.lastProfitCalculationDate || null;
    if ((profit == null) !== (profitDate == null)) return `Row ${index + 1}: Initial Accumulated Profit and Last Profit Calculation Date must be supplied together.`;
    if (profit != null && !/^-?\d{1,17}(?:\.\d{1,2})?$/.test(profit)) return `Row ${index + 1}: Initial Accumulated Profit must have at most 17 integer and 2 decimal digits.`;
    if (profitDate && (!/^\d{4}-\d{2}-\d{2}$/.test(profitDate) || Number.isNaN(Date.parse(`${profitDate}T00:00:00Z`))
      || new Date(`${profitDate}T00:00:00Z`).toISOString().slice(0, 10) !== profitDate)) return `Row ${index + 1}: Last Profit Calculation Date is invalid.`;
    if (profit != null && !row.initialProfitRemark?.trim()) return `Row ${index + 1}: Initial Profit Remark is required.`;
    if ((row.initialProfitRemark?.length ?? 0) > 1000) return `Row ${index + 1}: Initial Profit Remark must be at most 1000 characters.`;
    if (!["STANDARD", "CAMPAIGN", "TIME_BASED", "ITEM_SALE"].includes(row.eventType)) return `Row ${index + 1}: Invalid Event Type.`;
    if (usedCodes.has(code)) {
      return `Event Code ${code} muncul lebih dari satu kali.`;
    }
    usedCodes.add(code);
  }

  return "";
}

export function eventCodeActionState(dirty: boolean, rows: EventCode[], busy: boolean) {
  const validationError = validateRows(rows);
  return { canClear: dirty && !busy, canExecute: dirty && !busy && !validationError, canReload: !dirty && !busy, validationError };
}
