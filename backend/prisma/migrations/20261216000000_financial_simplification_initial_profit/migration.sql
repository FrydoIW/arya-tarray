-- Initial accumulated profit is a historical reporting value, distinct from
-- the legacy event opening fund balance. Existing opening values are not copied.
ALTER TABLE `arya_event_code`
  ADD COLUMN `initial_accumulated_profit` DECIMAL(19, 2) NULL,
  ADD COLUMN `last_profit_calculation_date` DATE NULL,
  ADD COLUMN `initial_profit_remark` VARCHAR(1000) NULL;

ALTER TABLE `arya_event_code`
  ADD CONSTRAINT `chk_event_initial_profit_complete`
  CHECK (`initial_accumulated_profit` IS NULL AND `last_profit_calculation_date` IS NULL
    OR `initial_accumulated_profit` IS NOT NULL AND `last_profit_calculation_date` IS NOT NULL
       AND `initial_profit_remark` IS NOT NULL AND CHAR_LENGTH(TRIM(`initial_profit_remark`)) > 0);

CREATE TABLE `arya_event_initial_profit_history` (
  `event_initial_profit_history_id` CHAR(36) NOT NULL,
  `event_code_id` CHAR(36) NOT NULL,
  `before_profit` DECIMAL(19, 2) NULL,
  `after_profit` DECIMAL(19, 2) NULL,
  `before_date` DATE NULL,
  `after_date` DATE NULL,
  `before_remark` VARCHAR(1000) NULL,
  `after_remark` VARCHAR(1000) NULL,
  `changed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `changed_by` CHAR(36) NOT NULL,
  INDEX `idx_event_initial_profit_history_event_time` (`event_code_id`, `changed_at`),
  INDEX `idx_event_initial_profit_history_user` (`changed_by`),
  PRIMARY KEY (`event_initial_profit_history_id`),
  CONSTRAINT `fk_event_initial_profit_history_event` FOREIGN KEY (`event_code_id`) REFERENCES `arya_event_code` (`event_code_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk_event_initial_profit_history_user` FOREIGN KEY (`changed_by`) REFERENCES `arya_user` (`user_id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
