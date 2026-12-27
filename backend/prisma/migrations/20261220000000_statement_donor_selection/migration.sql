ALTER TABLE `arya_bank_transaction`
  ADD COLUMN `draft_member_id` CHAR(36) NULL,
  ADD COLUMN `draft_member_selection_source` VARCHAR(20) NULL,
  ADD INDEX `idx_bank_transaction_draft_member` (`draft_member_id`),
  ADD CONSTRAINT `fk_bank_transaction_draft_member`
    FOREIGN KEY (`draft_member_id`) REFERENCES `arya_member`(`member_id`)
    ON DELETE RESTRICT ON UPDATE RESTRICT;
