import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";

test("configures standalone events and children at one level and reports shared expenses once", {
  skip: process.env.ARYA_EVENT_CONFIG_TEST !== "isolated"
}, async () => {
  const url = new URL(process.env.DATABASE_URL!);
  assert.equal(url.protocol, "mysql:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.port, "33426");
  assert.match(url.pathname, /^\/arya_event_config_test(?:_[0-9a-f]{8})?$/);
  const { prisma } = await import("../src/lib/prisma.js");
  try {
    const [target] = await prisma.$queryRaw<Array<{ db: string; port: bigint; dir: string }>>`
      SELECT DATABASE() db, @@port port, @@datadir dir`;
    assert.equal(target.db, url.pathname.slice(1));
    assert.equal(Number(target.port), 33426);
    assert.match(target.dir, /arya-event-config-mysql-[0-9a-f]+[/\\]data[/\\]?$/i);
    const admin = await prisma.user.findFirstOrThrow({ where: { status: "ACTIVE", email: "event-config-test@aryatarray.local" } });
    const { app } = await import("../src/app.js");
    const { env } = await import("../src/config/env.js");
    const jwt = (await import("jsonwebtoken")).default;
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const base = `http://127.0.0.1:${address.port}/api`;
      const headers = { "Content-Type": "application/json", Authorization: `Bearer ${jwt.sign({}, env.jwtSecret, { subject: admin.id })}` };
      async function request(path: string, body?: object, method = body ? "POST" : "GET", expected = 200) {
        const response = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
        const payload = await response.json();
        assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(payload)}`);
        return payload;
      }
      const config = "/configuration/event-codes";
      const initial = (value: string) => ({ initialAccumulatedProfit: value, lastProfitCalculationDate: "2026-01-09",
        initialProfitRemark: "Synthetic historical close" });
      const creates = [
        { code: "901", eventName: "Standard with children", eventType: "STANDARD" },
        { code: "902", eventName: "Rupang", eventType: "TIME_BASED", ...initial("10") },
        { code: "903", eventName: "Single item", eventType: "ITEM_SALE", ...initial("5") },
        { code: "904", eventName: "Standalone standard", eventType: "STANDARD", ...initial("20") }
      ].map(input => ({ ...input, category: null, description: null, activeFlag: true }));
      const master = await request(config + "/execute", { creates });
      const byCode = new Map<string, string>(master.items.map((row: { code: string; id: string }) => [row.code, row.id]));
      const standard = byCode.get("901")!;
      const time = byCode.get("902")!;
      const sale = byCode.get("903")!;
      const rule = { unitAmount: "100.00", durationMonths: 6, activeFlag: true, remark: null };
      await request(config + "/time-rules/execute", { updates: [{ eventCodeId: time, input: rule }] });
      const child = (eventCodeId: string, childCode: string, terms = {}) => ({
        eventCodeId, childCode, childName: childCode, description: null, displayOrder: 10, activeFlag: true,
        capacity: null, unitAmount: null, durationMonths: null, ...terms
      });
      const added = await request(config + "/children/execute", { creates: [
        child(standard, "A"), child(standard, "B"),
        child(time, "AMITABHA", { capacity: 5, unitAmount: "200.00", durationMonths: 12 })
      ] });
      const childIds = new Map<string, string>(added.items.map((row: { childCode: string; id: string }) => [row.childCode, row.id]));
      const first = childIds.get("A")!;
      const second = childIds.get("B")!;
      await request(config + "/time-rules/execute", { updates: [{ eventCodeId: time, input: rule }] }, "POST", 409);
      await request(config + "/execute", { updates: [{ id: standard, input: { ...creates[0], ...initial("999") } }] }, "POST", 409);
      await request(`${config}/children/${first}/initial-profit`, initial("100"), "PUT");
      await request(`${config}/children/${second}/initial-profit`, initial("50"), "PUT");
      const history = await request(`${config}/children/${first}/initial-profit-history`);
      assert.equal(history.items[0].afterProfit, "100.00");

      const stock = { unitPrice: "70", openingStock: 3, reason: "Synthetic initial stock", idempotencyKey: randomUUID() };
      const configured = await request(`${config}/${sale}/item-sale/configure`, stock, "POST", 201);
      const itemId = configured.eventCodeChildId as string;
      assert.equal((await request(config + "/children")).some((row: { id: string }) => row.id === itemId), false);
      assert.equal((await request(config + "/item-sale/items")).find((row: { id: string }) => row.id === itemId).standaloneItem, true);
      await request(`${config}/${sale}/item-sale/configure`, stock, "POST", 409);

      const bank = await prisma.bankAccount.create({ data: { bankCode: "BCA", bankName: "Synthetic BCA", accountNo: "9990000001",
        accountName: "Synthetic account", openingBalance: "1000", openingBalanceDate: new Date("2026-01-01"), createdById: admin.id } });
      const statement = await prisma.bankStatementUpload.create({ data: { bankAccountId: bank.id, fileName: "synthetic-event-scope.csv",
        uploadedById: admin.id, status: "RAW", periodFrom: new Date("2026-01-10"), periodTo: new Date("2026-01-31") } });
      const transactionDate = new Date("2026-01-15");
      const debit = await prisma.bankTransaction.create({ data: { statementUploadId: statement.id, rowNo: 1,
        transactionDate, originalAmount: "-5", status: "RAW", sourceType: "BANK" } });
      const { updateTransactionFinalEventAtomic } = await import("../src/modules/reconciliation/statement-upload/statement-upload.repository.js");
      const saleReceipt = await prisma.bankTransaction.create({ data: { statementUploadId: statement.id, rowNo: 5,
        transactionDate, originalAmount: "70", status: "RAW", sourceType: "BANK", senderName: "SYNTHETIC" } });
      await updateTransactionFinalEventAtomic({ statementId: statement.id, transactionId: saleReceipt.id,
        eventCodeId: sale, itemSaleQuantity: 1, userId: admin.id });
      const purchase = await prisma.itemSalePurchase.findUniqueOrThrow({ where: { bankTransactionId: saleReceipt.id } });
      assert.equal(purchase.eventCodeChildId, itemId);
      assert.equal(purchase.totalAmount.toFixed(2), "70.00");
      await assert.rejects(updateTransactionFinalEventAtomic({ statementId: statement.id, transactionId: debit.id,
        eventCodeId: standard, eventCodeChildId: childIds.get("AMITABHA"), userId: admin.id }), /does not belong/);
      await updateTransactionFinalEventAtomic({ statementId: statement.id, transactionId: debit.id,
        eventCodeId: standard, eventCodeChildId: first, userId: admin.id });
      await prisma.bankTransaction.update({ where: { id: debit.id }, data: { status: "FINALIZED" } });
      for (const [index, childId, amount] of [[2, first, "40"], [3, second, "30"], [4, null, "-10"]] as const) {
        await prisma.bankTransaction.create({ data: { statementUploadId: statement.id, rowNo: index,
          transactionDate, eventCodeId: standard, eventCodeChildId: childId, originalAmount: amount, status: "FINALIZED", sourceType: "BANK" } });
      }
      await prisma.bankStatementUpload.update({ where: { id: statement.id }, data: { status: "FINALIZED", finalizedById: admin.id } });
      const report = await request(`/reconciliation/transaction-inquiry/event-profit?periodMode=CUSTOM&from=2026-01-10&to=2026-01-31&eventCodeId=${standard}`);
      assert.equal(report.aggregateAccumulatedProfit, "205.00");
      assert.deepEqual(report.rows.map((row: { scope: string; accumulatedProfit: string; periodExpense: string }) =>
        [row.scope, row.accumulatedProfit, row.periodExpense]), [["PARENT_TOTAL", "205.00", "15.00"], ["CHILD", "135.00", "5.00"], ["CHILD", "80.00", "0.00"]]);
      assert.equal(report.rows[0].sharedPeriodExpense, "10.00");
      await request(`${config}/children/${first}/initial-profit`, initial("101"), "PUT", 409);
      const pdf = await fetch(base + `/reconciliation/transaction-inquiry/event-profit/report?periodMode=CUSTOM&from=2026-01-10&to=2026-01-31&eventCodeId=${standard}`, { headers });
      assert.equal(pdf.status, 200);
      assert.match(Buffer.from(await pdf.arrayBuffer()).toString("latin1"), /205\.00/);

      await request(config + "/children/execute", { creates: [child(sale, "VARIANT")] });
      const promoted = (await request(config + "/item-sale/items")).find((row: { id: string }) => row.id === itemId);
      assert.equal(promoted.standaloneItem, false);
      assert.equal(promoted.itemSaleStockOnHand, 3);
      assert.equal(await prisma.itemSaleInventoryMovement.count({ where: { eventCodeChildId: itemId } }), 1);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  } finally {
    await prisma.$disconnect();
  }
});
