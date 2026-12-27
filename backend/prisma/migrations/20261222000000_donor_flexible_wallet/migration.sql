-- AlterTable
ALTER TABLE `arya_item_sale_fund` ADD COLUMN `transferred_amount` DECIMAL(20, 2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `arya_item_sale_fund_ledger` ADD COLUMN `member_event_carry_transfer_id` CHAR(36) NULL;

-- AlterTable
ALTER TABLE `arya_member_event_carry_transfer` ADD COLUMN `destination_flexible_wallet_id` CHAR(36) NULL,
    ADD COLUMN `destination_item_sale_fund_id` CHAR(36) NULL,
    ADD COLUMN `source_flexible_wallet_id` CHAR(36) NULL,
    ADD COLUMN `source_item_sale_fund_id` CHAR(36) NULL;

-- CreateTable
CREATE TABLE `arya_member_flexible_wallet` (
    `member_flexible_wallet_id` CHAR(36) NOT NULL,
    `member_id` CHAR(36) NOT NULL,
    `event_code_id` CHAR(36) NOT NULL,
    `wallet_type` VARCHAR(20) NOT NULL,
    `balance` DECIMAL(20, 2) NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `idx_member_flexible_wallet_type_balance`(`wallet_type`, `balance`),
    UNIQUE INDEX `uq_member_flexible_wallet_scope`(`member_id`, `event_code_id`),
    PRIMARY KEY (`member_flexible_wallet_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `arya_member_flexible_wallet_entry` (
    `member_flexible_wallet_entry_id` CHAR(36) NOT NULL,
    `member_flexible_wallet_id` CHAR(36) NOT NULL,
    `member_event_carry_transfer_id` CHAR(36) NULL,
    `item_sale_purchase_id` CHAR(36) NULL,
    `entry_type` VARCHAR(30) NOT NULL,
    `amount_delta` DECIMAL(20, 2) NOT NULL,
    `balance_after` DECIMAL(20, 2) NOT NULL,
    `reversal_of_entry_id` CHAR(36) NULL,
    `idempotency_key` VARCHAR(191) NOT NULL,
    `effective_date` DATE NOT NULL,
    `reason` VARCHAR(1000) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NOT NULL,

    UNIQUE INDEX `uq_member_flexible_wallet_reversal`(`reversal_of_entry_id`),
    UNIQUE INDEX `uq_member_flexible_wallet_entry_key`(`idempotency_key`),
    INDEX `idx_member_flexible_wallet_entry_wallet`(`member_flexible_wallet_id`, `created_at`),
    INDEX `idx_member_flexible_wallet_entry_transfer`(`member_event_carry_transfer_id`),
    INDEX `idx_member_flexible_wallet_entry_purchase`(`item_sale_purchase_id`),
    PRIMARY KEY (`member_flexible_wallet_entry_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `idx_item_sale_fund_ledger_carry_transfer` ON `arya_item_sale_fund_ledger`(`member_event_carry_transfer_id`);

-- CreateIndex
CREATE INDEX `idx_member_event_carry_transfer_source_item` ON `arya_member_event_carry_transfer`(`source_item_sale_fund_id`, `status`, `effective_date`);

-- CreateIndex
CREATE INDEX `idx_member_event_carry_transfer_destination_item` ON `arya_member_event_carry_transfer`(`destination_item_sale_fund_id`);

-- CreateIndex
CREATE INDEX `idx_member_event_carry_transfer_source_flexible` ON `arya_member_event_carry_transfer`(`source_flexible_wallet_id`);

-- CreateIndex
CREATE INDEX `idx_member_event_carry_transfer_destination_flexible` ON `arya_member_event_carry_transfer`(`destination_flexible_wallet_id`);

-- AddForeignKey
ALTER TABLE `arya_item_sale_fund_ledger` ADD CONSTRAINT `fk_item_sale_fund_ledger_carry_transfer` FOREIGN KEY (`member_event_carry_transfer_id`) REFERENCES `arya_member_event_carry_transfer`(`member_event_carry_transfer_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_member_flexible_wallet` ADD CONSTRAINT `arya_member_flexible_wallet_member_id_fkey` FOREIGN KEY (`member_id`) REFERENCES `arya_member`(`member_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_member_flexible_wallet` ADD CONSTRAINT `arya_member_flexible_wallet_event_code_id_fkey` FOREIGN KEY (`event_code_id`) REFERENCES `arya_event_code`(`event_code_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_member_flexible_wallet_entry` ADD CONSTRAINT `arya_member_flexible_wallet_entry_member_flexible_wallet_id_fkey` FOREIGN KEY (`member_flexible_wallet_id`) REFERENCES `arya_member_flexible_wallet`(`member_flexible_wallet_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_member_flexible_wallet_entry` ADD CONSTRAINT `arya_member_flexible_wallet_entry_member_event_carry_transf_fkey` FOREIGN KEY (`member_event_carry_transfer_id`) REFERENCES `arya_member_event_carry_transfer`(`member_event_carry_transfer_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_member_flexible_wallet_entry` ADD CONSTRAINT `arya_member_flexible_wallet_entry_item_sale_purchase_id_fkey` FOREIGN KEY (`item_sale_purchase_id`) REFERENCES `arya_item_sale_purchase`(`item_sale_purchase_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_member_flexible_wallet_entry` ADD CONSTRAINT `arya_member_flexible_wallet_entry_reversal_of_entry_id_fkey` FOREIGN KEY (`reversal_of_entry_id`) REFERENCES `arya_member_flexible_wallet_entry`(`member_flexible_wallet_entry_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_member_flexible_wallet_entry` ADD CONSTRAINT `arya_member_flexible_wallet_entry_created_by_fkey` FOREIGN KEY (`created_by`) REFERENCES `arya_user`(`user_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_member_event_carry_transfer` ADD CONSTRAINT `arya_member_event_carry_transfer_source_item_sale_fund_id_fkey` FOREIGN KEY (`source_item_sale_fund_id`) REFERENCES `arya_item_sale_fund`(`item_sale_fund_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_member_event_carry_transfer` ADD CONSTRAINT `arya_member_event_carry_transfer_destination_item_sale_fund_fkey` FOREIGN KEY (`destination_item_sale_fund_id`) REFERENCES `arya_item_sale_fund`(`item_sale_fund_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_member_event_carry_transfer` ADD CONSTRAINT `arya_member_event_carry_transfer_source_flexible_wallet_id_fkey` FOREIGN KEY (`source_flexible_wallet_id`) REFERENCES `arya_member_flexible_wallet`(`member_flexible_wallet_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_member_event_carry_transfer` ADD CONSTRAINT `arya_member_event_carry_transfer_destination_flexible_walle_fkey` FOREIGN KEY (`destination_flexible_wallet_id`) REFERENCES `arya_member_flexible_wallet`(`member_flexible_wallet_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
