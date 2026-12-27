-- CreateTable
CREATE TABLE `arya_financial_baseline` (
    `financial_baseline_id` CHAR(36) NOT NULL,
    `effective_date` DATE NOT NULL,
    `currency_code` CHAR(3) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    `approved_scope` VARCHAR(40) NULL,
    `idempotency_key` VARCHAR(100) NOT NULL,
    `request_hash` CHAR(64) NOT NULL,
    `evidence_reference` VARCHAR(1000) NOT NULL,
    `remark` VARCHAR(1000) NOT NULL,
    `source_snapshot` JSON NOT NULL,
    `approver_snapshot` JSON NOT NULL,
    `created_by` CHAR(36) NOT NULL,
    `decided_by` CHAR(36) NULL,
    `decided_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `uq_financial_baseline_scope`(`approved_scope`),
    UNIQUE INDEX `uq_financial_baseline_request`(`idempotency_key`),
    INDEX `idx_financial_baseline_date`(`currency_code`, `effective_date`, `status`),
    PRIMARY KEY (`financial_baseline_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `arya_financial_baseline_line` (
    `financial_baseline_line_id` CHAR(36) NOT NULL,
    `financial_baseline_id` CHAR(36) NOT NULL,
    `kind` VARCHAR(30) NOT NULL,
    `amount` DECIMAL(20, 2) NOT NULL,
    `bank_account_id` CHAR(36) NULL,
    `event_code_id` CHAR(36) NULL,

    INDEX `idx_financial_baseline_line`(`financial_baseline_id`),
    INDEX `idx_financial_baseline_bank`(`bank_account_id`),
    INDEX `idx_financial_baseline_event`(`event_code_id`),
    PRIMARY KEY (`financial_baseline_line_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `arya_financial_baseline_audit` (
    `financial_baseline_audit_id` CHAR(36) NOT NULL,
    `financial_baseline_id` CHAR(36) NOT NULL,
    `action` VARCHAR(20) NOT NULL,
    `actor_id` CHAR(36) NOT NULL,
    `reason` VARCHAR(1000) NOT NULL,
    `before_status` VARCHAR(20) NULL,
    `after_status` VARCHAR(20) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `idx_financial_baseline_audit`(`financial_baseline_id`, `created_at`),
    INDEX `idx_financial_baseline_actor`(`actor_id`),
    PRIMARY KEY (`financial_baseline_audit_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `arya_financial_baseline` ADD CONSTRAINT `arya_financial_baseline_created_by_fkey` FOREIGN KEY (`created_by`) REFERENCES `arya_user`(`user_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_financial_baseline` ADD CONSTRAINT `arya_financial_baseline_decided_by_fkey` FOREIGN KEY (`decided_by`) REFERENCES `arya_user`(`user_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_financial_baseline_line` ADD CONSTRAINT `arya_financial_baseline_line_financial_baseline_id_fkey` FOREIGN KEY (`financial_baseline_id`) REFERENCES `arya_financial_baseline`(`financial_baseline_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_financial_baseline_line` ADD CONSTRAINT `arya_financial_baseline_line_bank_account_id_fkey` FOREIGN KEY (`bank_account_id`) REFERENCES `arya_bank_account`(`bank_account_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_financial_baseline_line` ADD CONSTRAINT `arya_financial_baseline_line_event_code_id_fkey` FOREIGN KEY (`event_code_id`) REFERENCES `arya_event_code`(`event_code_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_financial_baseline_audit` ADD CONSTRAINT `arya_financial_baseline_audit_financial_baseline_id_fkey` FOREIGN KEY (`financial_baseline_id`) REFERENCES `arya_financial_baseline`(`financial_baseline_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_financial_baseline_audit` ADD CONSTRAINT `arya_financial_baseline_audit_actor_id_fkey` FOREIGN KEY (`actor_id`) REFERENCES `arya_user`(`user_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;


-- New tables only. Monetary claims never create spendable wallet entries.
ALTER TABLE arya_financial_baseline
  ADD CONSTRAINT chk_financial_baseline_status CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  ADD CONSTRAINT chk_financial_baseline_currency CHECK (currency_code = 'IDR');
ALTER TABLE arya_financial_baseline_line
  ADD CONSTRAINT chk_financial_baseline_line_kind CHECK (
    (kind = 'BANK' AND bank_account_id IS NOT NULL AND event_code_id IS NULL) OR
    (kind = 'EVENT' AND event_code_id IS NOT NULL AND bank_account_id IS NULL) OR
    (kind IN ('TIME_BASED_WALLET', 'CAMPAIGN_WALLET', 'ITEM_SALE_WALLET', 'UNALLOCATED', 'UNRESOLVED')
      AND bank_account_id IS NULL AND event_code_id IS NULL)),
  ADD CONSTRAINT chk_financial_baseline_amount CHECK (kind = 'UNRESOLVED' OR amount >= 0);
