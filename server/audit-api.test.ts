import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer, request as httpRequest, type Server } from "node:http";
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { db } from "./db";
import { users, sessions, contracts, signedContracts, contractObligations, recurringObligations, quickScans, aiRequests, userSettings, advocateMessages, notifications, systemConfig, adminEmailTestAttempts } from "@shared/schema";
import { storage } from "./storage";
import { reserveTestEmailAttempt } from "./testEmailCooldown";
import JSZip from "jszip";
import { jsPDF } from "jspdf";
import { generateRedlineDocx, generatePdfExport, generateTextExport, generateNegotiationPackPdf } from "./export";
import { getSmtpConfig, saveSmtpConfig } from "./config";
import { setEmailTransportFactoryForTests } from "./email";
import { loadRedlineReview, StaleRedlineReviewError } from "../client/src/lib/redlineReview";
import { MAX_UPLOAD_FILE_SIZE_BYTES, MAX_UPLOAD_TOTAL_SIZE_BYTES } from "@shared/uploadLimits";
import { findRedlineConflicts, residualUnlimitedLiability, unresolvedRedlinePlaceholders, unsupportedCommercialAssumptions } from "@shared/redlineSafety";
import { contractExportFilename, contractExportTitle } from "@shared/contractNaming";

const source = "Vendor may increase prices without limit. Customer must give 90 days notice to cancel.";
const analysis = {
  summary: { whatItIs: "A recurring services contract", partiesInvolved: ["Vendor", "Customer"], userObligations: ["Give notice"], otherPartyObligations: [] },
  keyTerms: [{ category: "Notice", value: "90 days" }],
  riskFlags: [{ title: "Unrestricted increases", severity: "High", explanation: "The vendor can increase the price without a cap.", clauseQuote: "Vendor may increase prices without limit.", clauseReference: "Pricing", confidence: 0.95,
    negotiation: { whatItDoes: "Allows uncapped price changes.", whyItsRisky: "Costs can become unaffordable.", suggestedChangePlain: "Cap annual increases at three percent.", suggestedChangeFormal: "Annual increases shall not exceed three percent.", negotiationScript: "Please agree to an annual cap." } }],
  verdict: { riskScore: 85, verdict: "High Risk", topRisks: [], negotiationPriorities: [], reasoning: "Uncapped increases and lengthy notice restrict the customer's choices." },
};

test("contract titles prefer an explicit name, a numbered document heading, and then a useful filename", async () => {
  const { generateContractName } = await import("./fileParser");
  const headedText = "\n1\nFictional QA Agreement 94\n\nVendor may increase prices without limit.";
  assert.equal(generateContractName(headedText, "document.pdf"), "Fictional QA Agreement 94");
  assert.equal(generateContractName(source, "qa-contract-94.pdf"), "qa contract 94");
  assert.equal(generateContractName(source, "untitled.pdf", "  Customer Renewal Review  "), "Customer Renewal Review");
  assert.equal(generateContractName(source, "document.pdf"), "Contract Review");
  assert.equal(contractExportTitle("Fictional Agreement (v2)", 2), "Fictional Agreement — Version 2");
  assert.equal(contractExportFilename('Client / "Renewal"', 2, "analysis.pdf"), "Client_Renewal_v2_analysis.pdf");
});

test("redline safety helpers flag placeholders, unsupported commercial terms, and overlapping source ranges", () => {
  assert.deepEqual(
    unresolvedRedlinePlaceholders("Cap increases at [X]%, apply governing law in [State/Country], and venue in [City, State]."),
    ["[X]", "[State/Country]", "[City, State]"],
  );
  assert.deepEqual(
    unsupportedCommercialAssumptions("Annual increases are limited to 5 percent with a $750 fee.", "Annual increases are limited to 3% with a $500 fee."),
    ["5 percent", "$750"],
  );
  assert.deepEqual(unsupportedCommercialAssumptions("99.9% uptime, four-hour support and a $1000 fee.", ""),
    ["99.9%", "four-hour", "$1000"]);
  assert.deepEqual(findRedlineConflicts("Alpha beta gamma delta.", [
    { id: 1, originalText: "Alpha beta", replacementText: "One", reason: "One", start: 0, end: 10 },
    { id: 2, originalText: "beta gamma", replacementText: "Two", reason: "Two" },
    { id: 3, originalText: "delta", replacementText: "Three", reason: "Three" },
  ]), [{ redlineIds: [1, 2] }]);
});

const prefix = `audit-${randomUUID()}`;
const regularId = `${prefix}-regular`, adminId = `${prefix}-admin`, failingAdminId = `${prefix}-failing-admin`;
let api: Server, fakeAI: Server, origin: string, cookie: string, adminCookie: string, failingAdminCookie: string;
let mode = "analysis";
let fakeAIRequestCount = 0;
let redlineResponseFixture: unknown;
let redlineBatchFixtures: unknown[] = [];
let lastRedlinePrompt: string | null = null;
let featureMode = "none";
let sawSavedClarificationAnswer = false;
let sawSavedReviewContext = false;
let mockEmailDelivery: "success" | "failure" = "success";
let mockEmailSendCount = 0;
let originalSmtpConfig: Awaited<ReturnType<typeof getSmtpConfig>>;

