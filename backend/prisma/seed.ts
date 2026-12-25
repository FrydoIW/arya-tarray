import "dotenv/config";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const ADMIN_EMAIL = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim() || "admin@aryatarray.local";
const ADMIN_NAME = process.env.BOOTSTRAP_ADMIN_NAME?.trim() || "Arya Tarray Admin";

const NAV_GROUPS = [
  { menuCode: "MONITORING", menuName: "Monitoring", displayOrder: 10 },
  { menuCode: "RECONCILIATION", menuName: "Reconciliation", displayOrder: 20 },
  { menuCode: "APPROVAL_LINE", menuName: "Approval Line", displayOrder: 30 },
  { menuCode: "MEMBER", menuName: "Donatur", displayOrder: 35 },
  { menuCode: "CONFIGURATION", menuName: "Configuration", displayOrder: 40 }
] as const;

const NAV_PAGES = [
  { menuCode: "MONITORING_DASHBOARD", menuName: "Dashboard", route: "/dashboard", parent: "MONITORING", displayOrder: 10 },
  { menuCode: "MONITORING_TIME_BASED", menuName: "Time Based Monitoring", route: "/monitoring/time-based", parent: "MONITORING", displayOrder: 20 },
  { menuCode: "MONITORING_CAMPAIGN", menuName: "Campaign Monitoring", route: "/monitoring/campaign", parent: "MONITORING", displayOrder: 30 },
  { menuCode: "MONITORING_STANDARD", menuName: "Standard Monitoring", route: "/monitoring/standard", parent: "MONITORING", displayOrder: 40 },
  { menuCode: "MONITORING_ITEM_SALE", menuName: "Item Sale Monitoring", route: "/monitoring/item-sale", parent: "MONITORING", displayOrder: 50 },
  { menuCode: "RECON_STATEMENT_UPLOAD", menuName: "Statement Upload", route: "/reconciliation/statement-upload", parent: "RECONCILIATION", displayOrder: 10 },
  { menuCode: "RECON_EDIT_INCOME", menuName: "Edit Income", route: "/reconciliation/edit-income", parent: "RECONCILIATION", displayOrder: 20 },
  { menuCode: "RECON_TRANSACTION_INQUIRY", menuName: "Transaction Inquiry", route: "/reconciliation/transaction-inquiry", parent: "RECONCILIATION", displayOrder: 30 },
  { menuCode: "APPROVAL_SIGN", menuName: "Sign Approval", route: "/approval/sign-approval", parent: "APPROVAL_LINE", displayOrder: 10 },
  { menuCode: "MEMBER_REGISTRATION", menuName: "Registrasi Donatur", route: "/member/registration", parent: "MEMBER", displayOrder: 10 },
  { menuCode: "MEMBER_DATA", menuName: "Data Donatur", route: "/member/data", parent: "MEMBER", displayOrder: 20 },
  { menuCode: "CONFIG_ROLE", menuName: "Role", route: "/configuration/role", parent: "CONFIGURATION", displayOrder: 10 },
  { menuCode: "CONFIG_USER", menuName: "User", route: "/configuration/user", parent: "CONFIGURATION", displayOrder: 20 },
  { menuCode: "CONFIG_EVENT_CODE", menuName: "Event Code", route: "/configuration/event-code", parent: "CONFIGURATION", displayOrder: 30 },
  { menuCode: "CONFIG_APPROVAL", menuName: "Approval", route: "/configuration/approval", parent: "CONFIGURATION", displayOrder: 40 },
  { menuCode: "CONFIG_BANK_ACCOUNT", menuName: "Bank Account", route: "/configuration/bank-account", parent: "CONFIGURATION", displayOrder: 50 }
] as const;

function bootstrapAdminPassword() {
  const value = process.env.BOOTSTRAP_ADMIN_PASSWORD?.trim();
  if (!value) {
    throw new Error(
      "BOOTSTRAP_ADMIN_PASSWORD is required only when the bootstrap admin does not exist yet."
    );
  }
  if (value.length < 12) {
    throw new Error("BOOTSTRAP_ADMIN_PASSWORD must contain at least 12 characters.");
  }
  return value;
}

async function ensureRole(roleCode: string, roleName: string, description: string) {
  const existing = await prisma.role.findFirst({ where: { roleCode } });

  if (existing) {
    return existing;
  }

  return prisma.role.create({
    data: { roleCode, roleName, description, activeFlag: true }
  });
}

