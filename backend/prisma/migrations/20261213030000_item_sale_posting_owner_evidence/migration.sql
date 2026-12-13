-- AlterTable
ALTER TABLE `arya_item_sale_fund_ledger` ADD COLUMN `economic_effective_date` DATE NULL,
    ADD COLUMN `posting_owner_member_id` CHAR(36) NULL,
    ADD COLUMN `posting_ownership_status` VARCHAR(20) NULL,
    ADD COLUMN `purchase_total_snapshot` DECIMAL(20, 2) NULL,
    ADD COLUMN `purchase_version_snapshot` INTEGER UNSIGNED NULL;

-- AddForeignKey
ALTER TABLE `arya_item_sale_fund_ledger` ADD CONSTRAINT `arya_item_sale_fund_ledger_posting_owner_member_id_fkey` FOREIGN KEY (`posting_owner_member_id`) REFERENCES `arya_member`(`member_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