async function request(path: string, method = "GET", body?: unknown, auth = cookie, key?: string) {
  return fetch(origin + path, {
    method, headers: { "Content-Type": "application/json", Cookie: auth, ...(key ? { "Idempotency-Key": key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

before(async () => {
  const fake = express();
  fake.use(express.json());
  fake.post("/chat/completions", (req, res) => {
    fakeAIRequestCount++;
    const messages = req.body.messages || [];
    const redlinePrompt = messages.find((message: any) =>
      typeof message.content === "string" && message.content.includes("RISK FLAGS TO ADDRESS"),
    );
    const passagePrompt = messages.find((message: any) =>
      typeof message.content === "string" && message.content.includes("REDLINE PASSAGE SELECTION"),
    );
    if (passagePrompt) {
      const window = passagePrompt.content.split("EXACT SOURCE WINDOW:\n")[1].split("\n\nFind the passage")[0];
      const quote = "Vendor may increase prices without limit.";
      return res.json({ choices: [{
        index: 0,
        message: { role: "assistant", content: JSON.stringify(window.includes(quote) ? { relevance: 3, quote } : { relevance: 0, quote: "" }) },
        finish_reason: "stop",
      }] });
    }
    if (redlinePrompt) lastRedlinePrompt = redlinePrompt.content;
    const userPrompts = messages
      .filter((message: any) => typeof message.content === "string")
      .map((message: any) => message.content)
      .join("\n\n");
    if (messages.some((m: any) => typeof m.content === "string" && /USER'S ANSWERS:[\s\S]*A customer/.test(m.content))) {
      sawSavedClarificationAnswer = true;
    }
    if (userPrompts.includes("The customer needs predictable monthly costs.")
      && userPrompts.includes("United States — California")
      && userPrompts.includes("Top concern: Price increases")
      && userPrompts.includes("Risk Tolerance: risk_averse")) {
      sawSavedReviewContext = true;
    }
    const coachRequest = messages.some((m: any) => typeof m.content === "string" && /other party just said/i.test(m.content));
    const emergencyRequest = messages.some((m: any) => typeof m.content === "string" && /user has a legal problem and needs help/i.test(m.content));
    if (coachRequest || emergencyRequest) {
      if (featureMode === "timeout") return res.status(408).json({ error: { message: "Request timed out.", type: "timeout" } });
      if (featureMode === "provider-failure") return res.status(503).json({ error: { message: "Provider unavailable." } });
      const citedId = Number(userPrompts.match(/"id": (\d+)/)?.[1]);
      const content = featureMode === "emergency-cited" && emergencyRequest ? JSON.stringify({
          relevantContracts: [{ id: citedId, name: "Model-written name", relevance: "It sets the repair deadline." }],
          relevantClauses: [{ contractId: citedId, clause: "The contractor will complete the agreed repair no later than December 1, 2026.", implication: "The deadline has passed." }],
          immediateSteps: ["Ask for a written revised completion date."],
          lawyerSummary: "A fictional repair deadline passed without a revised date.",
        })
        : featureMode === "empty" ? "{}"
        : featureMode === "malformed" ? "{broken"
        : featureMode === "invalid-shape" ? JSON.stringify(coachRequest
          ? { strategy: "", replies: [] }
          : { relevantContracts: [], relevantClauses: [], immediateSteps: [], lawyerSummary: "" })
        : coachRequest ? JSON.stringify({
          strategy: "Ask for a specific alternative and keep the discussion collaborative.",
          replies: [
            { tone: "Firm", message: "Please share the basis for this term and a workable alternative." },
            { tone: "Friendly", message: "Could we explore an option that works for both sides?" },
            { tone: "Professional", message: "Please propose a revision that addresses this concern." },
          ],
        })
        : JSON.stringify({
          relevantContracts: [], relevantClauses: [],
          immediateSteps: ["Save the relevant messages and documents.", "Ask for the next steps in writing."],
          lawyerSummary: "The user is seeking help with a fictional dispute and has preserved relevant records.",
        });
      return res.json({ id: "test-feature-completion", object: "chat.completion", created: 0, model: "test",
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: featureMode === "truncated" ? "length" : "stop" }] });
    }
    if (mode === "provider-failure") return res.status(502).json({ error: { message: "Fictional upstream failure.", type: "api_error" } });
    if (mode === "timeout") return res.status(408).json({ error: { message: "Request timed out.", type: "timeout" } });
    const validator = req.body.messages?.some((m: any) => /contract risk validator/i.test(m.content));
    const comparison = req.body.messages?.some((m: any) => typeof m.content === "string" && /Compare these two contract versions/i.test(m.content));
    const imageInput = req.body.messages?.some((m: any) => Array.isArray(m.content) && m.content.some((part: any) => part.type === "image_url"));
    const content = mode === "answer-retry" && !validator ? JSON.stringify({ ...analysis, riskFlags: [] })
      : mode === "empty" ? "{}" : mode === "malformed" ? "{broken"
      : imageInput && (mode === "ocr" || mode === "scan") ? source
      : mode === "scan-array-steps" ? JSON.stringify({ whatItIs: "A fictional notice", whyItMatters: "It changes your price.", whatToDoNext: ["Ask for a written price cap.", "Compare the revised offer to your current terms."], deadline: null, consequenceOfIgnoring: "The uncapped price may increase.", whatsTheCatch: "No limit on changes.", riskLevel: "danger", flags: [], summary: "Price increases are uncapped." })
      : mode === "scan" ? JSON.stringify({ whatItIs: "A fictional notice", whyItMatters: "It changes your price.", whatToDoNext: "Ask for a written price cap.", deadline: null, consequenceOfIgnoring: "The uncapped price may increase.", whatsTheCatch: "No limit on changes.", riskLevel: "danger", flags: [], summary: "Price increases are uncapped." })
      : mode === "chat" ? JSON.stringify({ response: "Ask for a written annual price cap.", referencedContracts: [], memoryUpdate: null })
      : mode === "redline-fixture" ? JSON.stringify(redlineResponseFixture)
      : mode === "redline-batches" ? JSON.stringify(redlineBatchFixtures.shift())
      : mode === "overlapping-redlines" ? JSON.stringify({ redlines: [
        { originalText: "Vendor may increase prices without limit.", replacementText: "Annual increases shall not exceed three percent.", reason: "Caps price increases.", riskFlagTitle: "Unrestricted increases" },
        { originalText: "Vendor may increase prices without limit.", replacementText: "The vendor must give written notice before changing prices.", reason: "Adds advance notice for price changes.", riskFlagTitle: "Price change notice" },
      ] })
      : mode === "bad-redline-source" ? JSON.stringify({ redlines: [
        { originalText: "This text does not appear in the source contract.", replacementText: "A replacement clause.", reason: "Fictional ungrounded edit.", riskFlagTitle: "Unrestricted increases" },
      ] })
      : mode === "wrong-redline-source" ? JSON.stringify({ redlines: [
        { originalText: "Customer must give 90 days notice to cancel.", replacementText: "A replacement clause.", reason: "Fictional mismatched source edit.", riskFlagTitle: "Unrestricted increases" },
      ] })
      : mode === "redlines-repeated" ? JSON.stringify({ redlines: [
        { originalText: "Vendor may increase prices without limit.", replacementText: "Annual increases require written consent.", reason: "Prevents unilateral price increases.", riskFlagTitle: "Repeated phrase" },
      ] })
      : (mode === "redlines" || mode === "redlines-revised") ? JSON.stringify({ redlines: [{ originalText: "Vendor may increase prices without limit.", replacementText: mode === "redlines-revised" ? "Annual increases require the customer's prior written consent." : "Annual increases shall not exceed three percent.", reason: "Caps price increases.", riskFlagTitle: "Unrestricted increases" }] })
      : mode === "obligations" ? JSON.stringify({ obligations: [] })
      : validator ? JSON.stringify({ confirmedScore: 85, adjustmentReason: null, scoreUncertain: false })
      : comparison && mode === "compare" ? JSON.stringify({ changes: [{ type: "modified", description: "The price cap changed.", riskImpact: "decreased" }], newRiskScore: 42, previousRiskScore: 85, summary: "The revised terms reduce price risk." })
      : comparison && mode === "badcompare" ? "{}"
      : mode === "contextcitation" ? JSON.stringify({
        ...analysis, riskFlags: [{ ...analysis.riskFlags[0], sourceClauseId: 1, clauseQuote: "A model-generated quote to be replaced by the saved source." }],
      })
       : JSON.stringify({ ...analysis, riskFlags: analysis.riskFlags.map(flag => ({ ...flag, sourceClauseId: 1 })) });
    res.json({ id: "test-completion", object: "chat.completion", created: 0, model: "test",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: mode === "truncated" ? "length" : "stop" }] });
  });
  fakeAI = createServer(fake);
  await new Promise<void>(resolve => fakeAI.listen(0, "127.0.0.1", resolve));
  process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "fictional-local-test-key";
  process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = `http://127.0.0.1:${(fakeAI.address() as any).port}`;
  process.env.ADMIN_USER_IDS = `${adminId},${failingAdminId}`;
  const app = express();
  app.use(express.json());
  api = createServer(app);
  const { registerRoutes } = await import("./routes");
  await registerRoutes(api, app);
  setEmailTransportFactoryForTests(() => ({
    sendMail: async () => {
      mockEmailSendCount++;
      if (mockEmailDelivery === "failure") throw new Error("Mock SMTP delivery failed");
      return {};
    },
  }), async () => [{ address: "8.8.8.8", family: 4 }]);
  await new Promise<void>(resolve => api.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(api.address() as any).port}`;
  const passwordHash = await bcrypt.hash("Fictional-audit-test!", 4);
  for (const id of [regularId, adminId, failingAdminId]) {
    const email = `${id}@example.invalid`;
    await db.insert(users).values({ id, email, passwordHash, emailVerified: true });
    const login = await request("/api/auth/login", "POST", { email, password: "Fictional-audit-test!" }, "");
    assert.equal(login.status, 200);
    const session = login.headers.get("set-cookie")!.split(";")[0];
    if (id === regularId) cookie = session;
    else if (id === adminId) adminCookie = session;
    else failingAdminCookie = session;
  }
  originalSmtpConfig = await getSmtpConfig();
});

after(async () => {
  setEmailTransportFactoryForTests(null);
  if (Object.keys(originalSmtpConfig || {}).length) {
    await saveSmtpConfig(originalSmtpConfig);
  } else {
    await db.delete(systemConfig).where(eq(systemConfig.key, "smtp_config"));
  }
  for (const id of [regularId, adminId, failingAdminId]) {
    await storage.deleteAllUserData(id);
    await db.delete(aiRequests).where(like(aiRequests.id, `${id}:%`));
    await db.delete(sessions).where(sql`${sessions.sess}->>'userId' = ${id}`);
    await db.delete(users).where(eq(users.id, id));
  }
  if (api) { api.closeAllConnections(); await new Promise<void>(resolve => api.close(() => resolve())); }
  if (fakeAI) { fakeAI.closeAllConnections(); await new Promise<void>(resolve => fakeAI.close(() => resolve())); }
  await (db as any).$client.end();
});

test("regular users cannot read, change, remove, or send tests through global SMTP endpoints", async () => {
  for (const [path, method] of [
    ["/api/admin/email-config", "GET"],
    ["/api/admin/email-config", "POST"],
    ["/api/admin/email-config/credentials", "DELETE"],
    ["/api/admin/email-config/test", "POST"],
  ]) {
    assert.equal((await request(path, method, method === "POST" ? { email: "other@example.invalid" } : undefined)).status, 403);
  }
  const result = await request("/api/admin/email-config", "GET", undefined, adminCookie);
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal("SMTP_PASS" in body, false);
  assert.equal("SMTP_USER" in body, false);
  assert.equal(body.testEmailCooldownSeconds, 0);
  assert.equal((await (await request("/api/account/settings", "GET", undefined, adminCookie)).json()).isAdmin, true);
  assert.equal((await request("/api/admin/email-config", "POST", { SMTP_HOST: "invalid host" }, adminCookie)).status, 400);
  const smtpCandidate = { SMTP_PORT: "587", SMTP_USER: "user", SMTP_PASS: "password", EMAIL_FROM: "sender@example.com" };
  for (const SMTP_HOST of ["127.0.0.1", "10.0.0.5", "169.254.10.10", "::1", "fc00::1", "localhost"]) {
    assert.equal((await request("/api/admin/email-config", "POST", { ...smtpCandidate, SMTP_HOST }, adminCookie)).status, 400, SMTP_HOST);
  }
  assert.equal((await request("/api/admin/email-config", "POST", { ...smtpCandidate, SMTP_HOST: "smtp.example.com", SMTP_PORT: "2526" }, adminCookie)).status, 400);
  assert.equal((await request("/api/admin/email-config/test", "POST", { email: "someone-else@example.invalid" }, adminCookie)).status, 400);
  assert.equal((await request("/api/admin/email-config/test", "POST", { subject: "Injected subject" }, adminCookie)).status, 400);
});

test("administrators can remove saved SMTP credentials without deleting delivery settings", async () => {
  const config = {
    SMTP_HOST: "smtp.removal-test.example.com",
    SMTP_PORT: "587",
    SMTP_USER: "saved-user@example.invalid",
    SMTP_PASS: "mock-only-removal-password",
    EMAIL_FROM: "notices@example.invalid",
  };
  await saveSmtpConfig(config);

  const before = await request("/api/admin/email-config", "GET", undefined, adminCookie);
  const beforeBody = await before.json();
  assert.equal(beforeBody.savedCredentialsConfigured, true);
  assert.equal(typeof beforeBody.environmentCredentialsConfigured, "boolean");

  const removed = await request("/api/admin/email-config/credentials", "DELETE", undefined, adminCookie);
  assert.equal(removed.status, 200);
  const removedBody = await removed.json();
  assert.equal(removedBody.removed, true);
  assert.equal(removedBody.environmentCredentialsConfigured, beforeBody.environmentCredentialsConfigured);

  const saved = await getSmtpConfig();
  assert.deepEqual(saved, {
    SMTP_HOST: config.SMTP_HOST,
    SMTP_PORT: config.SMTP_PORT,
    EMAIL_FROM: config.EMAIL_FROM,
  });
  const after = await request("/api/admin/email-config", "GET", undefined, adminCookie);
  assert.equal((await after.json()).savedCredentialsConfigured, false);

  const repeated = await request("/api/admin/email-config/credentials", "DELETE", undefined, adminCookie);
  assert.equal(repeated.status, 200);
  assert.equal((await repeated.json()).removed, false);
});

test("administrator test emails are throttled for repeated, concurrent, and failed attempts", async () => {
  await saveSmtpConfig({
    SMTP_HOST: "smtp.provider.example.com",
    SMTP_PORT: "587",
    SMTP_USER: "smtp-user@example.invalid",
    SMTP_PASS: "mock-only-password",
    EMAIL_FROM: "noreply@example.invalid",
  });

  mockEmailDelivery = "success";
  mockEmailSendCount = 0;
  const concurrent = await Promise.all([
    request("/api/admin/email-config/test", "POST", { email: `${adminId}@example.invalid` }, adminCookie),
    request("/api/admin/email-config/test", "POST", { email: `${adminId}@example.invalid` }, adminCookie),
  ]);
  const successful = concurrent.find(response => response.status === 200);
  const throttled = concurrent.find(response => response.status === 429);
  assert.ok(successful);
  assert.ok(throttled);
  assert.equal(mockEmailSendCount, 1);
  const throttleBody = await throttled.json();
  assert.ok(throttleBody.retryAfterSeconds > 0 && throttleBody.retryAfterSeconds <= 60);
  assert.equal(Number(throttled.headers.get("Retry-After")), throttleBody.retryAfterSeconds);
  assert.match(throttleBody.message, /retry in \d+ seconds/i);

  const repeated = await request("/api/admin/email-config/test", "POST", {}, adminCookie);
  assert.equal(repeated.status, 429);
  assert.equal(mockEmailSendCount, 1);
  const durableAttempt = await reserveTestEmailAttempt(adminId);
  assert.equal(durableAttempt.reserved, false, "A second server instance must see the persisted cooldown reservation");
  assert.ok(durableAttempt.attempt.retryAfterSeconds > 0);
  const [storedAttempt] = await db.select().from(adminEmailTestAttempts).where(eq(adminEmailTestAttempts.userId, adminId));
  assert.ok(storedAttempt.cooldownUntil.getTime() > Date.now(), "The cooldown deadline must be retained in PostgreSQL");
  const visibleCooldown = await request("/api/admin/email-config", "GET", undefined, adminCookie);
  assert.ok((await visibleCooldown.json()).testEmailCooldownSeconds > 0,
    "Settings should be able to reload the active cooldown from the server");

  mockEmailDelivery = "failure";
  const failed = await request("/api/admin/email-config/test", "POST", { email: `${failingAdminId}@example.invalid` }, failingAdminCookie);
  assert.equal(failed.status, 502);
  const failureBody = await failed.json();
  assert.ok(failureBody.retryAfterSeconds > 0 && failureBody.retryAfterSeconds <= 60);
  assert.equal(Number(failed.headers.get("Retry-After")), failureBody.retryAfterSeconds);

  const retryAfterFailure = await request("/api/admin/email-config/test", "POST", {}, failingAdminCookie);
  assert.equal(retryAfterFailure.status, 429);
  assert.equal(mockEmailSendCount, 2);
  const failedSendCooldown = await request("/api/admin/email-config", "GET", undefined, failingAdminCookie);
  assert.ok((await failedSendCooldown.json()).testEmailCooldownSeconds > 0,
    "Failed test sends must remain visible in the Settings cooldown");
  mockEmailDelivery = "success";
});

test("notification preference persists across settings reads and rejects client-assigned admin rights", async () => {
  assert.equal((await request("/api/account/settings", "PATCH", { notificationsEnabled: false })).status, 200);
  const settings = await (await request("/api/account/settings")).json();
  assert.equal(settings.notificationsEnabled, false);
  assert.equal(settings.isAdmin, false);
  assert.equal(settings.scheduledEmailReminders, false);
  assert.equal((await request("/api/account/settings", "PATCH", { notificationsEnabled: true, isAdmin: true })).status, 400);
  const [stored] = await db.select().from(userSettings).where(eq(userSettings.userId, regularId));
  assert.equal(stored.notificationsEnabled, "false");
});

test("incomplete, malformed, truncated, and timed-out AI output persists an error, never a completed safe result", async () => {
  for (const failure of ["empty", "malformed", "truncated", "timeout"]) {
    mode = failure;
    const response = await request("/api/contracts", "POST", { text: source }, cookie, randomUUID());
    assert.equal(response.status, 201);
    const saved = await response.json();
    assert.equal(saved.status, "error");
    assert.match(saved.errorReason, failure === "timeout" ? /timed out/i : /incomplete/i);
    assert.equal((await request(`/api/contracts/${saved.id}/export/txt`)).status, 409);
  }
  mode = "analysis";
});

test("Coach and Emergency return renderable results and actionable errors for text and uploads", async () => {
  const features = [
    { path: "/api/negotiation-coach", field: "message", input: "The vendor rejected my request for a price cap." },
    { path: "/api/emergency", field: "issue", input: "A fictional contractor has not completed an agreed repair." },
  ];
  const sendFeatureRequest = async (feature: typeof features[number], uploadFile: boolean, key = randomUUID()) => {
    if (!uploadFile) return request(feature.path, "POST", { [feature.field]: feature.input }, cookie, key);
    const form = new FormData();
    form.append(feature.field, feature.input);
    form.append("file", new Blob(["Fictional supporting details for the request."], { type: "text/plain" }), "fictional-details.txt");
    return fetch(`${origin}${feature.path}`, {
      method: "POST", headers: { Cookie: cookie, "Idempotency-Key": key }, body: form,
    });
  };

  try {
    featureMode = "valid";
    const coach = await (await sendFeatureRequest(features[0], false)).json();
    assert.ok(coach.strategy.trim());
    assert.equal(coach.replies.length, 3);
    assert.ok(coach.replies.every((reply: any) => reply.tone.trim() && reply.message.trim()));
    assert.ok(coach.aiStrategy);
    assert.equal((await storage.getNegotiationSessions(regularId))[0].draftReplies.length, 3);

    const emergency = await (await sendFeatureRequest(features[1], false)).json();
    assert.ok(emergency.immediateSteps.length > 0);
    assert.ok(emergency.immediateSteps.every((step: string) => step.trim()));
    assert.ok(emergency.lawyerSummary.trim());

    for (const feature of features) {
      const uploaded = await sendFeatureRequest(feature, true);
      assert.equal(uploaded.status, 200, `${feature.path} upload should succeed`);
      const body = await uploaded.json();
      if (feature.path.endsWith("negotiation-coach")) {
        assert.ok(body.strategy.trim());
        assert.ok(body.replies.length > 0);
      } else {
        assert.ok(body.immediateSteps.length > 0);
        assert.ok(body.lawyerSummary.trim());
      }
    }

    for (const failure of ["empty", "malformed", "invalid-shape", "truncated", "provider-failure", "timeout"]) {
      featureMode = failure;
      for (const feature of features) {
        for (const uploadFile of [false, true]) {
          const response = await sendFeatureRequest(feature, uploadFile);
          assert.equal(response.status, 502, `${failure} ${feature.path} upload=${uploadFile}`);
          const body = await response.json();
          assert.match(body.message, /your input is still here/i);
          assert.match(body.message, /retry/i);
        }
      }
    }

    const retryKey = randomUUID();
    featureMode = "malformed";
    const failedRetry = await sendFeatureRequest(features[0], false, retryKey);
    assert.equal(failedRetry.status, 502);
    featureMode = "valid";
    const successfulRetry = await sendFeatureRequest(features[0], false, retryKey);
    assert.equal(successfulRetry.status, 200);
    assert.ok((await successfulRetry.json()).replies.length > 0);
  } finally {
    featureMode = "none";
  }
});

test("Emergency returns verified citations from the user's saved signed contract", async () => {
  const repairSource = "FICTIONAL REPAIR AGREEMENT. Section 4: The contractor will complete the agreed repair no later than December 1, 2026.";
  const [contract] = await db.insert(contracts).values({
    userId: regularId, name: "Fictional Repair Agreement", extractedText: repairSource, status: "completed", analysis: analysis as any,
  }).returning();
  const [signed] = await db.insert(signedContracts).values({
    userId: regularId, contractId: contract.id, counterpartyName: "Northstar Repairs",
  }).returning();
  try {
    featureMode = "emergency-cited";
    const response = await request("/api/emergency", "POST", { issue: "The fictional repair deadline passed." }, cookie, randomUUID());
    assert.equal(response.status, 200, "a correct citation to a saved signed contract must not be rejected");
    const body = await response.json();
    assert.equal(body.relevantContracts[0].id, signed.id);
    assert.equal(body.relevantContracts[0].name, "Fictional Repair Agreement");
    assert.equal(body.relevantClauses[0].contractId, signed.id);
    assert.ok(repairSource.includes(body.relevantClauses[0].clause));
  } finally {
    featureMode = "none";
    await db.delete(signedContracts).where(eq(signedContracts.id, signed.id));
    await db.delete(contracts).where(eq(contracts.id, contract.id));
  }
});

test("saved Coach drafts can be listed only by their owner", async () => {
  const ownSession = await storage.createNegotiationSession({
    userId: regularId,
    counterpartyMessage: "Fictional message for the regular account.",
    aiStrategy: "Ask for a specific alternative in writing.",
    draftReplies: [{ tone: "Professional", message: "Please send a revised proposal." }],
  });
  const otherSession = await storage.createNegotiationSession({
    userId: adminId,
    counterpartyMessage: "Fictional message for the administrator account.",
    aiStrategy: "Keep the discussion focused on the clause.",
    draftReplies: [{ tone: "Friendly", message: "Could we discuss another option?" }],
  });

  assert.equal((await request("/api/negotiation-coach/sessions", "GET", undefined, "")).status, 401);
  const regularResponse = await request("/api/negotiation-coach/sessions");
  assert.equal(regularResponse.status, 200);
  const regularSessions = await regularResponse.json();
  assert.ok(regularSessions.some((session: any) => session.id === ownSession.id));
  assert.equal(regularSessions.some((session: any) => session.id === otherSession.id), false);
  const saved = regularSessions.find((session: any) => session.id === ownSession.id);
  assert.equal(saved.aiStrategy, ownSession.aiStrategy);
  assert.deepEqual(saved.draftReplies, ownSession.draftReplies);

  const adminResponse = await request("/api/negotiation-coach/sessions", "GET", undefined, adminCookie);
  assert.equal(adminResponse.status, 200);
  const adminSessions = await adminResponse.json();
  assert.ok(adminSessions.some((session: any) => session.id === otherSession.id));
  assert.equal(adminSessions.some((session: any) => session.id === ownSession.id), false);
});

test("an unusable saved scan can be retried in place, without losing source or duplicating history", async () => {
  const [scan] = await db.insert(quickScans).values({
    userId: regularId, inputText: source, analysis: {} as any, privateNote: "Internal reminder stays with the scan.",
  }).returning();
  mode = "empty";
  assert.equal((await request(`/api/quick-scans/${scan.id}/retry`, "POST", {}, cookie, randomUUID())).status, 502);
  mode = "scan";
  const key = randomUUID();
  for (let i = 0; i < 2; i++) {
    const saved = await (await request(`/api/quick-scans/${scan.id}/retry`, "POST", {}, cookie, key)).json();
    assert.equal(saved.id, scan.id);
    assert.equal(saved.inputText, source);
    assert.ok(saved.analysis.whatToDoNext);
    assert.equal(saved.privateNote, "Internal reminder stays with the scan.");
  }
  assert.equal((await storage.getQuickScans(regularId)).length, 1);
  mode = "analysis";
});

test("Quick Scan private notes are owner-only and do not alter scan content", async () => {
  const [ownedScan] = await db.insert(quickScans).values({
    userId: regularId, inputText: "Fictional private-note source.", analysis: {} as any,
  }).returning();
  const [otherUsersScan] = await db.insert(quickScans).values({
    userId: adminId, inputText: "Another user's fictional source.", analysis: {} as any,
  }).returning();

  const endpoint = `/api/quick-scans/${ownedScan.id}/note`;
  assert.equal((await request(endpoint, "PATCH", { privateNote: "Not signed in" }, "")).status, 401);
  assert.equal((await request(endpoint, "PATCH", { privateNote: 7 })).status, 400);
  assert.equal((await request(endpoint, "PATCH", { privateNote: "x".repeat(2001) })).status, 400);
  assert.equal((await request(`/api/quick-scans/${otherUsersScan.id}/note`, "PATCH", {
    privateNote: "Cannot update another account's note.",
  })).status, 404);

  const savedResponse = await request(endpoint, "PATCH", { privateNote: "Remember to ask about the renewal date." });
  assert.equal(savedResponse.status, 200);
  assert.deepEqual(await savedResponse.json(), {
    id: ownedScan.id,
    privateNote: "Remember to ask about the renewal date.",
  });
  const saved = await storage.getQuickScan(ownedScan.id, regularId);
  assert.equal(saved?.inputText, "Fictional private-note source.");
  assert.deepEqual(saved?.analysis, {});
  assert.equal((await storage.getQuickScan(otherUsersScan.id, adminId))?.privateNote, null);
  const history = await (await request("/api/quick-scans")).json();
  assert.equal(history.find((scan: any) => scan.id === ownedScan.id)?.privateNote, "Remember to ask about the renewal date.");

  const clearedResponse = await request(endpoint, "PATCH", { privateNote: "   " });
  assert.equal(clearedResponse.status, 200);
  assert.equal((await clearedResponse.json()).privateNote, null);
});

test("a complete Quick Scan is saved, listed, reopened, and replayed without duplicates", async () => {
  mode = "scan";
  const before = await storage.getQuickScans(regularId);
  const key = randomUUID();
  const submit = async () => {
    const form = new FormData();
    form.append("text", source);
    return fetch(`${origin}/api/screenshot-intelligence`, {
      method: "POST",
      headers: { Cookie: cookie, "Idempotency-Key": key },
      body: form,
    });
  };

  const response = await submit();
  assert.equal(response.status, 200);
  const created = await response.json();
  assert.equal(created.inputText, source);
  assert.equal(created.inputType, "text");
  assert.equal(created.sourceFileName, null);
  assert.equal(created.analysis.whatItIs, "A fictional notice");
  assert.equal(created.analysis.whatToDoNext, "Ask for a written price cap.");

  const history = await (await request("/api/quick-scans")).json();
  assert.ok(history.some((scan: any) => scan.id === created.id && scan.inputText === source));

  const replay = await submit();
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).id, created.id);
  const after = await storage.getQuickScans(regularId);
  assert.equal(after.length, before.length + 1);
  assert.equal(after.find(scan => scan.id === created.id)?.analysis.whatItIs, "A fictional notice");
  mode = "analysis";
});

test("Quick Scan normalizes actionable steps returned as a list before saving", async () => {
  mode = "scan-array-steps";
  const before = await storage.getQuickScans(regularId);
  const form = new FormData();
  form.append("text", "Fictional notice: Ask for a written price cap.");
  const response = await fetch(`${origin}/api/screenshot-intelligence`, {
    method: "POST",
    headers: { Cookie: cookie, "Idempotency-Key": randomUUID() },
    body: form,
  });

  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(saved.analysis.whatToDoNext, "• Ask for a written price cap.\n• Compare the revised offer to your current terms.");
  assert.equal((await storage.getQuickScans(regularId)).length, before.length + 1);
  const history = await (await request("/api/quick-scans")).json();
  assert.equal(history.find((scan: any) => scan.id === saved.id)?.analysis.whatToDoNext, saved.analysis.whatToDoNext);
  mode = "analysis";
});

test("Quick Scan provider failure explains recovery and a same-key retry saves exactly once", async () => {
  const before = await storage.getQuickScans(regularId);
  const key = randomUUID();
  const submit = async () => {
    const form = new FormData();
    form.append("text", "Fictional notice: The subscription renews on June 30.");
    return fetch(`${origin}/api/screenshot-intelligence`, {
      method: "POST",
      headers: { Cookie: cookie, "Idempotency-Key": key },
      body: form,
    });
  };

  try {
    mode = "provider-failure";
    const failed = await submit();
    assert.equal(failed.status, 502);
    const failure = await failed.json();
    assert.match(failure.message, /temporarily unavailable/i);
    assert.match(failure.message, /input is still here/i);
    assert.equal((await storage.getQuickScans(regularId)).length, before.length);

    mode = "scan";
    const retried = await submit();
    assert.equal(retried.status, 200);
    const created = await retried.json();
    const replay = await submit();
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).id, created.id);
    assert.equal((await storage.getQuickScans(regularId)).length, before.length + 1);
  } finally {
    mode = "analysis";
  }
});

test("PDF, DOCX, and photo Quick Scans save extracted sources and reopen from history", async () => {
  const pdfSource = "Fictional PDF notice: Renew by June 30 unless cancelled.";
  const pdf = new jsPDF();
  pdf.text(pdfSource, 10, 10);

  const docxSource = "Fictional DOCX notice: Ask for written confirmation before renewal.";
  const docx = new JSZip();
  docx.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`);
  docx.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
    </Relationships>`);
  docx.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body><w:p><w:r><w:t>${docxSource}</w:t></w:r></w:p><w:sectPr/></w:body>
    </w:document>`);
  const docxBuffer = await docx.generateAsync({ type: "nodebuffer" });
  const cases = [
    {
      name: "fictional-renewal.pdf",
      type: "application/pdf",
      bytes: Buffer.from(pdf.output("arraybuffer")),
      expectedText: pdfSource,
      inputType: "file",
    },
    {
      name: "fictional-renewal.docx",
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      bytes: docxBuffer,
      expectedText: docxSource,
      inputType: "file",
    },
    {
      name: "fictional-renewal.jpg",
      type: "image/jpeg",
      bytes: Buffer.from("fictional-image-bytes"),
      expectedText: source,
      inputType: "image",
    },
  ];

  mode = "scan";
  for (const fixture of cases) {
    const form = new FormData();
    form.append("file", new Blob([fixture.bytes], { type: fixture.type }), fixture.name);
    const response = await fetch(`${origin}/api/screenshot-intelligence`, {
      method: "POST",
      headers: { Cookie: cookie, "Idempotency-Key": randomUUID() },
      body: form,
    });
    assert.equal(response.status, 200, `${fixture.name} should be analyzed`);
    const saved = await response.json();
    assert.equal(saved.inputText.trim(), fixture.expectedText);
    assert.equal(saved.inputType, fixture.inputType);
    assert.equal(saved.sourceFileName, fixture.name);
    assert.equal(saved.analysis.whatItIs, "A fictional notice");

    const history = await (await request("/api/quick-scans")).json();
    const reopened = history.find((scan: any) => scan.id === saved.id);
    assert.ok(reopened, `${fixture.name} should appear in reloaded scan history`);
    assert.equal(reopened.inputText, saved.inputText);
    assert.equal(reopened.inputType, fixture.inputType);
    assert.equal(reopened.sourceFileName, fixture.name);
    assert.deepEqual(reopened.analysis, saved.analysis);
  }
  mode = "analysis";
});

test("an incomplete Quick Scan is rejected and is not saved as a result", async () => {
  mode = "empty";
  const before = await storage.getQuickScans(regularId);
  const form = new FormData();
  form.append("text", "A fictional notice that needs a clear next step.");
  const response = await fetch(`${origin}/api/screenshot-intelligence`, {
    method: "POST",
    headers: { Cookie: cookie, "Idempotency-Key": randomUUID() },
    body: form,
  });
  assert.equal(response.status, 502);
  assert.match((await response.json()).message, /incomplete or invalid/i);
  assert.equal((await storage.getQuickScans(regularId)).length, before.length);
  mode = "analysis";
});

test("Quick Scan recovery is owner-only and keeps trashed scans out of active routes", async () => {
  const [ownedScan] = await db.insert(quickScans).values({
    userId: regularId, inputText: "Fictional private source for deletion.", analysis: {} as any,
    privateNote: "Keep this reminder if the scan is restored.",
  }).returning();
  const [otherUsersScan] = await db.insert(quickScans).values({
    userId: adminId, inputText: "Another user's fictional source.", analysis: {} as any,
  }).returning();

  assert.equal((await request(`/api/quick-scans/${ownedScan.id}`, "DELETE", undefined, "")).status, 401);
  const forbiddenDelete = await request(`/api/quick-scans/${otherUsersScan.id}`, "DELETE");
  assert.equal(forbiddenDelete.status, 404);
  assert.ok((await storage.getQuickScans(adminId)).some(scan => scan.id === otherUsersScan.id));
  assert.equal((await request(`/api/quick-scans/${ownedScan.id}/permanent`, "DELETE")).status, 404,
    "An active scan cannot be permanently deleted through the recovery endpoint");

  const deleted = await request(`/api/quick-scans/${ownedScan.id}`, "DELETE");
  assert.equal(deleted.status, 204);
  assert.equal((await storage.getQuickScans(regularId)).some(scan => scan.id === ownedScan.id), false);
  assert.equal((await storage.getTrashedQuickScans(regularId)).some(scan => scan.id === ownedScan.id), true);
  assert.ok((await storage.getQuickScans(adminId)).some(scan => scan.id === otherUsersScan.id));
  assert.equal((await request(`/api/quick-scans/${ownedScan.id}/retry`, "POST", {})).status, 404);
  assert.equal((await request(`/api/quick-scans/${ownedScan.id}/note`, "PATCH", { privateNote: "Cannot edit from trash." })).status, 404);
  assert.equal((await request(`/api/quick-scans/${ownedScan.id}/export/txt`)).status, 404);
  assert.equal((await request(`/api/quick-scans/${ownedScan.id}`, "DELETE")).status, 404);

  assert.equal((await request(`/api/quick-scans/${otherUsersScan.id}/restore`, "POST", {}, cookie)).status, 404);
  assert.equal((await request(`/api/quick-scans/${otherUsersScan.id}/permanent`, "DELETE", undefined, cookie)).status, 404);
  assert.equal((await request("/api/quick-scans/trash", "GET", undefined, "")).status, 401);

  const restoredResponse = await request(`/api/quick-scans/${ownedScan.id}/restore`, "POST", {});
  assert.equal(restoredResponse.status, 200);
  const restored = await restoredResponse.json();
  assert.equal(restored.deletedAt, null);
  assert.equal(restored.privateNote, "Keep this reminder if the scan is restored.");
  assert.equal((await storage.getQuickScans(regularId)).some(scan => scan.id === ownedScan.id), true);
  assert.equal((await request(`/api/quick-scans/${ownedScan.id}/restore`, "POST", {})).status, 404,
    "A restored scan is no longer in the recovery bin");

  assert.equal((await request(`/api/quick-scans/${ownedScan.id}`, "DELETE")).status, 204);
  assert.equal((await request(`/api/quick-scans/${ownedScan.id}/permanent`, "DELETE")).status, 204);
  assert.equal((await storage.getQuickScan(ownedScan.id, regularId)), undefined);
});

test("clearing Quick Scan history moves only the signed-in user's scans to recovery", async () => {
  await db.insert(quickScans).values([
    { userId: regularId, inputText: "First private source to clear.", analysis: {} as any },
    { userId: regularId, inputText: "Second private source to clear.", analysis: {} as any },
    { userId: adminId, inputText: "Another user's private source to keep.", analysis: {} as any },
  ]);

  assert.equal((await request("/api/quick-scans", "DELETE", undefined, "")).status, 401);
  const cleared = await request("/api/quick-scans", "DELETE");
  assert.equal(cleared.status, 204);
  assert.deepEqual(await (await request("/api/quick-scans")).json(), []);
  const recovery = await (await request("/api/quick-scans/trash")).json();
  assert.ok(recovery.some((scan: any) => scan.inputText === "First private source to clear."));
  assert.ok(recovery.some((scan: any) => scan.inputText === "Second private source to clear."));
  assert.ok((await storage.getQuickScans(adminId)).some(scan => scan.inputText === "Another user's private source to keep."));
  assert.equal((await storage.getTrashedQuickScans(adminId)).some(scan => scan.inputText === "Another user's private source to keep."), false);
  for (const scan of await storage.getTrashedQuickScans(regularId)) {
    await storage.deleteQuickScan(scan.id, regularId);
  }
});

test("saved Quick Scan text export includes source and assessment and is owner-only", async () => {
  const scanAnalysis = {
    whatItIs: "A fictional price-change notice.",
    whyItMatters: "The provider can raise prices without a stated limit.",
    whatToDoNext: "Ask for a written annual cap.",
    deadline: "June 30",
    consequenceOfIgnoring: "The price may increase without limit.",
    whatsTheCatch: "The notice does not explain how to dispute a change.",
    riskLevel: "danger" as const,
    flags: [{ issue: "Uncapped increases", explanation: "No maximum price increase is stated.", severity: "High" }],
    summary: "A fictional notice allows uncapped price increases.",
  };
  const [ownedScan] = await db.insert(quickScans).values({
    userId: regularId,
    inputText: "Fictional source: Prices may increase without limit.",
    inputType: "text",
    analysis: scanAnalysis,
    privateNote: "Private reminder: compare the new price with the original quote.",
  }).returning();
  const [otherUsersScan] = await db.insert(quickScans).values({
    userId: adminId,
    inputText: "Another user's confidential scan source.",
    analysis: scanAnalysis,
  }).returning();

  assert.equal((await request(`/api/quick-scans/${ownedScan.id}/export/txt`, "GET", undefined, "")).status, 401);
  assert.equal((await request(`/api/quick-scans/${otherUsersScan.id}/export/txt`)).status, 404);

  const response = await request(`/api/quick-scans/${ownedScan.id}/export/txt`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /text\/plain/);
  assert.match(response.headers.get("content-disposition") || "", new RegExp(`attachment; filename="quick-scan-${ownedScan.id}\\.txt"`));
  const text = await response.text();
  for (const expected of [
    "Fictional source: Prices may increase without limit.",
    "A fictional price-change notice.",
    "Risk level: Danger",
    "Uncapped increases",
    "No maximum price increase is stated.",
  ]) {
    assert.ok(text.includes(expected), `Export should include: ${expected}`);
  }
  assert.equal(text.includes("Private reminder: compare the new price with the original quote."), false,
    "Private notes must not leak into exported assessment reports");
});

test("saved Quick Scan history exports every owned scan into one private-note-free text file", async () => {
  const before = await storage.getQuickScans(regularId);
  const [complete] = await db.insert(quickScans).values({
    userId: regularId,
    inputText: "Fictional bulk export source one.",
    inputType: "text",
    analysis: {
      whatItIs: "Fictional first bulk-export scan.",
      whyItMatters: "It has a saved assessment.",
      whatToDoNext: "Review the source.",
      deadline: "",
      consequenceOfIgnoring: "No stated consequence.",
      whatsTheCatch: "",
      riskLevel: "safe",
      flags: [],
      summary: "First fictional bulk-export assessment.",
    },
    privateNote: "Private note should stay out of the combined export.",
  }).returning();
  const [incomplete] = await db.insert(quickScans).values({
    userId: regularId,
    inputText: "Fictional bulk export source two.",
    analysis: {} as any,
    privateNote: "Second private note should also stay out.",
  }).returning();
  const [otherUsersScan] = await db.insert(quickScans).values({
    userId: adminId,
    inputText: "Another user's source must not appear in this export.",
    analysis: {} as any,
  }).returning();

  try {
    const endpoint = "/api/quick-scans/export/txt";
    assert.equal((await request(endpoint, "GET", undefined, "")).status, 401);
    const response = await request(endpoint);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") || "", /text\/plain/);
    assert.match(response.headers.get("content-disposition") || "", /attachment; filename="quick-scan-history-\d{4}-\d{2}-\d{2}\.txt"/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const text = await response.text();
    assert.ok(text.includes(`Saved scans: ${before.length + 2}`));
    assert.ok(text.includes("QUICK SCAN 1 OF"));
    assert.ok(text.includes("QUICK SCAN 2 OF"));
    assert.ok(text.includes("Fictional bulk export source one."));
    assert.ok(text.includes("First fictional bulk-export assessment."));
    assert.ok(text.includes("Fictional bulk export source two."));
    assert.ok(text.includes("Analysis incomplete"));
    assert.equal(text.includes("Private note should stay out of the combined export."), false);
    assert.equal(text.includes("Second private note should also stay out."), false);
    assert.equal(text.includes("Another user's source must not appear in this export."), false);
    const adminResponse = await request(endpoint, "GET", undefined, adminCookie);
    assert.equal(adminResponse.status, 200);
    assert.equal((await adminResponse.text()).includes("Fictional bulk export source one."), false);
  } finally {
    await Promise.all([
      storage.deleteQuickScan(complete.id, regularId),
      storage.deleteQuickScan(incomplete.id, regularId),
      storage.deleteQuickScan(otherUsersScan.id, adminId),
    ]);
  }
});

test("contract retries reuse the original record and completed requests replay without duplicates", async () => {
  const [failed] = await storage.getAllContracts(regularId);
  const count = (await storage.getAllContracts(regularId)).length;
  const key = randomUUID();
  const result = await request(`/api/contracts/${failed.id}/reanalyze`, "POST", {}, cookie, key);
  assert.equal(result.status, 200);
  const saved = await result.json();
  assert.equal(saved.status, "completed");
  assert.equal(saved.id, failed.id);
  const replay = await (await request(`/api/contracts/${failed.id}/reanalyze`, "POST", {}, cookie, key)).json();
  assert.equal(replay.id, failed.id);
  assert.equal((await storage.getAllContracts(regularId)).length, count);
  const [persisted] = await db.select().from(contracts).where(eq(contracts.id, saved.id));
  assert.equal(persisted.analysis?.riskFlags[0].clauseQuote, analysis.riskFlags[0].clauseQuote);
});

test("contract titles can be supplied, corrected, and kept private across a version family", async () => {
  const cleanup: Array<{ id: number; userId: string }> = [];
  try {
  mode = "analysis";
  const headedText = `\n1\nFictional QA Agreement 94\n\n${source}`;
  const headedResponse = await request("/api/contracts", "POST", { text: headedText }, cookie, randomUUID());
  assert.equal(headedResponse.status, 201);
  const headed = await headedResponse.json();
  cleanup.push({ id: headed.id, userId: regularId });
  assert.equal(headed.name, "Fictional QA Agreement 94");

  const namedResponse = await request("/api/contracts", "POST", {
    text: source,
    name: "Fictional Customer Agreement",
  }, cookie, randomUUID());
  assert.equal(namedResponse.status, 201);
  const named = await namedResponse.json();
  cleanup.push({ id: named.id, userId: regularId });
  assert.equal(named.name, "Fictional Customer Agreement");

  const upload = new FormData();
  upload.append("files", new Blob([source], { type: "text/plain" }), "document.txt");
  upload.append("name", "Fictional Uploaded Contract");
  const uploadedResponse = await fetch(`${origin}/api/contracts/upload`, {
    method: "POST", headers: { Cookie: cookie, "Idempotency-Key": randomUUID() }, body: upload,
  });
  assert.equal(uploadedResponse.status, 201);
  const uploaded = await uploadedResponse.json();
  cleanup.push({ id: uploaded.id, userId: regularId });
  assert.equal(uploaded.name, "Fictional Uploaded Contract");

  const original = await storage.createContract({
    userId: regularId, name: "Fictional Versioned Agreement", extractedText: source,
    status: "completed", analysis: analysis as any, version: 1,
  });
  cleanup.push({ id: original.id, userId: regularId });
  const revision = await storage.createContract({
    userId: regularId, name: original.name, extractedText: source, status: "completed",
    analysis: analysis as any, parentContractId: original.id, version: 2,
  });
  cleanup.push({ id: revision.id, userId: regularId });
  const nestedRevision = await storage.createContract({
    userId: regularId, name: original.name, extractedText: source, status: "completed",
    analysis: analysis as any, parentContractId: revision.id, version: 3,
  });
  cleanup.push({ id: nestedRevision.id, userId: regularId });
  const foreignRevision = await storage.createContract({
    userId: adminId, name: "Other account's version", extractedText: source, status: "completed",
    analysis: analysis as any, parentContractId: original.id, version: 4,
  });
  cleanup.push({ id: foreignRevision.id, userId: adminId });

  assert.equal((await request(`/api/contracts/${original.id}/name`, "PATCH", { name: "  Client / Renewal  " })).status, 200);
  for (const version of [original, revision, nestedRevision]) {
    assert.equal((await storage.getContract(version.id, regularId))?.name, "Client / Renewal");
  }
  assert.equal((await storage.getContract(foreignRevision.id, adminId))?.name, "Other account's version");
  assert.equal((await request(`/api/contracts/${original.id}/name`, "PATCH", { name: " " })).status, 400);
  assert.equal((await request(`/api/contracts/${original.id}/name`, "PATCH", { name: "x".repeat(101) })).status, 400);
  assert.equal((await request(`/api/contracts/${original.id}/name`, "PATCH", { name: "Cross-account change" }, adminCookie)).status, 404);

  const versionsResponse = await request(`/api/contracts/${original.id}/versions`);
  assert.equal(versionsResponse.status, 200);
  assert.deepEqual((await versionsResponse.json()).map((contract: any) => contract.id), [
    original.id, revision.id, nestedRevision.id,
  ]);
  assert.equal((await request(`/api/contracts/${original.id}/versions`, "GET", undefined, adminCookie)).status, 404);

  const originalText = await request(`/api/contracts/${original.id}/export/text`);
  assert.match(originalText.headers.get("content-disposition") || "", /Client_Renewal_analysis\.txt/);
  assert.match(await originalText.text(), /Contract: Client \/ Renewal — Version 1/);
  const revisedText = await request(`/api/contracts/${revision.id}/export/text`);
  assert.match(revisedText.headers.get("content-disposition") || "", /Client_Renewal_v2_analysis\.txt/);
  assert.match(await revisedText.text(), /Contract: Client \/ Renewal — Version 2/);
  const revisedPdf = await request(`/api/contracts/${revision.id}/export/pdf`);
  assert.match(revisedPdf.headers.get("content-disposition") || "", /Client_Renewal_v2_analysis\.pdf/);
  } finally {
    await Promise.all(cleanup.map(item => storage.deleteContract(item.id, item.userId)));
  }
});

test("concurrent duplicate submissions create one contract and cached results remain behind verification", async () => {
  mode = "analysis";
  const count = (await storage.getAllContracts(regularId)).length;
  const key = randomUUID();
  const responses = await Promise.all([request("/api/contracts", "POST", { text: source }, cookie, key), request("/api/contracts", "POST", { text: source }, cookie, key)]);
  for (const response of responses) assert.ok([200, 201, 409].includes(response.status));
  assert.equal((await storage.getAllContracts(regularId)).length, count + 1);
  try {
    await db.update(users).set({ emailVerified: false }).where(eq(users.id, regularId));
    assert.equal((await request("/api/contracts", "POST", { text: source }, cookie, key)).status, 403);
  } finally {
    await db.update(users).set({ emailVerified: true }).where(eq(users.id, regularId));
  }
});

test("custom wording never carries into a regenerated edit generation", async () => {
  const contract = await storage.createContract({
    userId: regularId, name: "Fictional custom wording regeneration", extractedText: source,
    status: "completed", analysis: analysis as any,
  });
  mode = "redlines";
  const first = await (await request(`/api/contracts/${contract.id}/redlines`, "POST", {})).json();
  const replacementPath = `/api/contracts/${contract.id}/redlines/${first.redlines[0].id}/replacement`;
  assert.equal((await request(replacementPath, "PUT", {
    replacementText: "Fictional customized proposal.", version: first.version,
  })).status, 200);
  await storage.updateContract(contract.id, regularId, { analysis: analysis as any });
  const regenerated = await (await request(`/api/contracts/${contract.id}/redlines`, "POST", {})).json();
  assert.notEqual(regenerated.version, first.version);
  assert.equal(regenerated.redlines[0].customReplacementText, undefined);
  assert.equal((await request(replacementPath, "PUT", {
    replacementText: "Old custom response must not apply.", version: first.version,
  })).status, 409);
  assert.equal((await storage.getContract(contract.id, regularId))?.analysis?.redlines?.[0].customReplacementText, undefined);
});

test("a proposed liability cap warns when unlimited wording remains elsewhere", async () => {
  const source = "Vendor liability is unrestricted. Customer liability is unlimited.";
  const redlines = [{
    id: 1, originalText: "Vendor liability is unrestricted.",
    replacementText: "Mutual liability shall not exceed $5000.", reason: "Proposed mutual cap.",
    start: 0, end: "Vendor liability is unrestricted.".length,
  }];
  assert.deepEqual(residualUnlimitedLiability(source, redlines), ["Customer liability is unlimited."]);
  const zip = await JSZip.loadAsync(await generateRedlineDocx(source, redlines, "Fictional liability check"));
  const xml = await zip.file("word/document.xml")!.async("string");
  assert.ok(xml.includes("Review potentially conflicting liability wording"));
  assert.ok(xml.includes("Customer liability is unlimited."));
  assert.deepEqual(residualUnlimitedLiability(source, [{
    ...redlines[0], originalText: source, end: source.length,
  }]), []);
});

test("decision-copy DOCX applies accepted edits, retains rejected source, and discloses text-only formatting", async () => {
  const decisionSource = [
    "PRICE TERMS",
    "Vendor may increase prices without limit.",
    "",
    "CANCELLATION",
    "Customer must give 90 days notice to cancel.",
  ].join("\n");
  const acceptedQuote = "Vendor may increase prices without limit.";
  const rejectedQuote = "Customer must give 90 days notice to cancel.";
  const [contract] = await db.insert(contracts).values({
    userId: regularId,
    name: "Fictional decision-copy agreement",
    extractedText: decisionSource,
    status: "completed",
    analysis: {
      ...analysis,
      riskFlags: [{
        ...analysis.riskFlags[0],
        clauseQuote: acceptedQuote,
      }],
      redlines: [
        {
          id: 1, originalText: acceptedQuote, replacementText: "Annual increases require written agreement.",
          reason: "Avoids uncapped price changes.", riskFlagTitle: "Price cap",
          start: decisionSource.indexOf(acceptedQuote), end: decisionSource.indexOf(acceptedQuote) + acceptedQuote.length,
        },
        {
          id: 2, originalText: rejectedQuote, replacementText: "Customer may cancel on 30 days notice.",
          reason: "Reduces cancellation time.", riskFlagTitle: "Cancellation",
          start: decisionSource.indexOf(rejectedQuote), end: decisionSource.indexOf(rejectedQuote) + rejectedQuote.length,
        },
      ],
    } as any,
  }).returning();
  const version = contract.redlineReviewVersion!;
  const finalPath = `/api/contracts/${contract.id}/export/redlines/final-copy`;
  const pending = await request(finalPath, "POST", { version });
  assert.equal(pending.status, 409);
  const pendingBody = await pending.json();
  assert.equal(pendingBody.code, "REDLINE_DECISIONS_PENDING");
  assert.deepEqual(pendingBody.pendingIds, [1, 2]);

  const replacementText = "Annual increases shall not exceed 5 percent.";
  assert.equal((await request(`/api/contracts/${contract.id}/redlines/1/replacement`, "PUT", {
    replacementText, version,
  })).status, 200);
  for (const [redlineId, status] of [[1, "accepted"], [2, "rejected"]] as const) {
    assert.equal((await request(`/api/contracts/${contract.id}/redline-statuses/${redlineId}`, "PUT", {
      status, version,
    })).status, 200);
  }

  const response = await request(finalPath, "POST", { version });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-disposition") || "", /_decision_copy\.docx/);
  const zip = await JSZip.loadAsync(await response.arrayBuffer());
  const xml = await zip.file("word/document.xml")!.async("string");
  const settings = await zip.file("word/settings.xml")!.async("string");
  assert.ok(xml.includes(replacementText));
  assert.ok(!xml.includes(acceptedQuote), "the accepted source text must be replaced");
  assert.ok(xml.includes(rejectedQuote), "the rejected source text must remain unchanged");
  assert.ok(!xml.includes("Customer may cancel on 30 days notice."),
    "rejected replacement wording must not enter the decision copy");
  assert.ok(!xml.includes("<w:ins") && !xml.includes("<w:del"), "a decision copy must not contain track-change markup");
  assert.ok(!settings.includes("<w:trackChanges/>"), "a decision copy must open as a clean document");
  assert.ok(xml.includes("<w:p>") && xml.includes("PRICE TERMS") && xml.includes("CANCELLATION"),
    "source paragraphs and headings must remain in the text-based copy");
  assert.ok(xml.includes("Original fonts, tables, page layout, signatures, and scanned images are not preserved."));
  assert.ok(xml.includes("Accepted edits reflect your saved choice only; they are not agreement by the other party."));
  const stale = await request(finalPath, "POST", { version: "stale-generation" });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, "REDLINE_VERSION_CONFLICT");

  const duplicateSource = `${acceptedQuote}\nThe vendor repeats: ${acceptedQuote}`;
  const [ambiguousContract] = await db.insert(contracts).values({
    userId: regularId, name: "Fictional repeated quotation", extractedText: duplicateSource,
    status: "completed",
    analysis: { ...analysis, redlines: [{
      id: 1, originalText: acceptedQuote, replacementText: "A replacement.", reason: "Test ambiguous source location.",
    }] } as any,
    redlineStatuses: { "1": "accepted" },
  }).returning();
  const ambiguous = await request(`/api/contracts/${ambiguousContract.id}/export/redlines/final-copy`, "POST", {
    version: ambiguousContract.redlineReviewVersion,
  });
  assert.equal(ambiguous.status, 409);
  assert.equal((await ambiguous.json()).code, "REDLINE_SOURCE_LOCATION_AMBIGUOUS");
});

test("generated edits persist against the source and are included in actual API exports", async () => {
  const [contract] = await db.insert(contracts).values({ userId: regularId, name: "Fictional pipeline", extractedText: source, status: "completed", analysis: analysis as any }).returning();
  mode = "redlines";
  const generated = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.equal(generated.status, 200);
  const edits = (await generated.json()).redlines;
  assert.equal(edits[0].start, 0);
  const persisted = await storage.getContract(contract.id, regularId);
  assert.equal(persisted?.analysis?.redlines?.[0].replacementText, edits[0].replacementText);
  const exportPath = `/api/contracts/${contract.id}/export/redlines`;
  const replacementPath = `/api/contracts/${contract.id}/redlines/${edits[0].id}/replacement`;
  assert.equal((await request(replacementPath, "PUT", { replacementText: "A custom wording." }, "")).status, 401);
  assert.equal((await request(replacementPath, "PUT", {
    replacementText: "A custom wording.", version: persisted!.redlineReviewVersion,
  }, adminCookie)).status, 404, "custom wording must remain owner-only");
  assert.equal((await request(replacementPath, "PUT", {
    replacementText: "A custom wording.", version: "stale-edit-generation",
  })).status, 409);
  assert.equal((await request(replacementPath, "PUT", {
    replacementText: "   ", version: persisted!.redlineReviewVersion,
  })).status, 400);

  const customText = "Annual increases shall not exceed 5 percent.";
  const customSaved = await request(replacementPath, "PUT", {
    replacementText: customText, version: persisted!.redlineReviewVersion,
  });
  assert.equal(customSaved.status, 200);
  const customRecord = await storage.getContract(contract.id, regularId);
  assert.equal(customRecord?.analysis?.redlines?.[0].originalText, edits[0].originalText,
    "custom edits must never change the exact source quotation");
  assert.equal(customRecord?.analysis?.redlines?.[0].replacementText, edits[0].replacementText,
    "generated wording remains separate from user-authored wording");
  assert.equal(customRecord?.analysis?.redlines?.[0].customReplacementText, customText);
  const customExport = await request(exportPath, "POST", {
    ids: [edits[0].id], version: persisted!.redlineReviewVersion,
  });
  assert.equal(customExport.status, 200);
  const customZip = await JSZip.loadAsync(await customExport.arrayBuffer());
  const customXml = await customZip.file("word/document.xml")!.async("string");
  assert.ok(customXml.includes(customText));
  assert.ok(customXml.includes("Proposed Negotiation Assumptions (not in source contract)"));
  assert.ok(customXml.includes("5 percent is proposed wording and does not appear in the source contract"));

  const placeholderSave = await request(replacementPath, "PUT", {
    replacementText: "Annual increases shall not exceed [X]% per year.",
    version: persisted!.redlineReviewVersion,
  });
  assert.equal(placeholderSave.status, 200, "users may save a draft containing an unresolved placeholder");
  const placeholderExport = await request(exportPath, "POST", {
    ids: [edits[0].id], version: persisted!.redlineReviewVersion,
  });
  assert.equal(placeholderExport.status, 400);
  assert.equal((await placeholderExport.json()).code, "UNRESOLVED_REDLINE_PLACEHOLDERS");
  const resetCustomText = await request(replacementPath, "PUT", {
    replacementText: edits[0].replacementText, version: persisted!.redlineReviewVersion,
  });
  assert.equal(resetCustomText.status, 200);
  const resetBody = await resetCustomText.json();
  assert.equal(resetBody.redline.customReplacementText, undefined,
    "saving generated wording again clears the custom override");

  assert.equal((await request(exportPath, "POST", { ids: [edits[0].id] })).status, 400,
    "a redline export must identify the edit generation it was rendered from");
  const staleExport = await request(exportPath, "POST", { ids: [edits[0].id], version: "outdated-version" });
  assert.equal(staleExport.status, 409);
  assert.equal((await staleExport.json()).code, "REDLINE_VERSION_CONFLICT");
  assert.equal((await request(exportPath, "POST", { ids: [9999], version: persisted!.redlineReviewVersion })).status, 400);
  const selectedExport = await request(exportPath, "POST", { ids: [edits[0].id], version: persisted!.redlineReviewVersion });
  assert.equal(selectedExport.status, 200, await selectedExport.clone().text());
  const selectedZip = await JSZip.loadAsync(await selectedExport.arrayBuffer());
  assert.ok((await selectedZip.file("word/document.xml")!.async("string")).includes(edits[0].replacementText));
  const cleanExport = await request(exportPath, "POST", { ids: [], version: persisted!.redlineReviewVersion });
  assert.equal(cleanExport.status, 200);
  const cleanZip = await JSZip.loadAsync(await cleanExport.arrayBuffer());
  assert.ok(!(await cleanZip.file("word/document.xml")!.async("string")).includes(edits[0].replacementText));
  await storage.updateContract(contract.id, regularId, { status: "error" });
  const incompleteExport = await request(exportPath, "POST", { ids: [], version: persisted!.redlineReviewVersion });
  assert.equal(incompleteExport.status, 409, "old edits must not export after their assessment becomes incomplete");
  const incompleteBody = await incompleteExport.json();
  assert.equal(incompleteBody.code, "ASSESSMENT_INCOMPLETE", JSON.stringify(incompleteBody));
  await storage.updateContract(contract.id, regularId, { status: "completed" });

  const overlappingAnalysis = {
    ...analysis,
    riskFlags: [...analysis.riskFlags, { ...analysis.riskFlags[0], title: "Price change notice" }],
  };
  await storage.updateContract(contract.id, regularId, { analysis: overlappingAnalysis as any });
  mode = "overlapping-redlines";
  const overlappingResponse = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.equal(overlappingResponse.status, 200);
  const overlapping = await overlappingResponse.json();
  assert.equal(overlapping.redlines.length, 2);
  assert.equal(overlapping.redlines[0].start, 0);
  assert.equal(overlapping.redlines[1].start, undefined, "a conflicting edit should remain available as an unpositioned alternative");
  const overlapExport = await request(exportPath, "POST", {
    ids: overlapping.redlines.map((redline: { id: number }) => redline.id),
    version: overlapping.version,
  });
  assert.equal(overlapExport.status, 409);
  assert.equal((await overlapExport.json()).code, "REDLINE_CONFLICTS",
    "a combined export must not silently apply overlapping proposals");
  const firstConflictAlternative = await request(exportPath, "POST", {
    ids: [overlapping.redlines[0].id], version: overlapping.version,
  });
  assert.equal(firstConflictAlternative.status, 200, "users can export one proposal at a time");
  const firstConflictZip = await JSZip.loadAsync(await firstConflictAlternative.arrayBuffer());
  const firstConflictXml = await firstConflictZip.file("word/document.xml")!.async("string");
  assert.ok(firstConflictXml.includes("Annual increases shall not exceed three percent."));
  const secondConflictAlternative = await request(exportPath, "POST", {
    ids: [overlapping.redlines[1].id], version: overlapping.version,
  });
  assert.equal(secondConflictAlternative.status, 200);
  const secondConflictZip = await JSZip.loadAsync(await secondConflictAlternative.arrayBuffer());
  const secondConflictXml = await secondConflictZip.file("word/document.xml")!.async("string");
  assert.ok(secondConflictXml.includes("The vendor must give written notice before changing prices."));
  assert.ok(secondConflictXml.includes("Additional Replacements"));
  assert.ok(!secondConflictXml.includes("Annual increases shall not exceed three percent."));
  for (const edit of overlapping.redlines) {
    assert.equal((await request(`/api/contracts/${contract.id}/redline-statuses/${edit.id}`, "PUT", {
      status: "accepted", version: overlapping.version,
    })).status, 200);
  }
  const finalOverlap = await request(`/api/contracts/${contract.id}/export/redlines/final-copy`, "POST", {
    version: overlapping.version,
  });
  assert.equal(finalOverlap.status, 409);
  assert.equal((await finalOverlap.json()).code, "REDLINE_CONFLICTS",
    "a decision copy must reject two accepted replacements of the same source clause");

  await storage.updateContract(contract.id, regularId, { analysis: analysis as any });
  mode = "bad-redline-source";
  const ungroundedResponse = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.equal(ungroundedResponse.status, 502,
    "an edit whose source text is absent must still fail instead of presenting an ungrounded replacement");
  assert.equal((await ungroundedResponse.json()).code, "REDLINES_INCOMPLETE");
  await storage.updateContract(contract.id, regularId, { analysis: analysis as any });
  mode = "wrong-redline-source";
  const wrongSourceResponse = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.equal(wrongSourceResponse.status, 502);
  assert.equal((await wrongSourceResponse.json()).code, "REDLINES_INCOMPLETE",
    "an exact quote from an unrelated clause cannot stand in for the cited risk clause");
  const exported = await request(`/api/contracts/${contract.id}/export/text`);
  assert.equal(exported.status, 200);
  const text = await exported.text();
  assert.ok(text.includes(source));
  assert.ok(text.includes(edits[0].replacementText));
  assert.equal((await request(`/api/contracts/${contract.id}`, "GET", undefined, adminCookie)).status, 404);
  mode = "analysis";
});

test("redlines target the occurrence tied to the cited risk when source wording repeats", async () => {
  const target = "Vendor may increase prices without limit.";
  const laterClause = `The contract states: ${target}`;
  const repeatedSource = `${target} The vendor may update other terms. ${laterClause}`;
  const repeatedAnalysis = {
    ...analysis,
    riskFlags: [{ ...analysis.riskFlags[0], title: "Repeated phrase", clauseQuote: laterClause }],
  };
  const [contract] = await db.insert(contracts).values({
    userId: regularId, name: "Fictional repeated source clause",
    extractedText: repeatedSource, status: "completed", analysis: repeatedAnalysis as any,
  }).returning();
  mode = "redlines-repeated";
  const response = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.redlines.length, 1);
  assert.equal(body.redlines[0].start, repeatedSource.lastIndexOf(target));
  assert.equal(body.redlines[0].end, repeatedSource.lastIndexOf(target) + target.length);
});

