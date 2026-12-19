ALTER TABLE `arya_event_campaign`
  ADD COLUMN `event_code_child_id` CHAR(36) NULL;

CREATE INDEX `idx_event_campaign_child_parent`
  ON `arya_event_campaign`(`event_code_child_id`, `event_code_id`);

ALTER TABLE `arya_event_campaign`
  ADD CONSTRAINT `fk_event_campaign_child_parent`
  FOREIGN KEY (`event_code_child_id`, `event_code_id`)
  REFERENCES `arya_event_code_child`(`event_code_child_id`, `event_code_id`)
  ON DELETE RESTRICT ON UPDATE RESTRICT;
