import assert from "node:assert/strict";
import { test } from "node:test";
import { itemSaleTotal, suggestedItemSaleQuantity } from "../../frontend/src/features/reconciliation/statement-upload/utils/statement-upload.utils.js";

test("item sale suggestion uses whole units while leaving overpayment separate", () => {
  assert.equal(suggestedItemSaleQuantity("100000.00", "100000.00", 10), 1);
  assert.equal(suggestedItemSaleQuantity("150000.00", "100000.00", 10), 1);
  assert.equal(suggestedItemSaleQuantity("200000.00", "100000.00", 10), 2);
  assert.equal(suggestedItemSaleQuantity("50000.00", "100000.00", 10), null);
  assert.equal(suggestedItemSaleQuantity("200000.00", "100000.00", 1), null);
  assert.equal(itemSaleTotal("100000.00", 1), "100000.00");
});
