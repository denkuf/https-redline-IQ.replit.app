import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { analysisResultSchema, type IndustryMode } from "@shared/schema";
import { isAssessmentComplete } from "@shared/assessment";

type Sample = {
  name: string;
  industryMode: IndustryMode;
  contractType: string;
  text: string;
  expectedSourceSpan: string;
  riskTitle: string;
};

const samples: Sample[] = [
  {
    name: "residential lease",
    industryMode: "rent_lease",
    contractType: "lease",
    text: [
      "This Residential Lease is between Fictional Housing LLC and Alex Example.",
      "The term begins January 1, 2027 and ends December 31, 2027.",
      "Tenant must pay a security deposit equal to three months of rent.",
      "Tenant pays rent of $1,400 on the first day of each month.",
    ].join(" "),
    expectedSourceSpan: "Tenant must pay a security deposit equal to three months of rent.",
    riskTitle: "Security deposit amount",
  },
  {
    name: "employment agreement",
    industryMode: "employment",
    contractType: "employment",
    text: [
      "Fictional Northstar Studio hires Jordan Sample as a product designer.",
      "The annual salary is $82,000, paid in equal monthly installments.",
      "Employee assigns to Employer all inventions created during employment, including personal projects developed on the employee's own time.",
      "Either party may end employment with two weeks of written notice.",
    ].join(" "),
    expectedSourceSpan: "Employee assigns to Employer all inventions created during employment, including personal projects developed on the employee's own time.",
    riskTitle: "Broad invention assignment",
  },
  {
    name: "professional services agreement",
    industryMode: "freelance",
    contractType: "service",
    text: [
      "Fictional Cedar Design will create a four-page website for Example Bakery.",
      "The fixed project fee is $6,000, payable in two installments.",
      "Client shall pay invoices within 90 days after receipt and acceptance.",
      "The parties may terminate this agreement on 30 days' written notice.",
    ].join(" "),
    expectedSourceSpan: "Client shall pay invoices within 90 days after receipt and acceptance.",
    riskTitle: "Extended payment period",
  },
  {
    name: "software subscription",
    industryMode: "saas_subscription",
    contractType: "subscription",
    text: [
      "Fictional Papertrail provides account-management software to Example Workshop.",
      "The subscription costs $40 per month and renews for successive one-year terms.",
      "Customer must provide 90 days' written notice before renewal to avoid an automatic one-year renewal.",
      "Customer may export account data as a CSV file while the subscription is active.",
    ].join(" "),
    expectedSourceSpan: "Customer must provide 90 days' written notice before renewal to avoid an automatic one-year renewal.",
    riskTitle: "Long renewal notice",
  },
];

function clausesFor(text: string): string[] {
  return (text.match(/[^.!?\n]+[.!?]?/g) || [text])
    .map(clause => clause.trim())
    .filter(Boolean);
}

function completionFor(sample: Sample, invalidCitation = false) {
  const sourceClauses = clausesFor(sample.text);
  const sourceClauseId = sourceClauses.indexOf(sample.expectedSourceSpan) + 1;
  assert.ok(sourceClauseId > 0, `${sample.name}: expected evidence must be a source sentence`);
  return {
    summary: {
      whatItIs: `A fictional ${sample.contractType} agreement with stated parties and terms.`,
      partiesInvolved: ["Fictional provider", "Example customer"],
      userObligations: ["Follow the stated agreement terms."],
      otherPartyObligations: ["Provide the stated product or service."],
      datesAndTerms: "The term and payment details appear in the supplied text.",
    },
    keyTerms: [{ category: "Term", value: "A term stated in the fictional source" }],
    riskFlags: [{
      title: sample.riskTitle,
      severity: "High",
      explanation: "This stated term may limit the signer's choices or increase their obligations.",
      // The analysis server must replace this model-supplied text with the
      // exact source clause identified by sourceClauseId.
      clauseQuote: "Untrusted model-supplied quotation that must not be returned.",
      clauseReference: "Relevant term",
      confidence: 0.8,
      isStandard: false,
      unusualNote: "The stated term is worth reviewing against the signer's needs.",
      sourceClauseId: invalidCitation ? sourceClauses.length + 1 : sourceClauseId,
    }],
    missingClauses: [],
    verdict: {
      riskScore: 55,
      verdict: "High Risk",
      topRisks: [{ title: sample.riskTitle, clauseReference: "Relevant term", severity: "High" }],
      negotiationPriorities: ["Review the stated term."],
      reasoning: "The score reflects the specific term identified in the fictional source.",
    },
    contractType: sample.contractType,
  };
}

