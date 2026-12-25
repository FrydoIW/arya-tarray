import { prisma } from "../../../lib/prisma.js";
import { centsToDecimal, decimalStringToCents } from "../../../lib/money.js";

function add(map: Map<string, bigint>, key: string, amount: bigint) {
  map.set(key, (map.get(key) ?? 0n) + amount);
}

export async function getItemSaleMonitoringWorkspace() {
  const events = await prisma.eventCode.findMany({
    where: { eventType: "ITEM_SALE" },
    select: {
      id: true, code: true, eventName: true, activeFlag: true,
      children: {
        select: {
          id: true, childCode: true, childName: true, activeFlag: true, displayOrder: true,
          itemSaleConfig: { select: { unitPrice: true, stockOnHand: true } }
        },
        orderBy: [{ displayOrder: "asc" }, { childCode: "asc" }]
      }
    },
    orderBy: { code: "asc" }
  });
  const eventIds = events.map(event => event.id);
  const childIds = events.flatMap(event => event.children.map(child => child.id));
  const [sales, wallets, funds] = await Promise.all([
    childIds.length ? prisma.itemSalePurchase.groupBy({
      by: ["eventCodeChildId"],
      where: { eventCodeChildId: { in: childIds }, status: "CONFIRMED" },
      _sum: { quantity: true, totalAmount: true },
      _count: { _all: true }
    }) : [],
    eventIds.length ? prisma.memberFlexibleWallet.groupBy({
      by: ["eventCodeId"],
      where: { eventCodeId: { in: eventIds }, walletType: "ITEM_SALE" },
      _sum: { balance: true }
    }) : [],
    eventIds.length ? prisma.itemSaleFund.findMany({
      where: { ownershipStatus: "ATTRIBUTED", status: { not: "REVERSED" }, unallocatedAmount: { gt: 0 },
        bankTransaction: { eventCodeId: { in: eventIds } } },
      select: { unallocatedAmount: true, bankTransaction: { select: { eventCodeId: true } } }
    }) : []
  ]);

  const soldByChild = new Map(sales.map(row => [row.eventCodeChildId, row]));
  const creditByEvent = new Map<string, bigint>();
  for (const row of wallets) add(creditByEvent, row.eventCodeId, decimalStringToCents(row._sum.balance?.toString() ?? "0"));
  for (const row of funds) {
    if (row.bankTransaction.eventCodeId) add(creditByEvent, row.bankTransaction.eventCodeId, decimalStringToCents(row.unallocatedAmount.toString()));
  }

  const eventRows = events.map(event => {
    const products = event.children.filter(child => child.itemSaleConfig).map(child => {
      const sale = soldByChild.get(child.id);
      return {
        eventCodeChildId: child.id,
        childCode: child.childCode,
        childName: child.childName,
        activeFlag: child.activeFlag,
        unitPrice: child.itemSaleConfig!.unitPrice.toFixed(2),
        stockOnHand: child.itemSaleConfig!.stockOnHand,
        soldQuantity: sale?._sum.quantity ?? 0,
        salesAmount: sale?._sum.totalAmount?.toFixed(2) ?? "0.00",
        purchaseCount: sale?._count._all ?? 0
      };
    });
    const soldQuantity = products.reduce((sum, row) => sum + row.soldQuantity, 0);
    const salesCents = products.reduce((sum, row) => sum + decimalStringToCents(row.salesAmount), 0n);
    const stockOnHand = products.reduce((sum, row) => sum + row.stockOnHand, 0);
    return {
      eventCodeId: event.id,
      code: event.code,
      eventName: event.eventName,
      activeFlag: event.activeFlag,
      stockOnHand,
      soldQuantity,
      salesAmount: centsToDecimal(salesCents),
      shoppingCredit: centsToDecimal(creditByEvent.get(event.id) ?? 0n),
      products
    };
  });

  return {
    summary: {
      productCount: eventRows.reduce((sum, row) => sum + row.products.length, 0),
      stockOnHand: eventRows.reduce((sum, row) => sum + row.stockOnHand, 0),
      soldQuantity: eventRows.reduce((sum, row) => sum + row.soldQuantity, 0),
      salesAmount: centsToDecimal(eventRows.reduce((sum, row) => sum + decimalStringToCents(row.salesAmount), 0n)),
      shoppingCredit: centsToDecimal(eventRows.reduce((sum, row) => sum + decimalStringToCents(row.shoppingCredit), 0n))
    },
    events: eventRows,
    generatedAt: new Date()
  };
}
