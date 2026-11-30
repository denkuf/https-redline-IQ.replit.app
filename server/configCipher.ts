import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

function key(secret: string) {
  if (!secret) throw new Error("A persistent SESSION_SECRET is required to store email configuration securely.");
  return Buffer.from(hkdfSync("sha256", secret, "redlineiq", "smtp-at-rest:v1", 32));
}
export function encryptConfig(value: object, secret: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret), nonce);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return ["enc", "v1", nonce.toString("base64"), cipher.getAuthTag().toString("base64"), ciphertext.toString("base64")].join(":");
}
export function decryptConfig(value: string, secret: string): Record<string, string> {
  const [prefix, version, nonce, tag, ciphertext] = value.split(":");
  if (prefix !== "enc" || version !== "v1" || !nonce || !tag || !ciphertext) throw new Error("Invalid email configuration envelope.");
  const decipher = createDecipheriv("aes-256-gcm", key(secret), Buffer.from(nonce, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64")), decipher.final()]).toString("utf8"));
}