let responseMode: "valid" | "invalid-citation" | "empty" | "malformed" | "truncated" | "provider-error" = "valid";
let activeSample = samples[0];
let fakeProvider: Server;
const previousApiKey = process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
const previousBaseUrl = process.env.AI_INTEGRATIONS_OPENAI_BASE_URL;

fakeProvider = createServer((request, response) => {
  if (request.method !== "POST" || request.url !== "/chat/completions") {
    response.writeHead(404).end();
    return;
  }

  if (responseMode === "provider-error") {
    response.writeHead(503, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: { message: "Fictional provider unavailable." } }));
    return;
  }

  const content = responseMode === "empty" ? "{}"
    : responseMode === "malformed" ? "{not-json"
    : JSON.stringify(completionFor(activeSample, responseMode === "invalid-citation"));
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify({
    id: "offline-contract-evaluation",
    object: "chat.completion",
    created: 0,
    model: "offline-fixture",
    choices: [{
      index: 0,
      message: { role: "assistant", content },
      finish_reason: responseMode === "truncated" ? "length" : "stop",
    }],
  }));
});

await new Promise<void>((resolve, reject) => {
  fakeProvider.once("error", reject);
  fakeProvider.listen(0, "127.0.0.1", resolve);
});
process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "offline-evaluation-key";
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = `http://127.0.0.1:${(fakeProvider.address() as AddressInfo).port}`;
const { analyzeContract } = await import("./ai");

after(async () => {
  fakeProvider.closeAllConnections();
  await new Promise<void>(resolve => fakeProvider.close(() => resolve()));
  if (previousApiKey === undefined) delete process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
  else process.env.AI_INTEGRATIONS_OPENAI_API_KEY = previousApiKey;
  if (previousBaseUrl === undefined) delete process.env.AI_INTEGRATIONS_OPENAI_BASE_URL;
  else process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = previousBaseUrl;
});

test("fictional lease, employment, services, and subscription samples return complete grounded analyses", async () => {
  for (const sample of samples) {
    activeSample = sample;
    responseMode = "valid";
    const result = await analyzeContract(sample.text, sample.industryMode);
    assert.equal(analysisResultSchema.safeParse(result).success, true, sample.name);
    assert.equal(isAssessmentComplete(result, sample.text), true, sample.name);
    assert.equal(result.contractType, sample.contractType, sample.name);
    assert.equal(result.riskFlags.length, 1, sample.name);
    assert.equal(result.riskFlags[0].title, sample.riskTitle, sample.name);
    assert.equal(result.riskFlags[0].clauseQuote, sample.expectedSourceSpan, sample.name);
    assert.ok(sample.text.includes(result.riskFlags[0].clauseQuote), sample.name);
  }
});

test("an invalid source citation fails instead of returning a fabricated quotation", async () => {
  activeSample = samples[0];
  responseMode = "invalid-citation";
  await assert.rejects(
    analyzeContract(activeSample.text, activeSample.industryMode),
    /Analysis incomplete—no assessment available/,
  );
});

test("empty, malformed, truncated, and unavailable provider responses remain explicit failures", async () => {
  activeSample = samples[1];
  for (const failure of ["empty", "malformed", "truncated", "provider-error"] as const) {
    responseMode = failure;
    await assert.rejects(analyzeContract(activeSample.text, activeSample.industryMode), undefined, failure);
  }
});
