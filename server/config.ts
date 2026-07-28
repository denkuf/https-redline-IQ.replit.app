/**
 * Database-backed system configuration.
 * Values saved here take precedence over environment variables for the same keys.
 */
import { db } from "./db";
import { systemConfig } from "@shared/schema";
import { eq } from "drizzle-orm";

const SMTP_KEYS = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "EMAIL_FROM"] as const;
export type SmtpConfigKey = typeof SMTP_KEYS[number];

export async function getSmtpConfig(): Promise<Partial<Record<SmtpConfigKey, string>>> {
  try {
    const rows = await db
      .select()
      .from(systemConfig)
      .where(eq(systemConfig.key, "smtp_config"));
    if (rows.length && rows[0].value) {
      return JSON.parse(rows[0].value) as Partial<Record<SmtpConfigKey, string>>;
    }
  } catch {
    // table may not exist yet — fall through to empty
  }
  return {};
}

export async function saveSmtpConfig(config: Partial<Record<SmtpConfigKey, string>>): Promise<void> {
  const value = JSON.stringify(config);
  await db
    .insert(systemConfig)
    .values({ key: "smtp_config", value })
    .onConflictDoUpdate({ target: systemConfig.key, set: { value, updatedAt: new Date() } });
}
