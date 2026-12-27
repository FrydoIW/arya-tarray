ALTER TABLE `arya_standard_fund_allocation`
  ADD COLUMN `event_code_child_id` CHAR(36) NULL;

CREATE INDEX `idx_standard_fund_child_parent`
  ON `arya_standard_fund_allocation`(`event_code_child_id`, `event_code_id`);

ALTER TABLE `arya_standard_fund_allocation`
  ADD CONSTRAINT `fk_standard_fund_allocation_child_parent`
  FOREIGN KEY (`event_code_child_id`, `event_code_id`)
  REFERENCES `arya_event_code_child`(`event_code_child_id`, `event_code_id`)
  ON DELETE RESTRICT ON UPDATE RESTRICT;
