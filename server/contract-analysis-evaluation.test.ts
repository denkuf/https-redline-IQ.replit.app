import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { analysisResultSchema } from "@shared/schema";
import { isAssessmentComplete } from "@shared/assessment";
import { contractEvaluationSamples as samples } from "./contract-analysis-evaluation-fixtures";

type Sample = (typeof samples)[number] & {
  expectedSourceSpans?: string[];
  expectedChunkSourceSpans?: string[];
};

const boundarySourceSpans = [
  "The provider must retain transaction records for seven years after account closure.",
  "The customer may terminate immediately if the provider discloses confidential information.",
];
const finalChunkSourceSpan = "The fictional provider must reimburse Example Client for losses caused by unauthorized disclosure of customer records.";
let longContractText = "Fictional Meridian Services and Example Client enter this fictional services agreement.";
while (longContractText.length < 14_800) {
  longContractText += " Routine administrative provisions apply as written.";
}
longContractText += ` ${boundarySourceSpans.join(" ")}`;
while (longContractText.length < 52_000) {
  longContractText += " Routine administrative provisions apply as written.";
}
longContractText += ` ${finalChunkSourceSpan}`;

const longSample: Sample = {
  name: "long fictional services agreement",
  industryMode: "freelance",
  contractType: "service",
  text: longContractText,
  expectedSourceSpan: boundarySourceSpans[0],
  expectedSourceSpans: [...boundarySourceSpans, finalChunkSourceSpan],
  expectedChunkSourceSpans: [
    boundarySourceSpans[0],
    boundarySourceSpans[1],
    boundarySourceSpans[0],
    finalChunkSourceSpan,
  ],
  riskTitle: "Boundary term",
};

function clausesFor(text: string): string[] {
  return (text.match(/[^.!?\n]+[.!?]?/g) || [text])
    .map(clause => clause.trim())
    .filter(Boolean);
}

function completionFor(
  sample: Sample,
  sourceClauses = clausesFor(sample.text),
  preferredSourceSpan = sample.expectedSourceSpan,
  partNumber?: number,
  invalidCitation = false,
) {
  const preferredIndex = sourceClauses.indexOf(preferredSourceSpan);
  const sourceClauseId = (preferredIndex >= 0
    ? preferredIndex
    : sourceClauses.findIndex(clause => clause.length >= 10 && !/^\[PART \d+ OF \d+\]$/.test(clause))) + 1;
  assert.ok(sourceClauseId > 0, `${sample.name}: response must cite a source sentence`);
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
      title: sample.expectedSourceSpans ? `${sample.riskTitle} ${partNumber ?? 1}` : sample.riskTitle,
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

let responseMode: "valid" | "invalid-citation" | "empty" | "malformed" | "truncated" | "provider-error" | "chunk-incomplete" = "valid";
let activeSample = samples[0];
let fakeProvider: Server;
const previousApiKey = process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
const previousBaseUrl = process.env.AI_INTEGRATIONS_OPENAI_BASE_URL;

fakeProvider = createServer((request, response) => {
  if (request.method !== "POST" || request.url !== "/chat/completions") {
    response.writeHead(404).end();
    return;
  }

  let requestBody = "";
  request.on("data", chunk => { requestBody += chunk; });
  request.on("end", () => {
    if (responseMode === "provider-error") {
      response.writeHead(503, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: { message: "Fictional provider unavailable." } }));
      return;
    }

    const requestPayload = JSON.parse(requestBody);
    const userPrompt = requestPayload.messages?.find((message: { role: string }) => message.role === "user")?.content || "";
    const partNumber = Number(userPrompt.match(/\[PART (\d+) OF \d+\]/)?.[1]) || undefined;
    const evidenceIndex = userPrompt.match(/SOURCE EVIDENCE INDEX:\n([\s\S]*?)\nFor EVERY riskFlag/)?.[1] || "";
    const sourceClauses = [...evidenceIndex.matchAll(/^\[(\d+)\] (.*)$/gm)].map(match => match[2]);
    const preferredSourceSpan = activeSample.expectedChunkSourceSpans?.[Math.max(0, (partNumber || 1) - 1)]
      || activeSample.expectedSourceSpan;
    const isIncompleteChunk = responseMode === "chunk-incomplete" && partNumber === 2;
    const content = isIncompleteChunk || responseMode === "empty" ? "{}"
      : responseMode === "malformed" ? "{not-json"
      : userPrompt.includes("You are a contract risk validator")
        ? JSON.stringify({ confirmedScore: 55, adjustmentReason: null, scoreUncertain: false })
      : JSON.stringify(completionFor(
        activeSample,
        sourceClauses.length ? sourceClauses : undefined,
        preferredSourceSpan,
        partNumber,
        responseMode === "invalid-citation",
      ));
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

test("long chunked analysis keeps boundary quotes exact in the complete source", async () => {
  assert.ok(longSample.text.length > 45_000, "fixture must exercise chunked analysis");
  assert.ok(longSample.text.indexOf(finalChunkSourceSpan) > 50_000, "fixture must place the distinct clause near its final chunk");
  activeSample = longSample;
  responseMode = "valid";

  const result = await analyzeContract(longSample.text, longSample.industryMode);

  assert.equal(analysisResultSchema.safeParse(result).success, true);
  assert.equal(isAssessmentComplete(result, longSample.text), true);
  for (const flag of result.riskFlags) {
    assert.ok(longSample.text.includes(flag.clauseQuote), `quote must occur exactly in full source: ${flag.clauseQuote}`);
  }
  for (const expectedSpan of boundarySourceSpans) {
    assert.ok(result.riskFlags.some(flag => flag.clauseQuote === expectedSpan), `expected boundary quote: ${expectedSpan}`);
  }
});

test("an incomplete response from a long-contract chunk remains an explicit failure", async () => {
  activeSample = longSample;
  responseMode = "chunk-incomplete";

  await assert.rejects(
    analyzeContract(longSample.text, longSample.industryMode),
    /Analysis incomplete/,
  );
});
