/**
 * Database-backed system configuration.
 * Values saved here take precedence over environment variables for the same keys.
 */
import { db } from "./db";
import { systemConfig } from "@shared/schema";
import { and, eq } from "drizzle-orm";
import { encryptConfig, decryptConfig } from "./configCipher";

const SMTP_KEYS = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "EMAIL_FROM"] as const;
export type SmtpConfigKey = typeof SMTP_KEYS[number];

export async function getSmtpConfig(): Promise<Partial<Record<SmtpConfigKey, string>>> {
    const rows = await db
      .select()
      .from(systemConfig)
      .where(eq(systemConfig.key, "smtp_config"));
    if (rows.length && rows[0].value) {
      const value = rows[0].value;
      if (value.startsWith("enc:")) return decryptConfig(value, process.env.SESSION_SECRET || "");
      const legacy = JSON.parse(value);
      // Upgrade existing saved credentials without exposing or deleting them.
      await db.update(systemConfig).set({ value: encryptConfig(legacy, process.env.SESSION_SECRET || "") })
        .where(and(eq(systemConfig.key, "smtp_config"), eq(systemConfig.value, value)));
      return legacy;
    }
  return {};
}

export async function saveSmtpConfig(config: Partial<Record<SmtpConfigKey, string>>): Promise<void> {
  const value = encryptConfig(config, process.env.SESSION_SECRET || "");
  await db
    .insert(systemConfig)
    .values({ key: "smtp_config", value })
    .onConflictDoUpdate({ target: systemConfig.key, set: { value, updatedAt: new Date() } });
}

export async function removeSavedSmtpCredentials(): Promise<boolean> {
  const config = await getSmtpConfig();
  const hadSavedCredentials = Boolean(config.SMTP_USER || config.SMTP_PASS);
  if (!hadSavedCredentials) return false;

  delete config.SMTP_USER;
  delete config.SMTP_PASS;
  await saveSmtpConfig(config);
  return true;
}
