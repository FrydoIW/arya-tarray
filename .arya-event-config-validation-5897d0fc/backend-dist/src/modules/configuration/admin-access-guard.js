import { HttpError } from "../../lib/http.js";
export const ADMIN_RECOVERY_MENU_CODES = ["CONFIG_ROLE", "CONFIG_USER"];
export function hasAdministrativeRecoveryAccess(users) {
    return users.some((user) => {
        if (user.status !== "ACTIVE")
            return false;
        const effectiveMenuCodes = new Set();
        for (const userRole of user.userRoles) {
            if (!userRole.role.activeFlag)
                continue;
            for (const roleMenu of userRole.role.roleMenus) {
                const menu = roleMenu.menu;
                if (menu.menuType === "PAGE" && menu.activeFlag) {
                    effectiveMenuCodes.add(menu.menuCode);
                }
            }
        }
        return ADMIN_RECOVERY_MENU_CODES.every((menuCode) => effectiveMenuCodes.has(menuCode));
    });
}
export function shouldRejectAdministrativeAccessLoss(hadAccessBefore, hasAccessAfter) {
    return hadAccessBefore && !hasAccessAfter;
}
export async function loadAdministrativeRecoveryAccess(client) {
    const users = await client.user.findMany({
        where: { status: "ACTIVE" },
        select: {
            status: true,
            userRoles: {
                select: {
                    role: {
                        select: {
                            activeFlag: true,
                            roleMenus: {
                                select: {
                                    menu: {
                                        select: {
                                            menuCode: true,
                                            menuType: true,
                                            activeFlag: true
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    });
    return hasAdministrativeRecoveryAccess(users);
}
export async function assertAdministrativeRecoveryAccessPreserved(client, hadAccessBefore) {
    if (!hadAccessBefore)
        return;
    const hasAccessAfter = await loadAdministrativeRecoveryAccess(client);
    if (shouldRejectAdministrativeAccessLoss(hadAccessBefore, hasAccessAfter)) {
        throw new HttpError(409, "Perubahan ditolak karena harus selalu tersisa minimal satu user ACTIVE yang memiliki akses Configuration Role dan User.");
    }
}
