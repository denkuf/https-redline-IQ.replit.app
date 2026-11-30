/**
 * Bounded, opt-in LIVE provider comparison test with fictional data only.
 * ACCEPTANCE_ORIGIN=https://<development-host> npx tsx script/acceptance-comparison.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { eq, sql } from "drizzle-orm";
import { db } from "../server/db";
import { storage } from "../server/storage";
import { users, sessions } from "../shared/schema";

const origin = process.env.ACCEPTANCE_ORIGIN;
assert.ok(origin && /^https:\/\/[^/]+\.replit\.dev$/.test(origin), "Supply the development preview origin.");
const id = `live-acceptance-${randomUUID()}`;
const email = `${id}@example.invalid`;
const password = `Fictional-${randomUUID()}!`;
const source = "Fictional Services Agreement. Vendor provides monthly website maintenance for Customer for $100 per month. Vendor may increase prices without limit. Customer must give 90 days notice to cancel. The contract renews automatically each year. Customer indemnifies Vendor for all claims.";
const revised = "Fictional Services Agreement. Vendor provides monthly website maintenance for Customer for $100 per month. Vendor may increase prices by no more than three percent per year after giving 30 days written notice. Customer may cancel at any time with 30 days notice. Renewal requires both parties' written agreement. Each party indemnifies the other only for claims caused by its own negligence. Each party's liability is limited to fees paid in the preceding twelve months, except for fraud or willful misconduct.";
try {
  await db.insert(users).values({ id, email, emailVerified: true, passwordHash: await bcrypt.hash(password, 4) });
  const login = await fetch(`${origin}/api/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const original = await storage.createContract({
    userId: id, name: "Fictional live comparison", extractedText: source, status: "completed",
    analysis: {
      summary: { whatItIs: "A website maintenance services agreement", partiesInvolved: ["Vendor", "Customer"], userObligations: ["Pay $100 monthly"], otherPartyObligations: ["Maintain the website"] },
      keyTerms: [{ category: "Fee", value: "$100 per month" }, { category: "Cancellation", value: "90 days notice" }],
      riskFlags: [{ title: "Uncapped price increases", severity: "High", explanation: "Costs may increase without a contractual limit.", clauseQuote: "Vendor may increase prices without limit.", clauseReference: "Pricing", confidence: 0.95 }],
      verdict: { riskScore: 85, verdict: "Do Not Sign", topRisks: [], negotiationPriorities: ["Cap price changes"], reasoning: "Uncapped increases, broad indemnity and long cancellation notice create substantial exposure." },
    },
  });
  const key = randomUUID();
  const compare = () => {
    const form = new FormData();
    form.append("file", new Blob([revised], { type: "text/plain" }), "fictional-revised.txt");
    return fetch(`${origin}/api/contracts/${original.id}/compare`, {
      method: "POST", headers: { Cookie: cookie, "Idempotency-Key": key }, body: form, signal: AbortSignal.timeout(330000),
    });
  };
  const start = Date.now();
  const response = await compare();
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.ok(result.comparison.summary.length > 10);
  assert.ok(result.comparison.changes.length > 0);
  assert.equal(result.comparison.previousRiskScore, 85);
  const saved = await storage.getContract(result.newContractId, id);
  assert.equal(saved?.status, "completed");
  assert.equal(saved?.extractedText, revised);
  assert.equal(result.comparison.newRiskScore, saved?.analysis?.verdict?.riskScore);
  const replay = await (await compare()).json();
  assert.equal(replay.newContractId, saved?.id);
  assert.equal((await storage.getAllContracts(id)).length, 2);
  const settings = await (await fetch(`${origin}/api/account/settings`, { headers: { Cookie: cookie } })).json();
  console.log(JSON.stringify({
    liveComparison: "passed", elapsedSeconds: Math.round((Date.now() - start) / 1000),
    changes: result.comparison.changes.length, oldScore: 85, newScore: result.comparison.newRiskScore,
    savedVersion: "complete and source-grounded", duplicateRetry: "same saved version",
    emailStatus: settings.emailStatus,
  }, null, 2));
} finally {
  await storage.deleteAllUserData(id);
  await db.delete(sessions).where(sql`${sessions.sess}->>'userId' = ${id}`);
  await db.delete(users).where(eq(users.id, id));
  await (db as any).$client.end();
}
