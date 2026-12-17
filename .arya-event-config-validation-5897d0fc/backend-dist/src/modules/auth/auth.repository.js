import { prisma } from "../../lib/prisma.js";
const userWithRoles = {
    userRoles: {
        include: {
            role: {
                include: {
                    roleMenus: {
                        include: {
                            menu: true
                        }
                    }
                }
            }
        }
    }
};
export function findUserByEmail(email) {
    return prisma.user.findFirst({
        where: { email },
        include: userWithRoles
    });
}
export function findUserById(id) {
    return prisma.user.findUnique({
        where: { id },
        include: userWithRoles
    });
}
