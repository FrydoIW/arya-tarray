-- AlterTable
ALTER TABLE `arya_item_sale_purchase` ADD COLUMN `wallet_purchase_key` VARCHAR(191) NULL,
    MODIFY `bank_transaction_id` CHAR(36) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `uq_item_sale_wallet_purchase_key` ON `arya_item_sale_purchase`(`wallet_purchase_key`);
