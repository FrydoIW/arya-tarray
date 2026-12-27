-- Legacy Event Opening Balance and Financial Baseline data must be empty.
-- Refuse to discard historical evidence on installations that still use it.
CREATE PROCEDURE `arya_assert_event_opening_unused`()
BEGIN
  IF (SELECT COUNT(*) FROM `arya_event_opening_balance_history`) > 0
     OR (SELECT COUNT(*) FROM `arya_financial_baseline`) > 0
     OR (SELECT COUNT(*) FROM `arya_event_code` WHERE `opening_balance` IS NOT NULL) > 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Legacy Event Opening Balance contains data; migration aborted';
  END IF;
END;

CALL `arya_assert_event_opening_unused`();
DROP PROCEDURE `arya_assert_event_opening_unused`;

-- DropForeignKey
ALTER TABLE `arya_event_opening_balance_history` DROP FOREIGN KEY `fk_event_opening_history_event`;

-- DropForeignKey
ALTER TABLE `arya_event_opening_balance_history` DROP FOREIGN KEY `fk_event_opening_history_user`;

-- DropForeignKey
ALTER TABLE `arya_financial_baseline` DROP FOREIGN KEY `arya_financial_baseline_created_by_fkey`;

-- DropForeignKey
ALTER TABLE `arya_financial_baseline` DROP FOREIGN KEY `arya_financial_baseline_decided_by_fkey`;

-- DropForeignKey
ALTER TABLE `arya_financial_baseline` DROP FOREIGN KEY `arya_financial_baseline_supersedes_id_fkey`;

-- DropForeignKey
ALTER TABLE `arya_financial_baseline_audit` DROP FOREIGN KEY `arya_financial_baseline_audit_actor_id_fkey`;

-- DropForeignKey
ALTER TABLE `arya_financial_baseline_audit` DROP FOREIGN KEY `arya_financial_baseline_audit_financial_baseline_id_fkey`;

-- DropForeignKey
ALTER TABLE `arya_financial_baseline_line` DROP FOREIGN KEY `arya_financial_baseline_line_bank_account_id_fkey`;

-- DropForeignKey
ALTER TABLE `arya_financial_baseline_line` DROP FOREIGN KEY `arya_financial_baseline_line_event_code_id_fkey`;

-- DropForeignKey
ALTER TABLE `arya_financial_baseline_line` DROP FOREIGN KEY `arya_financial_baseline_line_financial_baseline_id_fkey`;

-- AlterTable
ALTER TABLE `arya_event_code` DROP CHECK `chk_event_opening_balance_complete`;

ALTER TABLE `arya_event_code` DROP COLUMN `opening_balance`,
    DROP COLUMN `opening_balance_date`,
    DROP COLUMN `opening_balance_locked_at`,
    DROP COLUMN `opening_balance_remark`;

-- DropTable
DROP TABLE `arya_event_opening_balance_history`;

-- DropTable
DROP TABLE `arya_financial_baseline`;

-- DropTable
DROP TABLE `arya_financial_baseline_audit`;

-- DropTable
DROP TABLE `arya_financial_baseline_line`;

