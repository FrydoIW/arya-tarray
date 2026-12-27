-- AlterTable
ALTER TABLE `arya_bank_transaction` ADD COLUMN `exclusion_category` VARCHAR(40) NULL;

-- AlterTable
ALTER TABLE `arya_financial_baseline` ADD COLUMN `supersedes_id` CHAR(36) NULL;

-- AlterTable
ALTER TABLE `arya_reconciliation_correction_item` ADD COLUMN `proposed_exclusion_category` VARCHAR(40) NULL;

-- CreateTable
CREATE TABLE `arya_approval_recovery` (
    `approval_recovery_id` CHAR(36) NOT NULL,
    `approval_id` CHAR(36) NOT NULL,
    `correction_proposal_id` CHAR(36) NULL,
    `new_checker_id` CHAR(36) NOT NULL,
    `actor_id` CHAR(36) NOT NULL,
    `idempotency_key` CHAR(36) NOT NULL,
    `request_hash` CHAR(64) NOT NULL,
    `original_snapshot` JSON NOT NULL,
    `reason` VARCHAR(1000) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `uq_approval_recovery_request`(`idempotency_key`),
    INDEX `idx_approval_recovery`(`approval_id`, `created_at`),
    PRIMARY KEY (`approval_recovery_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `arya_financial_baseline` ADD CONSTRAINT `arya_financial_baseline_supersedes_id_fkey` FOREIGN KEY (`supersedes_id`) REFERENCES `arya_financial_baseline`(`financial_baseline_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_approval_recovery` ADD CONSTRAINT `arya_approval_recovery_correction_proposal_id_fkey` FOREIGN KEY (`correction_proposal_id`) REFERENCES `arya_reconciliation_correction_proposal`(`correction_proposal_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_approval_recovery` ADD CONSTRAINT `arya_approval_recovery_approval_id_fkey` FOREIGN KEY (`approval_id`) REFERENCES `arya_reconciliation_approval`(`approval_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_approval_recovery` ADD CONSTRAINT `arya_approval_recovery_new_checker_id_fkey` FOREIGN KEY (`new_checker_id`) REFERENCES `arya_user`(`user_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_approval_recovery` ADD CONSTRAINT `arya_approval_recovery_actor_id_fkey` FOREIGN KEY (`actor_id`) REFERENCES `arya_user`(`user_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