async function ensureAdmin(adminRoleId: string) {
  const existing = await prisma.user.findFirst({ where: { email: ADMIN_EMAIL } });

  const admin = existing
    ? existing
    : await prisma.user.create({
        data: {
          fullName: ADMIN_NAME,
          email: ADMIN_EMAIL,
          passwordHash: await bcrypt.hash(bootstrapAdminPassword(), 12),
          status: "ACTIVE"
        }
      });

  await prisma.userRole.upsert({
    where: {
      userId_roleId: {
        userId: admin.id,
        roleId: adminRoleId
      }
    },
    update: {},
    create: {
      userId: admin.id,
      roleId: adminRoleId
    }
  });

  return admin;
}

async function stampRoleAudit(roleIds: string[], userId: string) {
  await prisma.role.updateMany({
    where: { id: { in: roleIds }, createdById: null },
    data: { createdById: userId }
  });
  await prisma.role.updateMany({
    where: { id: { in: roleIds }, updatedById: null },
    data: { updatedById: userId }
  });
}

async function ensureEventCode(
  code: string,
  eventName: string,
  description: string,
  userId: string
) {
  const existing = await prisma.eventCode.findFirst({ where: { code } });

  if (existing) {
    return existing;
  }

  return prisma.eventCode.create({
    data: {
      code,
      eventName,
      description,
      activeFlag: true,
      createdById: userId,
      updatedById: userId
    }
  });
}

async function ensureMenu(input: {
  menuCode: string;
  menuName: string;
  route: string | null;
  menuType: "GROUP" | "PAGE";
  displayOrder: number;
  parentMenuId: string | null;
  userId: string;
}) {
  const existing = await prisma.menu.findFirst({ where: { menuCode: input.menuCode } });

  const data = {
    menuName: input.menuName,
    route: input.route,
    menuType: input.menuType,
    displayOrder: input.displayOrder,
    parentMenuId: input.parentMenuId,
    activeFlag: true,
    updatedById: input.userId
  };

  if (existing) {
    return prisma.menu.update({ where: { id: existing.id }, data });
  }

  return prisma.menu.create({
    data: {
      ...data,
      menuCode: input.menuCode,
      createdById: input.userId
    }
  });
}

async function ensureNavigation(userId: string, adminRoleId: string) {
  const groupIds = new Map<string, string>();

  for (const group of NAV_GROUPS) {
    const menu = await ensureMenu({
      menuCode: group.menuCode,
      menuName: group.menuName,
      route: null,
      menuType: "GROUP",
      displayOrder: group.displayOrder,
      parentMenuId: null,
      userId
    });
    groupIds.set(group.menuCode, menu.id);
  }

  for (const page of NAV_PAGES) {
    const parentMenuId = groupIds.get(page.parent) ?? null;
    const menu = await ensureMenu({
      menuCode: page.menuCode,
      menuName: page.menuName,
      route: page.route,
      menuType: "PAGE",
      displayOrder: page.displayOrder,
      parentMenuId,
      userId
    });

    await prisma.roleMenu.upsert({
      where: { roleId_menuId: { roleId: adminRoleId, menuId: menu.id } },
      update: {},
      create: { roleId: adminRoleId, menuId: menu.id, createdById: userId }
    });
  }
}

async function main() {
  const bootstrapAdmin = await prisma.user.findFirst({
    where: { email: ADMIN_EMAIL },
    select: { id: true }
  });
  if (!bootstrapAdmin) {
    bootstrapAdminPassword();
  }

  const roles = await Promise.all([
    ensureRole("ADMIN", "Administrator", "Full system administration access"),
    ensureRole("OPERATOR", "Reconciliation Operator", "Statement and reconciliation operator"),
    ensureRole("APPROVER", "Approval Signer", "Reconciliation approval signer"),
    ensureRole("VIEWER", "Inquiry Viewer", "Read-only operational access")
  ]);

  const adminRole = roles.find((role) => role.roleCode === "ADMIN")!;
  const admin = await ensureAdmin(adminRole.id);
  await stampRoleAudit(roles.map((role) => role.id), admin.id);

  await Promise.all([
    ensureEventCode("017", "Rupang", "Donation allocation for Rupang", admin.id),
    ensureEventCode("058", "Sangha Dana", "Donation allocation for Sangha Dana", admin.id),
    ensureEventCode("075", "Proyek Bhutan", "Donation allocation for Proyek Bhutan", admin.id)
  ]);

  await ensureNavigation(admin.id, adminRole.id);

  console.log("Arya Tarray foundation seed completed.");
  console.log(`Bootstrap admin: ${ADMIN_EMAIL}`);
  console.log("Existing admin credentials were not modified by this seed.");
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => prisma.$disconnect());
