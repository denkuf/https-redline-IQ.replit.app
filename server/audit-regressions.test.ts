import test from "node:test";
import assert from "node:assert/strict";
import { validateCompletion } from "./aiResponse";
import { isAssessmentComplete, assessedContract, assessedRiskScore } from "@shared/assessment";
import { coverageState } from "@shared/monitoring";
import { screenshotResultSchema, chatResultSchema, negotiationResultSchema, emergencyResultSchema } from "@shared/aiResults";
import { encryptConfig, decryptConfig } from "./configCipher";

const source = "Vendor may raise prices without limit. Customer must give 90 days notice to cancel.";
export const goodAnalysis = {
  summary: { whatItIs: "A recurring services contract", partiesInvolved: ["Vendor", "Customer"], userObligations: ["Give notice"], otherPartyObligations: [] },
  keyTerms: [{ category: "Notice", value: "90 days" }],
  riskFlags: [{ title: "Unrestricted increases", severity: "High", explanation: "The vendor can raise prices without a contractual cap.", clauseQuote: "Vendor may raise prices without limit.", clauseReference: "Pricing", confidence: 0.95 }],
  verdict: { riskScore: 85, verdict: "High Risk", topRisks: [], negotiationPriorities: [], reasoning: "Uncapped price increases and extended notice restrict the customer's choices." },
};
test("rejects empty, truncated, refused, and malformed completions", () => {
  const response = (content: string | null, finish_reason = "stop", refusal: string | null = null) => ({ choices: [{ finish_reason, message: { content, refusal } }] }) as any;
  for (const value of [response(null), response(""), response("{}"), response("{bad"), response('{"summary":"cut"}', "length"), response("{}", "stop", "Refused")]) {
    assert.throws(() => validateCompletion(value, true), /incomplete/i);
  }
  assert.equal(validateCompletion(response('{"response":"A useful reply"}'), true), '{"response":"A useful reply"}');
});
test("requires grounded complete assessments but permits a genuinely assessed zero flags", () => {
  assert.equal(isAssessmentComplete({}), false);
  assert.equal(isAssessmentComplete({ summary: { whatItIs: "Unable to determine contract type" }, keyTerms: [], riskFlags: [] }), false);
  assert.equal(isAssessmentComplete(goodAnalysis, source), true);
  assert.equal(isAssessmentComplete(goodAnalysis, "An unrelated agreement."), false);
  assert.equal(isAssessmentComplete({ ...goodAnalysis, riskFlags: [], verdict: { ...goodAnalysis.verdict, riskScore: 0 } }, source), true);
  assert.equal(isAssessmentComplete({ ...goodAnalysis, verdict: undefined }), false);
  assert.equal(isAssessmentComplete({
    ...goodAnalysis,
    riskFlags: [{ ...goodAnalysis.riskFlags[0], explanation: "A price cap is not specified, so the vendor may raise prices without limit." }],
    verdict: { ...goodAnalysis.verdict, reasoning: "The price cap is not specified and lengthy notice restricts cancellation." },
  }, source), true);
  assert.equal(isAssessmentComplete({ ...goodAnalysis, summary: { ...goodAnalysis.summary, whatItIs: "Unknown contract" } }, source), false);
});
test("legacy empty results and abandoned jobs cannot look completed", () => {
  const contract: any = { status: "completed", analysis: {}, extractedText: source, createdAt: new Date(), analysedAt: null };
  assert.equal(assessedContract(contract).status, "error");
  assert.equal(assessedContract({ ...contract, status: "analyzing", createdAt: new Date(0) }).status, "error");
  assert.equal(assessedRiskScore([contract]), null);
  assert.equal(assessedRiskScore([]), null);
  assert.equal(assessedRiskScore([{ ...contract, analysis: goodAnalysis }]), 15);
});
test("feature schemas reject empty objects instead of displaying success", () => {
  for (const schema of [screenshotResultSchema, chatResultSchema, negotiationResultSchema, emergencyResultSchema]) {
    assert.equal(schema.safeParse({}).success, false);
  }
  assert.equal(chatResultSchema.safeParse({ response: "" }).success, false);
  assert.equal(negotiationResultSchema.safeParse({ strategy: "Ask for a cap", replies: [] }).success, false);
  assert.equal(emergencyResultSchema.safeParse({ relevantContracts: [], relevantClauses: [], immediateSteps: [], lawyerSummary: "Ask counsel" }).success, false);
});
test("monitoring distinguishes missing coverage, no tracked items, and nothing due", () => {
  const base = { signedContracts: 0, extractedContracts: 0, unextractedContracts: 0, trackedObligations: 0, undatedObligations: 0, manualItems: 0, dueWithin14Days: 0 };
  assert.equal(coverageState(base), "no_signed_contracts");
  assert.equal(coverageState({ ...base, signedContracts: 1, unextractedContracts: 1 }), "extraction_incomplete");
  assert.equal(coverageState({ ...base, signedContracts: 1, extractedContracts: 1 }), "no_obligations");
  assert.equal(coverageState({ ...base, manualItems: 1 }), "tracked_no_upcoming");
  assert.equal(coverageState({ ...base, manualItems: 1, dueWithin14Days: 1 }), "upcoming");
});
test("SMTP credentials are authenticated encrypted data, not plaintext", () => {
  const config = { SMTP_PASS: "fictional-test-password", SMTP_USER: "test@example.invalid" };
  const value = encryptConfig(config, "a-fixed-test-secret");
  assert.ok(!value.includes(config.SMTP_PASS));
  assert.ok(!value.includes(config.SMTP_USER));
  assert.deepEqual(decryptConfig(value, "a-fixed-test-secret"), config);
  assert.throws(() => decryptConfig(value, "wrong-secret"));
  assert.throws(() => encryptConfig(config, ""));
});
