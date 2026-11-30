import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { db } from "./db";
import { users, passwordResetTokens, sessions } from "@shared/models/auth";

const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export async function issuePasswordReset(userId: string): Promise<string | null> {
  const token = randomBytes(32).toString("hex");
  const now = new Date();
  const values = { userId, tokenHash: digest(token), expiresAt: new Date(now.getTime() + 3600000), createdAt: now };
  const rows = await db.insert(passwordResetTokens).values(values).onConflictDoUpdate({
    target: passwordResetTokens.userId,
    set: values,
    setWhere: lt(passwordResetTokens.createdAt, new Date(now.getTime() - 60000)),
  }).returning({ id: passwordResetTokens.userId });
  return rows.length ? token : null;
}

export async function consumePasswordReset(token: string, password: string): Promise<boolean> {
  if (!/^[a-f0-9]{64}$/.test(token)) return false;
  const passwordHash = await bcrypt.hash(password, 12);
  return db.transaction(async (tx) => {
    // DELETE ... RETURNING makes a token single-use even for simultaneous requests.
    const [reset] = await tx.delete(passwordResetTokens).where(and(
      eq(passwordResetTokens.tokenHash, digest(token)),
      gt(passwordResetTokens.expiresAt, new Date()),
    )).returning();
    if (!reset) return false;
    await tx.update(users).set({
      passwordHash, emailVerified: true, verificationCode: null,
      verificationCodeExpiresAt: null, updatedAt: new Date(),
    }).where(eq(users.id, reset.userId));
    await tx.delete(sessions).where(sql`
      ${sessions.sess}->>'userId' = ${reset.userId}
      OR ${sessions.sess}#>>'{passport,user,claims,sub}' = ${reset.userId}
      OR ${sessions.sess}#>>'{passport,user,id}' = ${reset.userId}
    `);
    return true;
  });
}
