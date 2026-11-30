import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID, createHash } from "node:crypto";
import express from "express";
import session from "express-session";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { users, sessions, passwordResetTokens } from "@shared/models/auth";
import { authStorage } from "./replit_integrations/auth/storage";
import { registerAuthRoutes } from "./replit_integrations/auth/routes";
import { issuePasswordReset, consumePasswordReset } from "./passwordReset";

const ids: string[] = [];
const sent: { text: string; requireDelivery?: boolean }[] = [];
let emailConfigured = true;
let emailFailure = false;
const app = express();
app.use(express.json());
app.use(session({ secret: randomUUID(), resave: false, saveUninitialized: false }));
registerAuthRoutes(app, {
  isConfigured: async () => emailConfigured,
  send: async (email) => {
    if (emailFailure) throw new Error("Simulated delivery failure");
    sent.push(email);
  },
});
const server = app.listen(0, "127.0.0.1");
await new Promise<void>(resolve => server.on("listening", resolve));
const port = (server.address() as { port: number }).port;
const post = async (path: string, body: unknown) => {
  const response = await fetch(`http://127.0.0.1:${port}/api/auth/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return { response, body: await response.json() };
};
async function fixture() {
  const id = randomUUID();
  ids.push(id);
  const [user] = await db.insert(users).values({ id, email: `${id}@example.invalid`, emailVerified: false }).returning();
  return user;
}
after(async () => {
  for (const id of ids) {
    await db.delete(sessions).where(eq(sessions.sid, `reset-test-${id}`));
    await db.delete(users).where(eq(users.id, id));
  }
  await new Promise<void>(resolve => server.close(() => resolve()));
  await db.$client.end();
});

test("passwordless account can reset, verify ownership and log in without losing identity", async () => {
  const user = await fixture();
  await db.insert(sessions).values({
    sid: `reset-test-${user.id}`, expire: new Date(Date.now() + 60000),
    sess: { passport: { user: { claims: { sub: user.id } } } },
  });
  const token = await issuePasswordReset(user.id);
  assert.ok(token);
  const [stored] = await db.select().from(passwordResetTokens).where(eq(passwordResetTokens.userId, user.id));
  assert.notEqual(stored.tokenHash, token);
  assert.equal(stored.tokenHash, createHash("sha256").update(token).digest("hex"));
  assert.equal(await issuePasswordReset(user.id), null, "email issuance is throttled");
  const invalid = await post("reset-password", { token, password: "short" });
  assert.equal(invalid.response.status, 400);
  const reset = await post("reset-password", { token, password: "New-test-password-29!" });
  assert.equal(reset.response.status, 200);
  assert.equal(JSON.stringify(reset.body).includes(token), false);
  const updated = await authStorage.getUser(user.id);
  assert.equal(updated?.id, user.id);
  assert.equal(updated?.emailVerified, true);
  const revoked = await db.select().from(sessions).where(eq(sessions.sid, `reset-test-${user.id}`));
  assert.equal(revoked.length, 0);
  const login = await post("login", { email: user.email, password: "New-test-password-29!" });
  assert.equal(login.response.status, 200);
  assert.equal(login.body.id, user.id);
  assert.equal((await post("login", { email: user.email, password: "wrong-password" })).response.status, 401);
  assert.equal((await post("reset-password", { token, password: "Another-password!" })).response.status, 400);
});

test("expired, replaced and malformed tokens cannot change a password", async () => {
  const user = await fixture();
  const first = await issuePasswordReset(user.id);
  assert.ok(first);
  await db.update(passwordResetTokens).set({ createdAt: new Date(Date.now() - 61000) }).where(eq(passwordResetTokens.userId, user.id));
  const second = await issuePasswordReset(user.id);
  assert.ok(second);
  assert.equal(await consumePasswordReset(first, "Example-password!"), false);
  await db.update(passwordResetTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(passwordResetTokens.userId, user.id));
  assert.equal(await consumePasswordReset(second, "Example-password!"), false);
  assert.equal(await consumePasswordReset("invalid", "Example-password!"), false);
  assert.equal((await authStorage.getUser(user.id))?.passwordHash, null);
});

test("concurrent resets consume a token only once", async () => {
  const user = await fixture();
  const token = await issuePasswordReset(user.id);
  assert.ok(token);
  const results = await Promise.all([
    consumePasswordReset(token, "Password-one!"),
    consumePasswordReset(token, "Password-two!"),
  ]);
  assert.equal(results.filter(Boolean).length, 1);
});

test("forgot-password validates email and reset rejects oversized bcrypt input", async () => {
  assert.equal((await post("forgot-password", { email: "invalid" })).response.status, 400);
  assert.equal((await post("reset-password", { token: "a".repeat(64), password: "a".repeat(73) })).response.status, 400);
});

test("reset requests email a private link and do not disclose account existence", async () => {
  const user = await fixture();
  const before = sent.length;
  const known = await post("forgot-password", { email: user.email });
  const unknown = await post("forgot-password", { email: `${randomUUID()}@example.invalid` });
  assert.equal(known.response.status, 200);
  assert.equal(unknown.response.status, 200);
  assert.deepEqual(known.body, unknown.body);
  assert.equal(sent.length, before + 1);
  assert.equal(sent.at(-1)?.requireDelivery, true);
  const token = sent.at(-1)?.text.match(/#token=([a-f0-9]{64})/)?.[1];
  assert.ok(token);
  assert.equal(JSON.stringify(known.body).includes(token), false);
  assert.equal((await post("reset-password", { token, password: "Email-reset-password!" })).response.status, 200);
});

test("missing SMTP and delivery errors are reported instead of claiming mail was sent", async () => {
  const user = await fixture();
  emailConfigured = false;
  assert.equal((await post("forgot-password", { email: user.email })).response.status, 503);
  assert.equal((await post("forgot-password", { email: `${randomUUID()}@example.invalid` })).response.status, 503);
  emailConfigured = true;
  emailFailure = true;
  assert.equal((await post("forgot-password", { email: user.email })).response.status, 503);
  emailFailure = false;
});
