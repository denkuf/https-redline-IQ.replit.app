import type { Request, Response, NextFunction } from "express";
import { and, eq, lt } from "drizzle-orm";
import { db } from "./db";
import { aiRequests, quickScans, advocateMessages } from "@shared/schema";
import { getSession, isAuthenticated } from "./replit_integrations/auth/routes";
import { storage } from "./storage";

export const aiPath = /^\/api\/(?:contracts(?:\/upload|\/\d+\/(?:reanalyze|answers|compare))?|quick-scan|quick-scans\/\d+\/retry|screenshot-intelligence|advocate-chat|negotiation-coach|emergency)$/;

function savedReference(path: string, value: any) {
  if (path.endsWith("/compare") && typeof value?.newContractId === "number") {
    return { __savedResource: "comparison", id: value.newContractId, comparison: value.comparison };
  }
  if (!value || typeof value.id !== "number") return value;
  const kind = path.startsWith("/api/contracts") ? "contract"
    : /quick-scan|screenshot-intelligence/.test(path) ? "scan"
      : path === "/api/advocate-chat" ? "chat" : undefined;
  return kind ? { __savedResource: kind, id: value.id } : value;
}

async function resolveReference(value: any, userId: string) {
  if (!value?.__savedResource) return value;
  if (value.__savedResource === "contract") return storage.getContract(value.id, userId);
  if (value.__savedResource === "comparison") {
    const contract = await storage.getContract(value.id, userId);
    return contract ? { comparison: value.comparison, newContractId: contract.id } : undefined;
  }
  if (value.__savedResource === "scan") {
    const [scan] = await db.select().from(quickScans).where(and(eq(quickScans.id, value.id), eq(quickScans.userId, userId)));
    return scan;
  }
  const [message] = await db.select().from(advocateMessages).where(and(eq(advocateMessages.id, value.id), eq(advocateMessages.userId, userId)));
  return message;
}

export async function rememberCreatedRecord(req: Request, record: unknown) {
  const id = (req as any).aiRequestId;
  if (id) await db.update(aiRequests).set({ result: savedReference(req.path, record) }).where(eq(aiRequests.id, id));
}

export function aiReplay(req: Request, res: Response, next: NextFunction) {
  if (req.method !== "POST" || !aiPath.test(req.path)) return next();
  // Cached results must obey the same verification checks as fresh requests.
  isAuthenticated(req, res, () => { void replayAuthorized(req, res, next); });
}

async function replayAuthorized(req: Request, res: Response, next: NextFunction) {
  const key = req.get("Idempotency-Key");
  const user = getSession(req);
  if (!user || !key) return next();
  if (!/^[a-f0-9-]{36}$/i.test(key)) return res.status(400).json({ message: "Invalid request key." });
  const id = `${user.userId}:${key}`;
  try {
    // Expire saved responses after one day.
    await db.delete(aiRequests).where(lt(aiRequests.createdAt, new Date(Date.now() - 86400000)));
    const created = await db.insert(aiRequests).values({ id, path: req.path }).onConflictDoNothing().returning();
    if (!created.length) {
      const [prior] = await db.select().from(aiRequests).where(eq(aiRequests.id, id));
      if (prior.path !== req.path) return res.status(409).json({ message: "This request key belongs to another operation." });
      const processingLimit = req.path.endsWith("/compare") ? 360000 : 180000;
      if (prior.state === "completed" || (prior.result && Date.now() - prior.createdAt.getTime() > processingLimit)) {
        const result = await resolveReference(prior.result, user.userId);
        return result ? res.json(result) : res.status(404).json({ message: "The saved record no longer exists." });
      }
      if (Date.now() - prior.createdAt.getTime() < processingLimit) {
        res.setHeader("Retry-After", "5");
        return res.status(409).json({ message: "This request is still processing. Wait a moment, then retry; it will not create a duplicate." });
      }
      await db.update(aiRequests).set({ createdAt: new Date() }).where(eq(aiRequests.id, id));
    }
    (req as any).aiRequestId = id;
    const send = res.json.bind(res);
    res.json = ((body: unknown) => {
      const store = res.statusCode < 400
        ? db.update(aiRequests).set({ state: "completed", result: savedReference(req.path, body) }).where(eq(aiRequests.id, id))
        : db.delete(aiRequests).where(eq(aiRequests.id, id));
      Promise.resolve(store).then(() => send(body)).catch(() => {
        res.status(503);
        send({ message: "Could not confirm the saved response. Retry the same request." });
      });
      return res;
    }) as typeof res.json;
    next();
  } catch (error) { next(error); }
}
