import { randomUUID } from "node:crypto";
import { and, eq, gt, lte, sql } from "drizzle-orm";
import { adminEmailTestAttempts } from "@shared/schema";
import { db } from "./db";
import { TEST_EMAIL_COOLDOWN_MS } from "./email";

const retryAfterExpression = sql<number>`
  GREATEST(0, CEIL(EXTRACT(EPOCH FROM (${adminEmailTestAttempts.cooldownUntil} - now())))::integer)
`;

export interface TestEmailAttempt {
  reservationId: string;
  inFlight: boolean;
  retryAfterSeconds: number;
}

export async function reserveTestEmailAttempt(userId: string): Promise<{
  reserved: boolean;
  attempt: TestEmailAttempt;
}> {
  const reservationId = randomUUID();
  const [reserved] = await db
    .insert(adminEmailTestAttempts)
    .values({
      userId,
      reservationId,
      cooldownUntil: sql`now() + (${TEST_EMAIL_COOLDOWN_MS} * interval '1 millisecond')`,
      inFlight: true,
    })
    .onConflictDoUpdate({
      target: adminEmailTestAttempts.userId,
      set: {
        reservationId,
        cooldownUntil: sql`now() + (${TEST_EMAIL_COOLDOWN_MS} * interval '1 millisecond')`,
        inFlight: true,
        updatedAt: sql`now()`,
      },
      setWhere: lte(adminEmailTestAttempts.cooldownUntil, sql`now()`),
    })
    .returning({
      reservationId: adminEmailTestAttempts.reservationId,
      inFlight: adminEmailTestAttempts.inFlight,
      retryAfterSeconds: retryAfterExpression,
    });

  if (reserved) return { reserved: true, attempt: reserved };

  const [existing] = await db
    .select({
      reservationId: adminEmailTestAttempts.reservationId,
      inFlight: adminEmailTestAttempts.inFlight,
      retryAfterSeconds: retryAfterExpression,
    })
    .from(adminEmailTestAttempts)
    .where(eq(adminEmailTestAttempts.userId, userId))
    .limit(1);

  if (!existing) throw new Error("Test email cooldown reservation disappeared.");
  return { reserved: false, attempt: existing };
}

export async function getTestEmailRetryAfterSeconds(
  userId: string,
  reservationId: string,
): Promise<number> {
  const [attempt] = await db
    .select({ retryAfterSeconds: retryAfterExpression })
    .from(adminEmailTestAttempts)
    .where(and(
      eq(adminEmailTestAttempts.userId, userId),
      eq(adminEmailTestAttempts.reservationId, reservationId),
    ))
    .limit(1);
  return attempt?.retryAfterSeconds ?? 0;
}

export async function getActiveTestEmailCooldownSeconds(userId: string): Promise<number> {
  const [attempt] = await db
    .select({ retryAfterSeconds: retryAfterExpression })
    .from(adminEmailTestAttempts)
    .where(and(
      eq(adminEmailTestAttempts.userId, userId),
      gt(adminEmailTestAttempts.cooldownUntil, sql`now()`),
    ))
    .limit(1);
  return attempt?.retryAfterSeconds ?? 0;
}

export async function finishTestEmailAttempt(userId: string, reservationId: string): Promise<void> {
  await db
    .update(adminEmailTestAttempts)
    .set({ inFlight: false, updatedAt: sql`now()` })
    .where(and(
      eq(adminEmailTestAttempts.userId, userId),
      eq(adminEmailTestAttempts.reservationId, reservationId),
    ));
}
