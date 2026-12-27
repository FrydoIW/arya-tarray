import type { NextFunction, Request, Response } from "express";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../lib/http.js";
import { captureRequestScope } from "./request-trace.js";

export async function requireActiveUser(req: Request, _res: Response, next: NextFunction) {
  try {
    const userId = req.auth?.userId;

    if (!userId) {
      return next(new HttpError(401, "Authentication required"));
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { status: true }
    });

    if (!user || user.status !== "ACTIVE") {
      return next(new HttpError(401, "User is inactive or no longer available"));
    }

    next();
  } catch (error) {
    next(error);
  }
}

export function requireMenuAccess(menuCode: string) {
  return async function menuAccessMiddleware(req: Request, _res: Response, next: NextFunction) {
    captureRequestScope();
    try {
      const userId = req.auth?.userId;

      if (!userId) {
        return next(new HttpError(401, "Authentication required"));
      }

      const access = await prisma.userRole.findFirst({
        where: {
          userId,
          role: {
            is: {
              activeFlag: true,
              roleMenus: {
                some: {
                  menu: {
                    is: {
                      menuCode,
                      menuType: "PAGE",
                      activeFlag: true
                    }
                  }
                }
              }
            }
          }
        },
        select: { userId: true }
      });

      if (!access) {
        return next(new HttpError(403, `Access denied for menu ${menuCode}`));
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}