test("long contracts send only cited risk clauses to the redline model", async () => {
  const unrelatedMarker = "UNRELATED_LONG_CONTRACT_SECTION_";
  const longSource = `${source}\n${unrelatedMarker}${"administrative filler. ".repeat(5_000)}`;
  assert.ok(longSource.length > 80_000);
  const [contract] = await db.insert(contracts).values({
    userId: regularId, name: "Fictional long agreement", extractedText: longSource,
    status: "completed", analysis: analysis as any,
  }).returning();
  lastRedlinePrompt = null;
  mode = "redlines";
  const response = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.redlines[0].start, 0);
  assert.ok(lastRedlinePrompt?.includes(analysis.riskFlags[0].clauseQuote));
  assert.ok(!lastRedlinePrompt?.includes(unrelatedMarker), "unrelated contract pages must not consume the redline prompt budget");
  assert.equal((await storage.getContract(contract.id, regularId))?.analysis?.redlines?.length, 1);
});

test("large cited-evidence sets batch atomically across model calls", async () => {
  const targets = [
    "Vendor may increase prices without limit.",
    "Customer must give 90 days notice to cancel.",
    "Provider may suspend service without notice.",
  ];
  const quotes = targets.map((target, index) =>
    `Risk clause ${index + 1}: ${"Fictional clause wording applies. ".repeat(1_100)}${target}`,
  );
  assert.ok(quotes.reduce((sum, quote) => sum + quote.length, 0) > 80_000);
  const batchedAnalysis = {
    ...analysis,
    riskFlags: quotes.map((clauseQuote, index) => ({
      ...analysis.riskFlags[0],
      title: `Batched risk ${index + 1}`,
      clauseQuote,
    })),
  };
  const [contract] = await db.insert(contracts).values({
    userId: regularId, name: "Fictional batched redline agreement",
    extractedText: quotes.join("\n\n"), status: "completed", analysis: batchedAnalysis as any,
    redlineStatuses: { "1": "accepted" },
  }).returning();
  const editFor = (index: number) => ({
    originalText: targets[index],
    replacementText: `Replacement term ${index + 1}.`,
    reason: `Addresses batched risk ${index + 1}.`,
    riskFlagTitle: `Batched risk ${index + 1}`,
  });
  mode = "redline-batches";
  redlineBatchFixtures = [
    { redlines: [editFor(0), editFor(1)] },
    { redlines: [] },
  ];
  // Fail the second batch. The first batch must not leak into the saved assessment.
  const failed = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.equal(failed.status, 502);
  assert.equal((await failed.json()).code, "REDLINES_INCOMPLETE");
  const afterFailure = await storage.getContract(contract.id, regularId);
  assert.equal(afterFailure?.analysis?.redlines, undefined);
  assert.deepEqual(afterFailure?.redlineStatuses, { "1": "accepted" });

  redlineBatchFixtures = [
    { redlines: [editFor(0), editFor(1)] },
    { redlines: [editFor(2)] },
  ];
  const retry = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.equal(retry.status, 200);
  const result = await retry.json();
  assert.equal(result.redlines.length, 3);
  assert.deepEqual(result.redlines.map((edit: { start: number }) => edit.start), targets.map(target => contract.extractedText.indexOf(target)));
  assert.deepEqual(result.redlines.map((edit: { id: number }) => edit.id), [1, 2, 3]);
  assert.deepEqual(redlineBatchFixtures, [], "the full evidence set should be completed across both batches");
  assert.deepEqual((await storage.getContract(contract.id, regularId))?.redlineStatuses, {});
});

