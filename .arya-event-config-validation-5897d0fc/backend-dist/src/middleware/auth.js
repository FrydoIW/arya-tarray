import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
export function requireAuth(req, res, next) {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) {
        res.status(401).json({ message: "Authentication required" });
        return;
    }
    try {
        const token = header.slice(7);
        const payload = jwt.verify(token, env.jwtSecret);
        if (!payload.sub) {
            res.status(401).json({ message: "Invalid or expired token" });
            return;
        }
        req.auth = { userId: payload.sub };
        next();
    }
    catch {
        res.status(401).json({ message: "Invalid or expired token" });
    }
}
