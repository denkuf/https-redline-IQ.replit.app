import type { Request, Response, NextFunction } from "express";
import { getSession } from "./replit_integrations/auth/routes";

export function isAdminUser(userId: string): boolean {
  return (process.env.ADMIN_USER_IDS || "").split(",").map(s => s.trim()).filter(Boolean).includes(userId);
}
export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const session = getSession(req);
  if (!session || !isAdminUser(session.userId)) return res.status(403).json({ message: "Administrator access required." });
  next();
}