test("a single oversized cited clause is fully reviewed and its late relevant passage redlined", async () => {
  const oversizedClause = `A ${"fictional ".repeat(9_000)}condition applies and Vendor may increase prices without limit.`;
  assert.ok(oversizedClause.length > 80_000);
  const oversizedAnalysis = {
    ...analysis,
    riskFlags: [{ ...analysis.riskFlags[0], clauseQuote: oversizedClause }],
  };
  const [contract] = await db.insert(contracts).values({
    userId: regularId, name: "Fictional oversized cited clause",
    extractedText: oversizedClause, status: "completed", analysis: oversizedAnalysis as any,
  }).returning();
  mode = "redlines";
  const response = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.redlines.length, 1);
  assert.equal(body.redlines[0].start, oversizedClause.indexOf("Vendor may increase prices without limit."));
  const saved = await storage.getContract(contract.id, regularId);
  assert.equal(saved?.analysis?.redlines?.length, 1);
  assert.equal(saved?.status, "completed");
});

test("redline generation handles more than eight batches without dropping risks", async () => {
  const quotes = Array.from({ length: 49 }, (_, index) => `Term ${index + 1}: Vendor may increase prices without limit.`);
  const flags = quotes.map((clauseQuote, index) => ({ ...analysis.riskFlags[0], title: `Price risk ${index + 1}`, clauseQuote }));
  const [contract] = await db.insert(contracts).values({
    userId: regularId, name: "Fictional many-batch contract",
    extractedText: quotes.join("\n"), status: "completed", analysis: { ...analysis, riskFlags: flags } as any,
  }).returning();
  mode = "redline-batches";
  redlineBatchFixtures = [];
  for (let start = 0; start < flags.length; start += 6) {
    redlineBatchFixtures.push({ redlines: flags.slice(start, start + 6).map(flag => ({
      originalText: flag.clauseQuote, replacementText: "Annual increases may not exceed three percent.",
      reason: "Caps price increases.", riskFlagTitle: flag.title,
    })) });
  }
  assert.equal(redlineBatchFixtures.length, 9);
  const response = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.redlines.length, 49);
  assert.deepEqual(body.redlines.map((edit: { id: number }) => edit.id), flags.map((_, index) => index + 1));
  assert.equal(redlineBatchFixtures.length, 0);
});

