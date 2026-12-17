import { z } from "zod";
import { adjustItemSaleStockSchema, allocateItemSaleWalletSchema, configureItemSaleSchema, itemSaleAllocationParamsSchema, itemSaleChildParamsSchema, itemSaleFundParamsSchema, itemSaleTransactionParamsSchema, reverseItemSaleWalletAllocationSchema, updateItemSalePriceSchema } from "./item-sale.schema.js";
import { adjustItemSaleStock, allocateItemSaleWallet, configureItemSale, configureStandaloneItemSale, getItemSaleConfig, getItemSaleWalletFund, getItemSaleWalletSummary, retryItemSalePurchase, reverseItemSaleWalletAllocation, updateItemSalePrice } from "./item-sale.service.js";
export async function detail(req, res) {
    const { childId } = itemSaleChildParamsSchema.parse(req.params);
    res.json(await getItemSaleConfig(childId));
}
export async function configure(req, res) {
    const { childId } = itemSaleChildParamsSchema.parse(req.params);
    res.status(201).json(await configureItemSale(childId, configureItemSaleSchema.parse(req.body), req.auth.userId));
}
export async function configureStandalone(req, res) {
    const eventCodeId = z.string().uuid().parse(req.params.eventCodeId);
    res.status(201).json(await configureStandaloneItemSale(eventCodeId, configureItemSaleSchema.parse(req.body), req.auth.userId));
}
export async function price(req, res) {
    const { childId } = itemSaleChildParamsSchema.parse(req.params);
    res.json(await updateItemSalePrice(childId, updateItemSalePriceSchema.parse(req.body), req.auth.userId));
}
export async function stock(req, res) {
    const { childId } = itemSaleChildParamsSchema.parse(req.params);
    res.json(await adjustItemSaleStock(childId, adjustItemSaleStockSchema.parse(req.body), req.auth.userId));
}
export async function retry(req, res) {
    const { transactionId } = itemSaleTransactionParamsSchema.parse(req.params);
    res.json(await retryItemSalePurchase(transactionId, req.auth.userId));
}
export async function wallet(req, res) {
    res.json(await getItemSaleWalletSummary());
}
export async function walletFund(req, res) {
    const { fundId } = itemSaleFundParamsSchema.parse(req.params);
    res.json(await getItemSaleWalletFund(fundId));
}
export async function allocateWallet(req, res) {
    const input = allocateItemSaleWalletSchema.parse(req.body);
    res.status(201).json(await allocateItemSaleWallet({ ...input, userId: req.auth.userId }));
}
export async function reverseWalletAllocation(req, res) {
    const { allocationId } = itemSaleAllocationParamsSchema.parse(req.params);
    const input = reverseItemSaleWalletAllocationSchema.parse(req.body);
    res.json(await reverseItemSaleWalletAllocation({ allocationId, reason: input.reason, userId: req.auth.userId }));
}
