-- Nullable fields preserve every existing Event Code without a synthetic balance.
ALTER TABLE `arya_event_code`
  ADD COLUMN `opening_balance` DECIMAL(19, 2) NULL,
  ADD COLUMN `opening_balance_date` DATE NULL,
  ADD COLUMN `opening_balance_remark` VARCHAR(1000) NULL,
  ADD COLUMN `opening_balance_locked_at` DATETIME(3) NULL;

ALTER TABLE `arya_event_code`
  ADD CONSTRAINT `chk_event_opening_balance_complete`
  CHECK (`opening_balance` IS NULL AND `opening_balance_date` IS NULL
    OR `opening_balance` IS NOT NULL AND `opening_balance_date` IS NOT NULL
       AND `opening_balance_remark` IS NOT NULL AND CHAR_LENGTH(TRIM(`opening_balance_remark`)) > 0);

CREATE TABLE `arya_event_opening_balance_history` (
  `event_opening_balance_history_id` CHAR(36) NOT NULL,
  `event_code_id` CHAR(36) NOT NULL,
  `before_balance` DECIMAL(19, 2) NULL,
  `after_balance` DECIMAL(19, 2) NULL,
  `before_date` DATE NULL,
  `after_date` DATE NULL,
  `before_remark` VARCHAR(1000) NULL,
  `after_remark` VARCHAR(1000) NULL,
  `changed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `changed_by` CHAR(36) NOT NULL,
  INDEX `idx_event_opening_history_event_time` (`event_code_id`, `changed_at`),
  INDEX `idx_event_opening_history_user` (`changed_by`),
  PRIMARY KEY (`event_opening_balance_history_id`),
  CONSTRAINT `fk_event_opening_history_event` FOREIGN KEY (`event_code_id`) REFERENCES `arya_event_code` (`event_code_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk_event_opening_history_user` FOREIGN KEY (`changed_by`) REFERENCES `arya_user` (`user_id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE INDEX `idx_bank_transaction_event_status_date`
  ON `arya_bank_transaction` (`event_code_id`, `status`, `transaction_date`);
