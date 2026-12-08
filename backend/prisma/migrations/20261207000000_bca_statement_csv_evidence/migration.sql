ALTER TABLE `arya_bank_statement_upload_attempt`
  ADD COLUMN `source_file_format` VARCHAR(4) NULL,
  ADD COLUMN `source_period_from` DATE NULL,
  ADD COLUMN `source_period_to` DATE NULL,
  ADD COLUMN `source_currency_code` CHAR(3) NULL,
  ADD COLUMN `source_opening_balance` DECIMAL(20, 2) NULL,
  ADD COLUMN `source_closing_balance` DECIMAL(20, 2) NULL;

ALTER TABLE `arya_bank_statement_upload_duplicate`
  ADD COLUMN `source_branch_code` VARCHAR(4) NULL,
  ADD COLUMN `source_running_balance` DECIMAL(20, 2) NULL;

ALTER TABLE `arya_bank_transaction`
  ADD COLUMN `source_worksheet_row` INTEGER NULL,
  ADD COLUMN `source_branch_code` VARCHAR(4) NULL,
  ADD COLUMN `source_running_balance` DECIMAL(20, 2) NULL;
