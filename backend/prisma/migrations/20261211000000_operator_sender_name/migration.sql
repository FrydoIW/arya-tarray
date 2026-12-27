-- The bank-parsed sender_name remains original evidence. Draft review may store
-- an operator correction separately; arya_bank_transaction_history records each
-- change, actor, timestamp and required reason.
ALTER TABLE `arya_bank_transaction`
  ADD COLUMN `operator_sender_name` VARCHAR(255) NULL;
