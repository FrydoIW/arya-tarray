import { Prisma } from "@prisma/client";
// Keep the evidence basis identical in Bank Account and Financial Integrity.
// Exclusion affects finalized allocation evidence, but excluded BANK rows remain
// visible in observed statement movement until their evidence is resolved.
// INVALID_DUPLICATE and INVALID_EVIDENCE are resolved-invalid records: they are
// removed from observed movement as well, and never enter finalized bank cash.
export const finalizedBankMovement = Prisma.sql `bt.source_type = 'BANK' AND bt.status = 'FINALIZED' AND (bt.reconciliation_excluded_at IS NULL OR bt.exclusion_category = 'VALID_BANK_ALLOCATION_EXCLUDED')`;
export const pendingBankMovement = Prisma.sql `bt.source_type = 'BANK' AND bt.status IN ('RAW', 'CHECK') AND bt.reconciliation_excluded_at IS NULL`;
export const observedBankMovement = Prisma.sql `bt.source_type = 'BANK' AND (bt.exclusion_category IS NULL OR bt.exclusion_category NOT IN ('INVALID_DUPLICATE', 'INVALID_EVIDENCE'))`;
export const excludedBankMovement = Prisma.sql `bt.source_type = 'BANK' AND bt.reconciliation_excluded_at IS NOT NULL`;
export const manualBusinessMovement = Prisma.sql `bt.source_type = 'MANUAL'`;
export const unresolvedExcludedBankMovement = Prisma.sql `bt.source_type = 'BANK' AND bt.reconciliation_excluded_at IS NOT NULL AND (bt.exclusion_category IS NULL OR bt.exclusion_category = 'UNRESOLVED')`;
