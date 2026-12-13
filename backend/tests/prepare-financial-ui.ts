/** One-time synthetic UI fixture. Refuses every non-isolated database. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import bcrypt from "bcryptjs";
import { prisma } from "../src/lib/prisma.js";

const value = process.env.ARYA_FINANCIAL_UI_URL;
const credentialFile = process.env.ARYA_FINANCIAL_UI_CREDENTIAL_FILE;
assert.ok(value && credentialFile, "Set ARYA_FINANCIAL_UI_URL and ARYA_FINANCIAL_UI_CREDENTIAL_FILE.");
const target = new URL(value);
assert.equal(target.protocol, "mysql:");
assert.equal(target.hostname, "127.0.0.1");
assert.ok(target.port && target.port !== "3306");
assert.match(target.pathname, /^\/arya_financial_ui_\w+$/);
assert.equal(process.env.DATABASE_URL, value);
const [identity] = await prisma.$queryRaw<Array<{ currentDb: string; dataDir: string }>>`SELECT DATABASE() AS currentDb, @@datadir AS dataDir`;
assert.equal(identity.currentDb, target.pathname.slice(1));
assert.match(identity.dataDir, /[\\/]arya-csv-mysql-[^\\/]+[\\/]?$/);
assert.equal(await prisma.user.count(), 0, "Use a newly migrated, empty isolated database.");

const openingDate = new Date(process.env.ARYA_FIXTURE_DATE ?? "2026-01-01");
assert.ok(Number.isFinite(openingDate.getTime()));
const makerPassword = randomBytes(24).toString("base64url");
const checkerPassword = randomBytes(24).toString("base64url");
const pages = [
  ["RECON_STATEMENT_UPLOAD", "Statement Upload", "/reconciliation/statement-upload", "RECONCILIATION"],
  ["RECON_EDIT_INCOME", "Edit Income", "/reconciliation/edit-income", "RECONCILIATION"],
  ["RECON_TRANSACTION_INQUIRY", "Transaction Inquiry", "/reconciliation/transaction-inquiry", "RECONCILIATION"],
  ["APPROVAL_SIGN", "Sign Approval", "/approval/sign-approval", "APPROVAL_LINE"],
  ["MEMBER_REGISTRATION", "Member Registration", "/member/registration", "MEMBER"],
  ["MEMBER_DATA", "Member Data", "/member/data", "MEMBER"],
  ["CONFIG_EVENT_CODE", "Event Code", "/configuration/event-code", "CONFIGURATION"],
  ["CONFIG_APPROVAL", "Approval", "/configuration/approval", "CONFIGURATION"],
  ["CONFIG_BANK_ACCOUNT", "Bank Account", "/configuration/bank-account", "CONFIGURATION"],
  ["MONITORING_TIME_BASED", "Time Based", "/monitoring/time-based", "MONITORING"],
  ["MONITORING_CAMPAIGN", "Campaign", "/monitoring/campaign", "MONITORING"]
] as const;

try {
  await prisma.$transaction(async tx => {
    const maker = await tx.user.create({ data: { fullName: "Synthetic Maker", email: "financial-maker@example.invalid",
      passwordHash: await bcrypt.hash(makerPassword, 12), status: "ACTIVE" } });
    const checker = await tx.user.create({ data: { fullName: "Synthetic Checker", email: "financial-checker@example.invalid",
      passwordHash: await bcrypt.hash(checkerPassword, 12), status: "ACTIVE" } });
    const makerRole = await tx.role.create({ data: { roleCode: "FIN_UI_MAKER", roleName: "Financial UI Maker", activeFlag: true } });
    const checkerRole = await tx.role.create({ data: { roleCode: "FIN_UI_CHECKER", roleName: "Financial UI Checker", activeFlag: true } });
    await tx.userRole.createMany({ data: [{ userId: maker.id, roleId: makerRole.id }, { userId: checker.id, roleId: checkerRole.id }] });
    const groups = new Map<string, string>();
    for (const [index, code] of ["RECONCILIATION", "APPROVAL_LINE", "MEMBER", "CONFIGURATION", "MONITORING"].entries()) {
      const row = await tx.menu.create({ data: { menuCode: code, menuName: code, menuType: "GROUP",
        displayOrder: (index + 1) * 10, activeFlag: true } });
      groups.set(code, row.id);
    }
    for (const [index, [menuCode, menuName, route, parent]] of pages.entries()) {
      const menu = await tx.menu.create({ data: { menuCode, menuName, route, menuType: "PAGE",
        parentMenuId: groups.get(parent), displayOrder: (index + 1) * 10, activeFlag: true } });
      await tx.roleMenu.create({ data: { roleId: menuCode === "APPROVAL_SIGN" ? checkerRole.id : makerRole.id, menuId: menu.id } });
      if (menuCode === "RECON_TRANSACTION_INQUIRY" || menuCode === "CONFIG_EVENT_CODE")
        await tx.roleMenu.create({ data: { roleId: checkerRole.id, menuId: menu.id } });
      if (menuCode === "RECON_STATEMENT_UPLOAD")
        await tx.approvalConfig.create({ data: { menuId: menu.id,
          approvers: { create: { approverUserId: checker.id } } } });
    }
    await tx.bankAccount.create({ data: { bankCode: "BCA", bankName: "Synthetic BCA", accountNo: "0123456789",
      accountName: "SYNTHETIC FINANCIAL TEST", currencyCode: "IDR", openingBalance: "1000000.00",
      openingBalanceDate: new Date(openingDate.getTime() - 86_400_000), createdById: maker.id, updatedById: maker.id } });
    const specs = [
      ["017", "Synthetic Rupang", "TIME_BASED", "500000.00"],
      ["018", "Synthetic Item Sale", "ITEM_SALE", "0.00"],
      ["019", "Synthetic Campaign", "CAMPAIGN", "0.00"],
      ["020", "Synthetic Standard", "STANDARD", "0.00"]
    ] as const;
    const events = new Map<string, string>();
    for (const [code, eventName, eventType, openingBalance] of specs) {
      const event = await tx.eventCode.create({ data: { code, eventName, eventType, openingBalance,
        openingBalanceDate: openingDate, openingBalanceRemark: "Synthetic allocated opening; wallet baseline assumed zero",
        createdById: maker.id, updatedById: maker.id } });
      events.set(code, event.id);
    }
    await tx.eventCodeChild.create({ data: { eventCodeId: events.get("017")!, childCode: "UNIT",
      childName: "Synthetic Rupang Unit", capacity: 10, unitAmount: "100000.00", durationMonths: 1 } });
    const item = await tx.eventCodeChild.create({ data: { eventCodeId: events.get("018")!, childCode: "ITEM",
      childName: "Synthetic Item" } });
    await tx.itemSaleConfig.create({ data: { eventCodeChildId: item.id, unitPrice: "50000.00",
      stockOnHand: 10, createdById: maker.id, updatedById: maker.id } });
    await tx.eventCampaign.create({ data: { eventCodeId: events.get("019")!, campaignName: "Synthetic Campaign",
      targetAmount: "1000000.00" } });
  });
  writeFileSync(credentialFile, `Isolated financial UI test only\nDatabase: ${target.pathname.slice(1)} on 127.0.0.1:${target.port}\nMaker: financial-maker@example.invalid\nPassword: ${makerPassword}\nChecker: financial-checker@example.invalid\nPassword: ${checkerPassword}\n`, { flag: "wx", mode: 0o600 });
  process.stdout.write(`Prepared isolated UI database ${target.pathname.slice(1)}; credentials saved locally.\n`);
} finally {
  await prisma.$disconnect();
}