test("assessments without actionable edit language cache an honest empty redline result", async () => {
  const { negotiation: _negotiation, ...nonActionableFlag } = analysis.riskFlags[0];
  const noActionAnalysis = { ...analysis, riskFlags: [nonActionableFlag] };
  const [contract] = await db.insert(contracts).values({
    userId: regularId, name: "Fictional no-edit assessment", extractedText: source, status: "completed",
    analysis: noActionAnalysis as any, redlineStatuses: { "1": "accepted" },
  }).returning();
  mode = "empty";
  const first = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  assert.deepEqual(firstBody.redlines, []);
  assert.equal(firstBody.statusesCleared, true);
  assert.notEqual(firstBody.version, contract.redlineReviewVersion);
  const saved = await storage.getContract(contract.id, regularId);
  assert.deepEqual(saved?.analysis?.redlines, []);
  assert.deepEqual(saved?.redlineStatuses, {});

  const second = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.deepEqual(await second.json(), { redlines: [], version: firstBody.version });
});

test("partial redline responses leave the saved assessment untouched and can be retried", async () => {
  const requestedAnalysis = {
    ...analysis,
    riskFlags: [...analysis.riskFlags, { ...analysis.riskFlags[0], title: "Price change notice" }],
  };
  const [contract] = await db.insert(contracts).values({
    userId: regularId, name: "Fictional complete edit coverage", extractedText: source,
    status: "completed", analysis: requestedAnalysis as any,
    redlineStatuses: { "1": "accepted" },
  }).returning();
  const first = {
    originalText: analysis.riskFlags[0].clauseQuote,
    replacementText: "Annual increases require written consent.",
    reason: "Prevents unilateral price increases.", riskFlagTitle: "Unrestricted increases",
  };
  const second = { ...first, riskFlagTitle: "Price change notice", replacementText: "The vendor must provide advance written notice of price changes." };
  mode = "redline-fixture";
  for (const redlines of [
    [first], [first, { ...second, reason: "" }], [first, { ...first }],
    [first, { ...second, riskFlagTitle: "Invented risk" }],
  ]) {
    redlineResponseFixture = { redlines };
    const response = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
    assert.equal(response.status, 502);
    const error = await response.json();
    assert.equal(error.code, "REDLINES_INCOMPLETE");
    assert.match(error.message, /No partial edits were saved/);
    const saved = await storage.getContract(contract.id, regularId);
    assert.equal(saved?.analysis?.redlines, undefined, "partial generation must not be cached");
    assert.equal(saved?.redlineReviewVersion, contract.redlineReviewVersion);
    assert.deepEqual(saved?.redlineStatuses, { "1": "accepted" });
    assert.deepEqual(saved?.analysis?.riskFlags, requestedAnalysis.riskFlags);
    assert.equal(saved?.status, "completed", "a redline failure must not erase the completed assessment");
  }
  redlineResponseFixture = { redlines: [first, second] };
  const retry = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.equal(retry.status, 200);
  const generated = await retry.json();
  assert.equal(generated.redlines.length, 2);
  assert.notEqual(generated.version, contract.redlineReviewVersion);
  assert.deepEqual((await storage.getContract(contract.id, regularId))?.redlineStatuses, {});
  // The completed retry is now cached, rather than calling the provider again.
  redlineResponseFixture = { redlines: [] };
  const cached = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.deepEqual(await cached.json(), { redlines: generated.redlines, version: generated.version });
});

