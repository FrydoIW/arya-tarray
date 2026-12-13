-- AlterTable
ALTER TABLE `arya_member_event_carry_transfer` ADD COLUMN `destination_standard_event_id` CHAR(36) NULL,
    ADD COLUMN `source_standard_event_id` CHAR(36) NULL;

-- CreateTable
CREATE TABLE `arya_standard_fund_allocation` (
    `standard_fund_allocation_id` CHAR(36) NOT NULL,
    `event_code_id` CHAR(36) NOT NULL,
    `member_id` CHAR(36) NOT NULL,
    `carry_transfer_id` CHAR(36) NOT NULL,
    `amount_delta` DECIMAL(20, 2) NOT NULL,
    `effective_date` DATE NOT NULL,
    `reason` VARCHAR(1000) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NOT NULL,

    UNIQUE INDEX `uq_standard_fund_transfer`(`carry_transfer_id`),
    INDEX `idx_standard_fund_date`(`event_code_id`, `effective_date`),
    PRIMARY KEY (`standard_fund_allocation_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `arya_member_event_carry_transfer` ADD CONSTRAINT `arya_member_event_carry_transfer_source_standard_event_id_fkey` FOREIGN KEY (`source_standard_event_id`) REFERENCES `arya_event_code`(`event_code_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_member_event_carry_transfer` ADD CONSTRAINT `arya_member_event_carry_transfer_destination_standard_event_fkey` FOREIGN KEY (`destination_standard_event_id`) REFERENCES `arya_event_code`(`event_code_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_standard_fund_allocation` ADD CONSTRAINT `arya_standard_fund_allocation_event_code_id_fkey` FOREIGN KEY (`event_code_id`) REFERENCES `arya_event_code`(`event_code_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_standard_fund_allocation` ADD CONSTRAINT `arya_standard_fund_allocation_member_id_fkey` FOREIGN KEY (`member_id`) REFERENCES `arya_member`(`member_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_standard_fund_allocation` ADD CONSTRAINT `arya_standard_fund_allocation_carry_transfer_id_fkey` FOREIGN KEY (`carry_transfer_id`) REFERENCES `arya_member_event_carry_transfer`(`member_event_carry_transfer_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `arya_standard_fund_allocation` ADD CONSTRAINT `arya_standard_fund_allocation_created_by_fkey` FOREIGN KEY (`created_by`) REFERENCES `arya_user`(`user_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