test("redline decisions persist per contract and clear when edits are regenerated", async () => {
  const [contract] = await db.insert(contracts).values({
    userId: regularId,
    name: "Fictional decision persistence",
    extractedText: source,
    status: "completed",
    analysis: analysis as any,
  }).returning();

  mode = "redlines";
  const generated = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.equal(generated.status, 200);
  const generatedBody = await generated.json();
  const redlineId = generatedBody.redlines[0].id as number;
  assert.equal(generatedBody.statusesCleared, false);
  const { version } = await (await request(`/api/contracts/${contract.id}/redline-statuses`)).json();
  const cachedContract = await (await request(`/api/contracts/${contract.id}`)).json();
  assert.equal(cachedContract.redlineReviewVersion, version);
  assert.equal(generatedBody.version, version);

  const saveAccepted = await request(
    `/api/contracts/${contract.id}/redline-statuses/${redlineId}`,
    "PUT",
    { status: "accepted", version },
  );
  assert.equal(saveAccepted.status, 200);
  assert.deepEqual((await saveAccepted.json()).statuses, { [redlineId]: "accepted" });

  const freshLogin = await request("/api/auth/login", "POST", {
    email: `${regularId}@example.invalid`,
    password: "Fictional-audit-test!",
  }, "");
  assert.equal(freshLogin.status, 200);
  const freshCookie = freshLogin.headers.get("set-cookie")!.split(";")[0];
  await freshLogin.json();
  const restored = await request(
    `/api/contracts/${contract.id}/redline-statuses`,
    "GET",
    undefined,
    freshCookie,
  );
  const restoredBody = await restored.json();
  assert.equal(restored.status, 200, JSON.stringify(restoredBody));
  assert.deepEqual(restoredBody.statuses, { [redlineId]: "accepted" });

  const saveRejected = await request(
    `/api/contracts/${contract.id}/redline-statuses/${redlineId}`,
    "PUT",
    { status: "rejected", version },
  );
  assert.equal(saveRejected.status, 200);
  assert.deepEqual((await saveRejected.json()).statuses, { [redlineId]: "rejected" });

  const clearDecision = await request(
    `/api/contracts/${contract.id}/redline-statuses/${redlineId}`,
    "PUT",
    { status: "pending", version },
  );
  assert.equal(clearDecision.status, 200);
  assert.deepEqual((await clearDecision.json()).statuses, {});

  await request(`/api/contracts/${contract.id}/redline-statuses/${redlineId}`, "PUT", { status: "accepted", version });
  assert.equal(
    (await request(`/api/contracts/${contract.id}/redline-statuses`, "GET", undefined, adminCookie)).status,
    404,
  );

  const cached = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.equal(cached.status, 200);
  const cachedStatuses = await request(`/api/contracts/${contract.id}/redline-statuses`);
  assert.deepEqual((await cachedStatuses.json()).statuses, { [redlineId]: "accepted" });

  await storage.updateContract(contract.id, regularId, { analysis: analysis as any });
  mode = "redlines-revised";
  const regenerated = await request(`/api/contracts/${contract.id}/redlines`, "POST", {});
  assert.equal(regenerated.status, 200);
  const regeneratedBody = await regenerated.json();
  assert.equal(regeneratedBody.statusesCleared, true);
  assert.equal(regeneratedBody.redlines[0].id, cachedContract.analysis.redlines[0].id, "Regeneration reuses numeric IDs");
  assert.notEqual(regeneratedBody.redlines[0].replacementText, cachedContract.analysis.redlines[0].replacementText);

  const authenticatedFetch: typeof fetch = (input, init) => fetch(origin + String(input), {
    ...init, headers: { Cookie: freshCookie },
  });
  await assert.rejects(
    loadRedlineReview(contract.id, cachedContract.redlineReviewVersion, authenticatedFetch),
    StaleRedlineReviewError,
    "A viewer opening cached old edits must not adopt the new generation's version",
  );
  assert.deepEqual(
    (await (await request(`/api/contracts/${contract.id}/redline-statuses`)).json()).statuses,
    {},
  );
  assert.equal((await request(
    `/api/contracts/${contract.id}/redline-statuses/${redlineId}`,
    "PUT",
    { status: "accepted", version },
  )).status, 409, "An old viewer must not reapply a decision after regeneration");
  const { version: currentVersion } = await (await request(`/api/contracts/${contract.id}/redline-statuses`)).json();
  assert.notEqual(currentVersion, version);
  assert.equal((await request(
    `/api/contracts/${contract.id}/redline-statuses/${redlineId}`, "PUT",
    { status: "accepted", version: currentVersion }, adminCookie,
  )).status, 404);
  assert.equal((await request(
    `/api/contracts/${contract.id}/redline-statuses/9999`, "PUT",
    { status: "accepted", version: currentVersion },
  )).status, 404);
  assert.equal((await request(
    `/api/contracts/${contract.id}/redline-statuses/${redlineId}`, "PUT",
    { status: "invalid", version: currentVersion },
  )).status, 400);
  mode = "analysis";
});

test("monitoring fetch errors return an error instead of an empty clean result", async () => {
  const original = storage.getGuardianAlerts;
  try {
    storage.getGuardianAlerts = async () => { throw new Error("Fictional dependency failure"); };
    const response = await request("/api/command-center");
    assert.equal(response.status, 500);
    const result = await response.json();
    assert.equal("coverage" in result, false);
    assert.equal("alerts" in result, false);
    const digest = await request("/api/digest");
    assert.equal(digest.status, 500);
    assert.equal("coverage" in await digest.json(), false);
  } finally { storage.getGuardianAlerts = original; }
});

test("failed clarification preserves answers for retry and chat requests leave no phantom messages", async () => {
  const riskPreferences = {
    riskTolerance: "risk_averse" as const,
    prioritizeFlexibility: true,
    tolerateArbitration: false,
    wantEasyTermination: true,
  };
  const [contract] = await db.insert(contracts).values({
    userId: regularId,
    name: "Fictional clarification retry",
    extractedText: source,
    status: "completed",
    analysis: {
      ...analysis,
      clarifyingQuestions: [{ id: "q1", question: "What is your role?" }],
      reviewContext: {
        additionalContext: "The customer needs predictable monthly costs.",
        situation: { role: "Customer", leverage: "Small account", concern: "Price increases" },
      },
    } as any,
    jurisdiction: "United States — California",
    riskPreferences,
  }).returning();
  mode = "empty";
  assert.equal((await request(`/api/contracts/${contract.id}/answers`, "POST", { answers: { q1: "A customer" } }, cookie, randomUUID())).status, 502);
  const failedAnswerUpdate = await storage.getContract(contract.id, regularId);
  assert.equal(failedAnswerUpdate?.status, "error");
  assert.ok(failedAnswerUpdate?.errorReason, "Failed answer-based analysis should provide an error reason");
  assert.deepEqual(failedAnswerUpdate?.analysis?.pendingClarificationAnswers, { q1: "A customer" });

  sawSavedClarificationAnswer = false;
  sawSavedReviewContext = false;
  mode = "answer-retry";
  const retry = await request(`/api/contracts/${contract.id}/reanalyze`, "POST", {}, cookie, randomUUID());
  assert.equal(retry.status, 200);
  const retriedContract = await retry.json();
  assert.equal(retriedContract.id, contract.id);
  assert.equal(retriedContract.status, "completed");
  assert.equal(sawSavedClarificationAnswer, true, "Retry should send the saved answers back to the analysis model");
  assert.equal(sawSavedReviewContext, true, "Retry should also send the saved context, situation, jurisdiction, and risk preferences");
  assert.equal(retriedContract.analysis?.reviewContext?.additionalContext, "The customer needs predictable monthly costs.");
  assert.equal(retriedContract.analysis?.pendingClarificationAnswers, undefined, "Successful analysis should clear pending answers");

  assert.equal((await request("/api/advocate-chat", "POST", { message: "How do I negotiate?" }, cookie, randomUUID())).status, 502);
  assert.equal((await db.select().from(advocateMessages).where(eq(advocateMessages.userId, regularId))).length, 0);
  mode = "chat";
  const key = randomUUID();
  for (let i = 0; i < 2; i++) assert.equal((await request("/api/advocate-chat", "POST", { message: "How do I negotiate?" }, cookie, key)).status, 200);
  assert.equal((await storage.getAdvocateMessages(regularId)).length, 2);
  mode = "analysis";
});

test("monitoring exposes incomplete extraction, and populated zero-findings extraction is explicit", async () => {
  const [contract] = await db.insert(contracts).values({ userId: regularId, name: "Fictional test", extractedText: source, status: "completed", analysis: analysis as any }).returning();
  let dashboard = await (await request("/api/command-center")).json();
  assert.equal(dashboard.coverage.state, "no_signed_contracts");
  assert.equal(dashboard.legalScore, null);
  const [signed] = await db.insert(signedContracts).values({ userId: regularId, contractId: contract.id }).returning();
  dashboard = await (await request("/api/command-center")).json();
  assert.equal(dashboard.coverage.state, "extraction_incomplete");
  mode = "obligations";
  const extraction = await (await request(`/api/signed-contracts/${signed.id}/extract`, "POST", {})).json();
  assert.equal(extraction.extractionStatus, "completed");
  dashboard = await (await request("/api/command-center")).json();
  assert.equal(dashboard.coverage.state, "no_obligations");
  mode = "analysis";
});

test("digest and dashboard report real coverage counts, undated items, and due obligations consistently", async () => {
  const initial = await (await request("/api/digest", "GET", undefined, adminCookie)).json();
  assert.equal(initial.coverage.state, "no_signed_contracts");
  assert.equal(initial.legalScore, null);
  const [contract] = await db.insert(contracts).values({ userId: adminId, name: "Fictional coverage fixture", extractedText: source, status: "completed", analysis: analysis as any }).returning();
  const [signed] = await db.insert(signedContracts).values({ userId: adminId, contractId: contract.id, extractionStatus: "completed" }).returning();
  let manualId: number | undefined;
  try {
    let digest = await (await request("/api/digest", "GET", undefined, adminCookie)).json();
    assert.equal(digest.coverage.state, "no_obligations");
    const [obligation] = await db.insert(contractObligations).values({
      signedContractId: signed.id, title: "Fictional future obligation", type: "payment",
      dueDate: new Date(Date.now() + 40 * 86400000),
    }).returning();
    const [manual] = await db.insert(recurringObligations).values({
      userId: adminId, title: "Fictional undated item", category: "other", frequency: "monthly",
    }).returning();
    manualId = manual.id;
    digest = await (await request("/api/digest", "GET", undefined, adminCookie)).json();
    assert.equal(digest.coverage.state, "tracked_no_upcoming");
    assert.equal(digest.activeObligations, 2);
    assert.equal(digest.coverage.trackedObligations, 1);
    assert.equal(digest.coverage.manualItems, 1);
    assert.equal(digest.coverage.undatedObligations, 1);
    assert.equal(digest.upcomingDeadlines.length, 0);
    await db.update(contractObligations).set({ dueDate: new Date(Date.now() + 86400000) }).where(eq(contractObligations.id, obligation.id));
    digest = await (await request("/api/digest", "GET", undefined, adminCookie)).json();
    const dashboard = await (await request("/api/command-center", "GET", undefined, adminCookie)).json();
    assert.equal(digest.coverage.state, "upcoming");
    assert.equal(digest.coverage.dueWithin14Days, 1);
    assert.deepEqual(digest.coverage, dashboard.coverage);
    assert.equal(digest.upcomingDeadlines[0].title, obligation.title);
    await db.update(signedContracts).set({ extractionStatus: "error" }).where(eq(signedContracts.id, signed.id));
    digest = await (await request("/api/digest", "GET", undefined, adminCookie)).json();
    assert.equal(digest.coverage.state, "extraction_incomplete");
    assert.equal(digest.coverage.unextractedContracts, 1);
    assert.equal(digest.activeObligations, 2);
  } finally {
    if (manualId) await db.delete(recurringObligations).where(eq(recurringObligations.id, manualId));
    await db.delete(contractObligations).where(eq(contractObligations.signedContractId, signed.id));
    await db.delete(signedContracts).where(eq(signedContracts.id, signed.id));
    await db.delete(contracts).where(eq(contracts.id, contract.id));
  }
});

test("exports contain persisted source, findings, and saved proposed edits", async () => {
  const originalText = analysis.riskFlags[0].clauseQuote;
  const replacementText = "Vendor may increase prices by no more than three percent annually.";
  const missing = { clauseName: "Confidentiality", severity: "High", whyItMatters: "Shared information needs protection.", sampleLanguage: "Keep shared information confidential." };
  const redlines = [
    { id: 1, riskFlagTitle: "Unrestricted increases", originalText, replacementText, reason: "Caps price increases.", start: 0, end: originalText.length },
    { id: 2, riskFlagTitle: "Long cancellation notice", originalText: "Customer must give 90 days notice to cancel.", replacementText: "Customer may cancel with 30 days notice.", reason: "Makes cancellation easier.", start: source.indexOf("Customer"), end: source.length },
    { id: 3, riskFlagTitle: "Price-change notice", originalText: "", replacementText: "Vendor will provide 30 days' written notice before price changes.", reason: "Provides time to respond." },
  ];
  const redlineStatuses = { "1": "accepted", "2": "rejected", "99": "accepted" } as const;
  const contract = {
    id: 1, name: "Fictional export", extractedText: source, status: "completed",
    analysis: { ...analysis, missingClauses: [missing], redlines },
    redlineStatuses,
  } as any;
  const text = generateTextExport(contract);
  assert.ok(text.includes(source));
  assert.ok(text.includes(originalText));
  assert.ok(text.includes(replacementText));
  assert.ok(text.includes(`Exact source quote: ${originalText}`));
  assert.ok(text.includes("These choices reflect your saved review preferences; they do not mean the other party has agreed."));
  assert.ok(text.includes("Saved choices: 1 Accepted, 1 Rejected, 1 Pending."));
  assert.ok(text.includes("Status: Accepted"));
  assert.ok(text.includes("Status: Rejected"));
  assert.ok(text.includes("Status: Pending"));
  for (const value of [missing.clauseName, missing.whyItMatters, missing.sampleLanguage, analysis.riskFlags[0].negotiation.negotiationScript]) {
    assert.ok(text.includes(value), `Text export should include ${value}`);
  }
  for (const pdf of [generatePdfExport(contract), generateNegotiationPackPdf(contract)]) {
    assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
    assert.ok(pdf.toString("latin1").includes("SOURCE TEXT USED FOR THIS ASSESSMENT"));
    assert.ok(pdf.toString("latin1").includes("MISSING PROTECTIONS"));
    assert.ok(pdf.toString("latin1").includes("Saved choices: 1 Accepted, 1 Rejected, 1 Pending."));
    assert.ok(pdf.toString("latin1").includes("These choices reflect your saved review preferences"));
    for (const status of ["Status: Accepted", "Status: Rejected", "Status: Pending"]) {
      assert.ok(pdf.toString("latin1").includes(status), `PDF exports should include ${status}`);
    }
    for (const value of [missing.clauseName, missing.whyItMatters, missing.sampleLanguage]) {
      assert.ok(pdf.toString("latin1").includes(value), `PDF exports should include ${value}`);
    }
  }
  const docx = await generateRedlineDocx(source, redlines, contract.name);
  const zip = await JSZip.loadAsync(docx);
  const xml = await zip.file("word/document.xml")!.async("string");
  assert.ok(xml.includes(originalText));
  assert.ok(xml.includes(replacementText));
  assert.ok(xml.includes("original fonts, tables, page layout, signatures, and scanned images are not preserved"));
  assert.throws(() => generateTextExport({ ...contract, analysis: {} }), /incomplete/i);

  const persisted = await storage.createContract({
    userId: regularId,
    name: "Fictional negotiation report decisions",
    extractedText: source,
    status: "completed",
    analysis: contract.analysis,
    redlineStatuses: { ...redlineStatuses },
  });
  try {
    const response = await request(`/api/contracts/${persisted.id}/export/negotiation-pack`);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get("content-type")?.includes("application/pdf"));
    const exported = Buffer.from(await response.arrayBuffer()).toString("latin1");
    assert.ok(exported.includes("Saved choices: 1 Accepted, 1 Rejected, 1 Pending."));
    assert.ok(exported.includes("Status: Accepted"));
    assert.ok(exported.includes("Status: Rejected"));
    assert.ok(exported.includes("Status: Pending"));
  } finally {
    await db.delete(contracts).where(eq(contracts.id, persisted.id));
  }
});

test("comparison requires a complete original and validates the AI result before creating a version", async () => {
  const [incomplete] = await db.insert(contracts).values({
    userId: regularId, name: "Fictional incomplete", extractedText: source, status: "error", analysis: {} as any,
  }).returning();
  const incompleteResult = await request(`/api/contracts/${incomplete.id}/compare`, "POST", {});
  assert.equal(incompleteResult.status, 409);

  const [original] = await db.insert(contracts).values({
    userId: regularId, name: "Fictional original", extractedText: source, status: "completed", analysis: analysis as any,
  }).returning();
  const before = (await storage.getAllContracts(regularId)).length;
  const key = randomUUID();
  const compare = async (
    aiMode: string,
    baseContractId = original.id,
    name?: string,
    idempotencyKey = randomUUID(),
  ) => {
    mode = aiMode;
    const form = new FormData();
    form.append("file", new Blob([`${source}\nAnnual increases are capped at three percent.`], { type: "text/plain" }), "revision.txt");
    if (name) form.append("name", name);
    return fetch(`${origin}/api/contracts/${baseContractId}/compare`, {
      method: "POST", headers: { Cookie: cookie, "Idempotency-Key": idempotencyKey }, body: form,
    });
  };

  const rejected = await compare("badcompare", original.id, undefined, key);
  assert.equal(rejected.status, 502);
  assert.equal((await storage.getAllContracts(regularId)).length, before);

  const response = await compare("compare", original.id, undefined, key);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.comparison.previousRiskScore, 85);
  assert.equal(result.comparison.newRiskScore, 85);
  const revised = await storage.getContract(result.newContractId, regularId);
  assert.equal(revised?.status, "completed");
  assert.equal(revised?.name, original.name);
  assert.equal(revised?.version, 2);
  assert.equal(revised?.parentContractId, original.id);
  assert.ok(revised?.extractedText.includes("Annual increases are capped"));
  assert.equal(await storage.getContract(result.newContractId, adminId), undefined);
  const replay = await compare("compare", original.id, undefined, key);
  assert.equal((await replay.json()).newContractId, result.newContractId);
  const branchResponse = await compare("compare", original.id, undefined, randomUUID());
  assert.equal(branchResponse.status, 200);
  const branch = await storage.getContract((await branchResponse.json()).newContractId, regularId);
  assert.equal(branch?.version, 3, "a second branch must not duplicate the v2 label");
  assert.equal(branch?.name, original.name);
  assert.equal(branch?.parentContractId, original.id);

  const namedResponse = await compare("compare", revised!.id, "Fictional Negotiated Amendment", randomUUID());
  assert.equal(namedResponse.status, 200);
  const namedRevision = await storage.getContract((await namedResponse.json()).newContractId, regularId);
  assert.equal(namedRevision?.name, "Fictional Negotiated Amendment");
  assert.equal(namedRevision?.version, 4);
  assert.equal(namedRevision?.parentContractId, revised!.id);
  const versions = await (await request(`/api/contracts/${original.id}/versions`)).json();
  assert.deepEqual(versions.map((version: any) => version.version), [1, 2, 3, 4]);
  assert.equal((await storage.getAllContracts(regularId)).length, before + 3);
  mode = "analysis";
});

test("user context and prompt markers cannot become quoted contract evidence", async () => {
  mode = "contextcitation";
  const riskPreferences = {
    riskTolerance: "risk_averse",
    prioritizeFlexibility: true,
    tolerateArbitration: false,
    wantEasyTermination: true,
  };
  const response = await request("/api/contracts", "POST", {
    text: source,
    context: "I am the customer and need a predictable annual price.",
    jurisdiction: "United States",
    situation: { role: "Customer", leverage: "Small account", concern: "Predictable pricing" },
    riskPreferences,
  }, cookie, randomUUID());
  assert.equal(response.status, 201);
  const saved = await response.json();
  assert.equal(saved.status, "completed");
  assert.equal(saved.analysis.riskFlags[0].clauseQuote, analysis.riskFlags[0].clauseQuote);
  assert.ok(saved.extractedText.includes(saved.analysis.riskFlags[0].clauseQuote));

  mode = "empty";
  const failedResponse = await request("/api/contracts", "POST", {
    text: source,
    context: "The customer needs predictable monthly costs.",
    jurisdiction: "United States — California",
    situation: { role: "Customer", leverage: "Small account", concern: "Price increases" },
    riskPreferences,
  }, cookie, randomUUID());
  assert.equal(failedResponse.status, 201);
  const failed = await failedResponse.json();
  assert.equal(failed.status, "error");
  assert.equal(failed.analysis.reviewContext.additionalContext, "The customer needs predictable monthly costs.");
  assert.deepEqual(failed.analysis.reviewContext.situation, {
    role: "Customer", leverage: "Small account", concern: "Price increases",
  });
  assert.deepEqual(failed.riskPreferences, riskPreferences);

  sawSavedReviewContext = false;
  mode = "analysis";
  const retryResponse = await request(`/api/contracts/${failed.id}/reanalyze`, "POST", {}, cookie, randomUUID());
  assert.equal(retryResponse.status, 200);
  const retried = await retryResponse.json();
  assert.equal(retried.status, "completed");
  assert.equal(sawSavedReviewContext, true, "retry should restore the original context, situation, jurisdiction, and risk preferences");
  assert.equal(retried.analysis.reviewContext.additionalContext, "The customer needs predictable monthly costs.");
  assert.deepEqual(retried.riskPreferences, riskPreferences);
  mode = "analysis";
});

test("image uploads preserve their MIME type through OCR and save the extracted source", async () => {
  mode = "ocr";
  const form = new FormData();
  form.append("file", new Blob(["synthetic-image-bytes"], { type: "image/jpeg" }), "fictional.jpg");
  const response = await fetch(`${origin}/api/contracts/upload`, {
    method: "POST", headers: { Cookie: cookie, "Idempotency-Key": randomUUID() }, body: form,
  });
  assert.equal(response.status, 201);
  const saved = await response.json();
  assert.equal(saved.status, "completed");
  assert.equal(saved.extractedText, source);
  assert.equal(saved.originalFileName, "fictional.jpg");
  mode = "analysis";
});

test("unreadable uploads return actionable recovery guidance before analysis starts", async () => {
  const beforeRequests = fakeAIRequestCount;
  const cases = [
    { path: "/api/contracts/upload", field: "files" },
    { path: "/api/negotiation-coach", field: "file" },
    { path: "/api/emergency", field: "file" },
    { path: "/api/screenshot-intelligence", field: "file" },
  ];

  for (const { path, field } of cases) {
    const form = new FormData();
    form.append(field, new Blob(["not a real PDF"], { type: "application/pdf" }), "unreadable-fixture.pdf");
    const response = await fetch(`${origin}${path}`, {
      method: "POST",
      headers: { Cookie: cookie, "Idempotency-Key": randomUUID() },
      body: form,
    });
    assert.equal(response.status, 422, `${path} should return a readable-file error`);
    const result = await response.json();
    assert.equal(result.code, "UPLOAD_UNREADABLE");
    assert.match(result.message, /unreadable-fixture\.pdf/);
    assert.match(result.message, /clear JPG or PNG|clear JPG\/PNG|paste the text/i);
  }

  const blankPdf = new Blob([new jsPDF().output("arraybuffer")], { type: "application/pdf" });
  const blankForm = new FormData();
  blankForm.append("files", blankPdf, "scanned-fixture.pdf");
  const blankResponse = await fetch(`${origin}/api/contracts/upload`, {
    method: "POST",
    headers: { Cookie: cookie, "Idempotency-Key": randomUUID() },
    body: blankForm,
  });
  assert.equal(blankResponse.status, 422);
  const blankResult = await blankResponse.json();
  assert.equal(blankResult.code, "UPLOAD_UNREADABLE");
  assert.match(blankResult.message, /scanned PDF/i);
  assert.match(blankResult.message, /paste the text/i);
  assert.equal(fakeAIRequestCount, beforeRequests, "unreadable uploads must not start AI analysis");
});

test("oversized multipart bundles return 413 before contract analysis starts", async () => {
  const boundary = `audit-${randomUUID()}`;
  const fileSizes = [
    MAX_UPLOAD_FILE_SIZE_BYTES,
    MAX_UPLOAD_FILE_SIZE_BYTES,
    MAX_UPLOAD_TOTAL_SIZE_BYTES - 2 * MAX_UPLOAD_FILE_SIZE_BYTES + 1,
  ];
  assert.ok(fileSizes.every(size => size <= MAX_UPLOAD_FILE_SIZE_BYTES));

  const beforeRequests = fakeAIRequestCount;
  const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest(new URL("/api/contracts/upload", origin), {
      method: "POST",
      headers: {
        Cookie: cookie,
        "Idempotency-Key": randomUUID(),
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
      },
    });
    req.once("error", reject);
    req.once("response", res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { body += chunk; });
      res.once("end", () => resolve({ status: res.statusCode || 0, body }));
    });

    const chunk = Buffer.alloc(1024 * 1024, 0x61);
    const multipart = Readable.from((async function* () {
      for (let index = 0; index < fileSizes.length; index++) {
        yield Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="bundle-${index}.txt"\r\nContent-Type: text/plain\r\n\r\n`,
        );
        let remaining = fileSizes[index];
        while (remaining > 0) {
          const next = Math.min(remaining, chunk.length);
          yield chunk.subarray(0, next);
          remaining -= next;
        }
        yield Buffer.from("\r\n");
      }
      yield Buffer.from(`--${boundary}--\r\n`);
    })());
    multipart.once("error", reject);
    multipart.pipe(req);
  });

  assert.equal(response.status, 413);
  assert.match(response.body, /Combined uploaded files exceed the 50 MB per-request limit/i);
  assert.equal(fakeAIRequestCount, beforeRequests, "oversized bundles must not start contract analysis");
});

test("in-app reminders are generated for the owner, deduplicated, and isolated from other accounts", async () => {
  const dueSoon = new Date(Date.now() + 2 * 86400000).toISOString();
  const created = await request("/api/recurring-obligations", "POST", {
    title: "Fictional renewal reminder", category: "subscription", frequency: "monthly", nextDueDate: dueSoon,
  });
  assert.equal(created.status, 201);
  const item = await created.json();

  const first = await (await request("/api/notifications/generate-reminders", "POST", {})).json();
  const second = await (await request("/api/notifications/generate-reminders", "POST", {})).json();
  assert.equal(first.created, 1);
  assert.equal(second.created, 0);
  const ownerNotifications = await (await request("/api/notifications")).json();
  assert.equal(ownerNotifications.notifications.filter((n: any) => n.relatedId === item.id).length, 1);

  const ownerNotification = ownerNotifications.notifications.find((n: any) => n.relatedId === item.id);
  assert.equal((await request(`/api/notifications/${ownerNotification.id}/read`, "PATCH", {}, adminCookie)).status, 200);
  const stillUnread = await (await request("/api/notifications", "GET", undefined, cookie)).json();
  assert.equal(stillUnread.notifications.find((n: any) => n.id === ownerNotification.id).isRead, false);
  const otherAccount = await (await request("/api/notifications", "GET", undefined, adminCookie)).json();
  assert.equal(otherAccount.notifications.length, 0);
});

test("monitoring uses inclusive UTC calendar-day boundaries for deadlines and exit windows", async () => {
  const dayMs = 24 * 60 * 60 * 1000;
  const todayUtc = new Date();
  const startOfTodayUtc = Date.UTC(todayUtc.getUTCFullYear(), todayUtc.getUTCMonth(), todayUtc.getUTCDate());
  const dateAtOffset = (days: number) => new Date(startOfTodayUtc + days * dayMs);
  const offsets = [-1, 0, 3, 4, 14, 15];
  const [contract] = await db.insert(contracts).values({
    userId: adminId, name: "Fictional deadline boundary fixture", extractedText: source,
    status: "completed", analysis: analysis as any,
  }).returning();
  const [signed] = await db.insert(signedContracts).values({
    userId: adminId, contractId: contract.id, extractionStatus: "completed",
  }).returning();
  const obligations = await db.insert(contractObligations).values(offsets.map(days => ({
    signedContractId: signed.id,
    title: `Contract deadline ${days}`,
    type: "deadline",
    dueDate: dateAtOffset(days),
    status: "pending",
  }))).returning();
  const recurring = await db.insert(recurringObligations).values([
    ...offsets.map(days => ({
    userId: adminId,
    title: `Recurring deadline ${days}`,
    category: "subscription",
    frequency: "monthly",
    nextDueDate: dateAtOffset(days),
    exitWindowEnd: dateAtOffset(days),
    status: "active",
    })),
    {
      userId: adminId,
      title: "Exit window without a next due date",
      category: "subscription",
      frequency: "monthly",
      nextDueDate: null,
      exitWindowEnd: dateAtOffset(14),
      status: "active",
    },
    {
      userId: adminId,
      title: "Cancelled item with past exit window",
      category: "subscription",
      frequency: "monthly",
      nextDueDate: null,
      exitWindowEnd: dateAtOffset(-1),
      status: "cancelled",
    },
  ]).returning();

  try {
    const alerts = await (await request("/api/guardian-alerts", "GET", undefined, adminCookie)).json();
    const everyAlert = [...alerts.urgent, ...alerts.dueSoon, ...alerts.safe];
    const getItem = (itemType: string, title: string) => everyAlert.find((item: any) => item.itemType === itemType && item.title === title);

    assert.equal(getItem("contract_obligation", "Contract deadline -1").alertReason, "Overdue");
    assert.equal(getItem("contract_obligation", "Contract deadline 0").alertReason, "Due today");
    assert.equal(getItem("contract_obligation", "Contract deadline 3").alertReason, "Due in 3 days");
    assert.equal(getItem("contract_obligation", "Contract deadline 4").alertReason, "Due in 4 days");
    assert.equal(getItem("contract_obligation", "Contract deadline 14").alertReason, "Due in 14 days");
    assert.equal(getItem("contract_obligation", "Contract deadline 15").alertReason, "On track");

    assert.equal(getItem("recurring", "Recurring deadline -1").alertReason, "Overdue");
    assert.equal(getItem("recurring", "Recurring deadline 0").alertReason, "Due today");
    assert.equal(getItem("recurring", "Recurring deadline 3").alertReason, "Due in 3 days");
    assert.equal(getItem("recurring", "Recurring deadline 4").alertReason, "Due in 4 days");
    assert.equal(getItem("recurring", "Recurring deadline 14").alertReason, "Due in 14 days");
    assert.equal(getItem("recurring", "Recurring deadline 15").alertReason, "On track");

    assert.equal(getItem("exit_window", "Recurring deadline -1"), undefined);
    assert.equal(getItem("exit_window", "Recurring deadline 0").alertReason, "Exit window closes today");
    assert.equal(getItem("exit_window", "Recurring deadline 3").alertReason, "Exit window closes in 3 days");
    assert.equal(getItem("exit_window", "Recurring deadline 4").alertReason, "Exit window closes in 4 days");
    assert.equal(getItem("exit_window", "Recurring deadline 14").alertReason, "Exit window closes in 14 days");
    assert.equal(getItem("exit_window", "Recurring deadline 15"), undefined);
    assert.equal(getItem("recurring", "Exit window without a next due date").alertReason, "No due date set");
    assert.equal(getItem("exit_window", "Exit window without a next due date").alertReason, "Exit window closes in 14 days");
    assert.deepEqual(alerts.closedExitWindows.map((item: any) => item.title), ["Recurring deadline -1"]);
    assert.equal(alerts.closedExitWindows[0].itemType, "closed_exit_window");
    assert.equal(alerts.closedExitWindows[0].alertReason, "Cancellation window has closed");
    assert.equal(getItem("closed_exit_window", "Recurring deadline -1"), undefined,
      "Closed cancellation windows must not be mixed into upcoming alert groups");

    const digest = await (await request("/api/digest", "GET", undefined, adminCookie)).json();
    const dashboard = await (await request("/api/command-center", "GET", undefined, adminCookie)).json();
    assert.equal(digest.coverage.dueWithin14Days, 8);
    assert.equal(digest.coverage.undatedObligations, 1);
    assert.deepEqual(digest.coverage, dashboard.coverage);
    assert.equal(digest.urgentAlerts, 8);
    assert.equal(digest.dueSoonAlerts, 7);

    const upcoming = await (await request("/api/obligations/upcoming?days=3", "GET", undefined, adminCookie)).json();
    assert.deepEqual(new Set(upcoming.map((item: any) => item.title)), new Set([
      "Contract deadline 0", "Contract deadline 3",
    ]));

    const firstReminders = await (await request("/api/notifications/generate-reminders", "POST", {}, adminCookie)).json();
    const secondReminders = await (await request("/api/notifications/generate-reminders", "POST", {}, adminCookie)).json();
    assert.equal(firstReminders.created, 15);
    assert.equal(secondReminders.created, 0);

    const ownerNotifications = await (await request("/api/notifications", "GET", undefined, adminCookie)).json();
    const remindersForFixture = ownerNotifications.notifications.filter((notification: any) =>
      [...obligations, ...recurring].some(item => item.id === notification.relatedId),
    );
    assert.equal(remindersForFixture.length, 15);
    assert.ok(remindersForFixture.some((notification: any) => notification.message === "Overdue"));
    const otherOwnerNotifications = await (await request("/api/notifications", "GET", undefined, cookie)).json();
    assert.equal(otherOwnerNotifications.notifications.some((notification: any) =>
      [...obligations, ...recurring].some(item => item.id === notification.relatedId),
    ), false);
  } finally {
    const relatedIds = [...obligations, ...recurring].map(item => item.id);
    await db.delete(notifications).where(and(eq(notifications.userId, adminId), inArray(notifications.relatedId, relatedIds)));
    await db.delete(contractObligations).where(eq(contractObligations.signedContractId, signed.id));
    await db.delete(signedContracts).where(eq(signedContracts.id, signed.id));
    await db.delete(contracts).where(eq(contracts.id, contract.id));
    await db.delete(recurringObligations).where(inArray(recurringObligations.id, recurring.map(item => item.id)));
  }
});

test("signed-contract details and obligation extraction are isolated by account", async () => {
  const [contract] = await db.insert(contracts).values({
    userId: regularId, name: "Fictional signed contract", extractedText: source, status: "completed", analysis: analysis as any,
  }).returning();
  const [signed] = await db.insert(signedContracts).values({
    userId: regularId, contractId: contract.id, extractionStatus: "not_started",
  }).returning();
  assert.equal((await request(`/api/signed-contracts/${signed.id}`, "GET", undefined, adminCookie)).status, 404);
  assert.equal((await request(`/api/signed-contracts/${signed.id}/extract`, "POST", {}, adminCookie)).status, 404);
  const otherAccountList = await (await request("/api/signed-contracts", "GET", undefined, adminCookie)).json();
  assert.equal(otherAccountList.some((item: any) => item.id === signed.id), false);
});

test("obligation updates cannot transfer ownership or attach another account's contract", async () => {
  const [foreignContract] = await db.insert(contracts).values({
    userId: adminId, name: "Fictional private contract", extractedText: source, status: "completed", analysis: analysis as any,
  }).returning();
  const item = await (await request("/api/recurring-obligations", "POST", {
    title: "Fictional private reminder", category: "subscription", frequency: "monthly",
  })).json();
  assert.equal((await request(`/api/recurring-obligations/${item.id}`, "PATCH", { userId: adminId })).status, 400);
  assert.equal((await request(`/api/recurring-obligations/${item.id}`, "PATCH", { linkedContractId: foreignContract.id })).status, 404);
  assert.equal((await request("/api/recurring-obligations", "POST", {
    title: "Invalid link attempt", category: "subscription", frequency: "monthly", linkedContractId: foreignContract.id,
  })).status, 404);
  assert.equal((await request(`/api/recurring-obligations/${item.id}`, "PATCH", { title: "Cannot modify another account" }, adminCookie)).status, 404);
  assert.equal((await request(`/api/recurring-obligations/${item.id}`, "PATCH", { title: "Fictional updated reminder" })).status, 200);
  const saved = (await storage.getRecurringObligations(regularId)).find(o => o.id === item.id);
  assert.equal(saved?.userId, regularId);
  assert.equal(saved?.title, "Fictional updated reminder");

  const [ownedContract] = await db.insert(contracts).values({
    userId: regularId, name: "Fictional obligation source", extractedText: source, status: "completed", analysis: analysis as any,
  }).returning();
  const [ownedSigned] = await db.insert(signedContracts).values({ userId: regularId, contractId: ownedContract.id }).returning();
  const [foreignSigned] = await db.insert(signedContracts).values({ userId: adminId, contractId: foreignContract.id }).returning();
  const obligation = await storage.createObligation({ signedContractId: ownedSigned.id, title: "Fictional payment", type: "payment" });
  assert.equal((await request(`/api/obligations/${obligation.id}`, "PATCH", { signedContractId: foreignSigned.id })).status, 400);
  assert.equal((await request(`/api/obligations/${obligation.id}`, "PATCH", { status: "completed" }, adminCookie)).status, 404);
  assert.equal((await request(`/api/obligations/${obligation.id}`, "PATCH", { status: "completed" })).status, 200);
  const updated = (await storage.getObligations(ownedSigned.id, regularId)).find(o => o.id === obligation.id);
  assert.equal(updated?.status, "completed");
  assert.equal(updated?.signedContractId, ownedSigned.id);
});

test("completing one recurring occurrence advances its scheduled dates safely", async () => {
  const createdIds: number[] = [];
  const createFixture = async (values: Omit<Parameters<typeof storage.createRecurringObligation>[0], "userId">) => {
    const item = await storage.createRecurringObligation({ ...values, userId: adminId });
    createdIds.push(item.id);
    return item;
  };
  const monthly = await createFixture({
    title: "Fictional monthly occurrence",
    category: "subscription",
    frequency: "monthly",
    nextDueDate: new Date("2026-01-31T12:30:00.000Z"),
    exitWindowStart: new Date("2026-01-01T00:00:00.000Z"),
    exitWindowEnd: new Date("2026-01-15T23:00:00.000Z"),
    status: "active",
  });
  const unscheduled = await createFixture({
    title: "Fictional unscheduled occurrence",
    category: "subscription",
    frequency: "monthly",
    nextDueDate: null,
    status: "active",
  });
  const paused = await createFixture({
    title: "Fictional paused occurrence",
    category: "subscription",
    frequency: "monthly",
    nextDueDate: new Date("2026-01-31T12:30:00.000Z"),
    status: "paused",
  });
  const unsupported = await createFixture({
    title: "Fictional unsupported occurrence",
    category: "subscription",
    frequency: "daily",
    nextDueDate: new Date("2026-01-31T12:30:00.000Z"),
    status: "active",
  });

  try {
    const endpoint = `/api/recurring-obligations/${monthly.id}/complete`;
    const expectedDueDate = monthly.nextDueDate!.toISOString();
    assert.equal((await request(endpoint, "POST", { expectedDueDate }, cookie)).status, 404);
    assert.equal((await request(endpoint, "POST", {}, adminCookie)).status, 400);

    const response = await request(endpoint, "POST", { expectedDueDate }, adminCookie);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.completedDueDate, expectedDueDate);
    assert.equal(new Date(result.obligation.nextDueDate).toISOString(), "2026-02-28T12:30:00.000Z");
    assert.equal(new Date(result.obligation.exitWindowStart).toISOString(), "2026-02-01T00:00:00.000Z");
    assert.equal(new Date(result.obligation.exitWindowEnd).toISOString(), "2026-02-15T23:00:00.000Z");
    assert.equal((await request(endpoint, "POST", { expectedDueDate }, adminCookie)).status, 409,
      "A stale completion retry must not skip another cycle");
    assert.equal((await request(`/api/recurring-obligations/${unscheduled.id}/complete`, "POST", {
      expectedDueDate: new Date("2026-01-31T12:30:00.000Z").toISOString(),
    }, adminCookie)).status, 400);
    assert.equal((await request(`/api/recurring-obligations/${paused.id}/complete`, "POST", {
      expectedDueDate: paused.nextDueDate!.toISOString(),
    }, adminCookie)).status, 409);
    assert.equal((await request(`/api/recurring-obligations/${unsupported.id}/complete`, "POST", {
      expectedDueDate: unsupported.nextDueDate!.toISOString(),
    }, adminCookie)).status, 400);
  } finally {
    for (const id of createdIds) await storage.deleteRecurringObligation(id, adminId);
  }
});

test("favorites require contract ownership and incomplete assessments cannot be shared", async () => {
  const [owned] = await db.insert(contracts).values({
    userId: regularId, name: "Fictional incomplete share", extractedText: source, status: "completed", analysis: {} as any,
  }).returning();
  assert.equal((await request("/api/favorites", "POST", { contractId: owned.id }, adminCookie)).status, 404);
  assert.equal((await request("/api/share-links", "POST", { contractId: owned.id })).status, 409);
  assert.equal((await request("/api/favorites", "POST", { contractId: owned.id })).status, 201);
});
