import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { analysisResultSchema } from "@shared/schema";
import { isAssessmentComplete } from "@shared/assessment";
import { contractEvaluationSamples as samples } from "./contract-analysis-evaluation-fixtures";
import { prepareClauseForAnalysis, splitSourceClauses } from "./source-clauses";

type Sample = (typeof samples)[number] & {
  expectedSourceSpans?: string[];
  expectedChunkSourceSpans?: string[];
  longClauseBoundary?: boolean;
  riskExplanation?: string;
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
    "Routine administrative provisions apply as written.",
    finalChunkSourceSpan,
  ],
  riskTitle: "Boundary term",
};

const administrativeSentence = "Routine administrative provisions apply as written.";
let longBoundaryClause = "The fictional provider may impose a service suspension if Example Client fails to pay an undisputed invoice after written notice and a thirty-day cure period";
while (longBoundaryClause.length < 3_300) {
  longBoundaryClause += ", and during the service suspension the provider will preserve transaction records and continue maintaining account access logs for Example Client";
}
longBoundaryClause += ".";

const longBoundaryClauseStart = 12_000;
let textBeforeLongClause = "";
while (textBeforeLongClause.length + administrativeSentence.length + 1 <= longBoundaryClauseStart) {
  textBeforeLongClause += `${administrativeSentence}\n`;
}
textBeforeLongClause += " ".repeat(longBoundaryClauseStart - textBeforeLongClause.length);

let longBoundaryContractText = `${textBeforeLongClause}${longBoundaryClause}\n`;
while (longBoundaryContractText.length < 52_000) {
  longBoundaryContractText += `${administrativeSentence}\n`;
}
longBoundaryContractText += finalChunkSourceSpan;

const longClauseBoundarySample: Sample = {
  name: "long fictional clause crossing a chunk boundary",
  industryMode: "freelance",
  contractType: "service",
  text: longBoundaryContractText,
  expectedSourceSpan: longBoundaryClause,
  expectedChunkSourceSpans: [
    longBoundaryClause,
    longBoundaryClause,
    administrativeSentence,
    finalChunkSourceSpan,
  ],
  longClauseBoundary: true,
  riskTitle: "Service suspension",
};

function clausesFor(text: string): string[] {
  return splitSourceClauses(text);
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
      title: sample.longClauseBoundary
        ? preferredSourceSpan.includes("service suspension")
          ? "Service suspension"
          : preferredSourceSpan === administrativeSentence
            ? "Administrative provisions"
            : "Unauthorized disclosure reimbursement"
        : sample.expectedChunkSourceSpans
        ? `${partNumber === 2 ? "Immediate termination right" : partNumber === 3 ? "Administrative provisions" : partNumber === 4 ? "Unauthorized disclosure reimbursement" : "Transaction record retention"} ${partNumber ?? 1}`
        : sample.expectedSourceSpans
          ? `${partNumber === 2 ? "Immediate termination right" : "Transaction record retention"} ${partNumber ?? 1}`
        : sample.riskTitle,
      severity: "High",
      explanation: sample.riskExplanation || (sample.expectedMissingClause
        ? "The agreement does not include confidentiality protections, leaving shared business information without stated safeguards."
        : "This stated term may limit the signer's choices or increase their obligations."),
      // The analysis server must replace this model-supplied text with the
      // exact source clause identified by sourceClauseId.
      clauseQuote: "Untrusted model-supplied quotation that must not be returned.",
      clauseReference: "Relevant term",
      confidence: 0.8,
      isStandard: false,
      unusualNote: "The stated term is worth reviewing against the signer's needs.",
      sourceClauseId: invalidCitation ? sourceClauses.length + 1 : sourceClauseId,
    }],
    missingClauses: sample.expectedMissingClause ? [{
      clauseName: sample.expectedMissingClause,
      whyItMatters: "Without confidentiality protections, shared business information may not be protected.",
      severity: "High",
      sampleLanguage: "Keep shared business information confidential.",
    }] : [],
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

let responseMode: "valid" | "invalid-citation" | "unsupported-citation" | "reanalysis" | "normalized-reanalysis" | "many-normalized-reanalysis" | "unsupported-reanalysis" | "empty" | "malformed" | "truncated" | "provider-error" | "chunk-incomplete" | "boundary-unsupported" | "overlap-duplicate" | "late-score" | "chunk-cancel" | "invalid-coverage" | "drifted-service-type" = "valid";
let activeSample: Sample = samples[0];
const receivedEvidence: string[][] = [];
const receivedAnalysisPrompts: string[] = [];
const receivedScorePrompts: string[] = [];
let cancelledChunkResponses = 0;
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
    if (requestPayload.messages?.some((message: { content: string }) => message.content.includes("missing-protection coverage reviewer"))) {
      const candidates = JSON.parse(userPrompt.match(/CANDIDATE PROTECTIONS:\n([\s\S]*?)\n\nSOURCE CLAUSES:/)?.[1] || "[]");
      const sourceClauses = (userPrompt.split("SOURCE CLAUSES:\n")[1] || "").split("\n\nReturn one check")[0]
        .split(/\n(?=\[\d+\] )/).map((entry: string) => entry.replace(/^\[\d+\] /, ""));
      const presentIndex = sourceClauses.findIndex((clause: string) =>
        clause.includes("shall protect confidential information"));
      const checks = candidates.map((candidate: { id: number }) => ({
        candidateId: candidate.id,
        present: presentIndex >= 0,
        sourceClauseIds: presentIndex >= 0 ? [presentIndex + 1] : [],
      }));
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        choices: [{
          index: 0,
          message: { role: "assistant", content: JSON.stringify({ checks: responseMode === "invalid-coverage" ? [] : checks }) },
          finish_reason: "stop",
        }],
      }));
      return;
    }
    const partNumber = Number(userPrompt.match(/\[PART (\d+) OF \d+\]/)?.[1]) || undefined;
    const evidenceIndex = userPrompt.match(/SOURCE EVIDENCE INDEX:\n([\s\S]*?)\nFor EVERY riskFlag/)?.[1] || "";
    const sourceClauses = evidenceIndex
      .split(/\n(?=\[\d+\] )/)
      .map(entry => entry.replace(/^\[\d+\] /, ""));
    if (evidenceIndex) {
      receivedEvidence.push(sourceClauses);
      receivedAnalysisPrompts.push(userPrompt);
    }
    if (responseMode === "chunk-cancel" && partNumber === 2) {
      response.writeHead(503, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: { message: "Fictional chunk provider failure." } }));
      return;
    }
    const preferredSourceSpan = responseMode === "overlap-duplicate" && sourceClauses.includes(boundarySourceSpans[0])
      ? boundarySourceSpans[0]
      : activeSample.longClauseBoundary
      ? sourceClauses.find(clause => clause === activeSample.expectedSourceSpan)
        || sourceClauses.find(clause => clause === finalChunkSourceSpan)
        || administrativeSentence
      : activeSample.expectedChunkSourceSpans?.[Math.max(0, (partNumber || 1) - 1)]
      || activeSample.expectedSourceSpans?.[Math.max(0, (partNumber || 1) - 1)]
      || activeSample.expectedSourceSpan;
    const isIncompleteChunk = responseMode === "chunk-incomplete" && partNumber === 2;
    const isReanalysis = userPrompt.includes("Based on the user's answers to clarifying questions");
    const reanalysisContent = () => {
      const sourceTextClauses = clausesFor(activeSample.text);
      const response = completionFor(activeSample, sourceTextClauses, activeSample.expectedSourceSpan);
      response.riskFlags[0].clauseQuote = responseMode === "unsupported-reanalysis"
        ? sourceTextClauses.find(clause => clause !== activeSample.expectedSourceSpan) || activeSample.expectedSourceSpan
        : responseMode === "normalized-reanalysis"
          ? prepareClauseForAnalysis(activeSample.expectedSourceSpan)
          : activeSample.expectedSourceSpan;
      if (responseMode === "many-normalized-reanalysis" && activeSample.expectedSourceSpans?.length) {
        const templateFlag = response.riskFlags[0];
        response.riskFlags = activeSample.expectedSourceSpans.map((clause, index) => ({
          ...templateFlag,
          title: `Account term ${index + 1}`,
          clauseQuote: prepareClauseForAnalysis(clause),
        }));
      }
      return JSON.stringify(response);
    };
    const content = isIncompleteChunk || responseMode === "empty" ? "{}"
      : responseMode === "malformed" ? "{not-json"
      : userPrompt.includes("You are a contract risk validator")
        ? (() => {
          receivedScorePrompts.push(userPrompt);
          const confirmedScore = responseMode === "late-score" && userPrompt.includes(finalChunkSourceSpan) ? 70 : 55;
          return JSON.stringify({ confirmedScore, adjustmentReason: confirmedScore === 70 ? "A high-risk provision appears near the end." : null, scoreUncertain: false });
        })()
      : isReanalysis ? reanalysisContent()
      : JSON.stringify((() => {
        const completion = completionFor(
          activeSample,
          sourceClauses.length ? sourceClauses : undefined,
          responseMode === "unsupported-citation"
            ? sourceClauses.find(clause => clause !== preferredSourceSpan) || preferredSourceSpan
            : preferredSourceSpan,
          partNumber,
          responseMode === "invalid-citation",
        );
        if (responseMode === "overlap-duplicate" && sourceClauses.includes(boundarySourceSpans[0])) {
          completion.riskFlags[0].title = "Transaction records";
          completion.riskFlags[0].clauseReference = `Chunk ${partNumber} reference`;
        }
        if (responseMode === "drifted-service-type") completion.contractType = "freelance";
        if (responseMode === "boundary-unsupported" && sourceClauses.includes(activeSample.expectedSourceSpan)) {
          completion.riskFlags[0].title = "Worldwide noncompetition restriction";
          completion.riskFlags[0].explanation = "Worldwide noncompetition prevents competing employment.";
        }
        return completion;
      })());
    const responseBody = JSON.stringify({
      id: "offline-contract-evaluation",
      object: "chat.completion",
      created: 0,
      model: "offline-fixture",
      choices: [{
        index: 0,
        message: { role: "assistant", content },
        finish_reason: responseMode === "truncated" ? "length" : "stop",
      }],
    });
    if (responseMode === "chunk-cancel" && partNumber === 1) {
      const timer = setTimeout(() => {
        if (!response.destroyed) {
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end(responseBody);
        }
      }, 500);
      response.on("close", () => {
        if (!response.writableEnded) {
          cancelledChunkResponses++;
          clearTimeout(timer);
        }
      });
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(responseBody);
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
  for (const sample of samples.filter(sample => !sample.expectedMissingClause)) {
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

test("professional-services classification stays stable when the provider labels it freelance", async () => {
  activeSample = samples.find(sample => sample.name === "professional services agreement")!;
  responseMode = "drifted-service-type";
  const result = await analyzeContract(activeSample.text, activeSample.industryMode);
  assert.equal(result.contractType, "service");
});

test("equivalent legal terminology stays grounded while unrelated citations still fail", async () => {
  const cases = [
    {
      clause: "Customer shall hold Provider harmless for claims brought by third parties.",
      title: "Indemnification burden", explanation: "Indemnification increases financial obligations.",
    },
    {
      clause: "Customer may rescind the arrangement on ninety days of written notice.",
      title: "Cancellation restriction", explanation: "Cancellation requires extended notice.",
    },
    {
      clause: "Provider shall keep customer information confidential for ten years.",
      title: "Nondisclosure burden", explanation: "Nondisclosure obligations continue for a decade.",
    },
  ];
  for (const entry of cases) {
    activeSample = {
      name: "equivalent legal wording", industryMode: "general", contractType: "service",
      text: `${entry.clause} Services start on the first business day.`,
      expectedSourceSpan: entry.clause, riskTitle: entry.title, riskExplanation: entry.explanation,
    };
    responseMode = "valid";
    const result = await analyzeContract(activeSample.text, activeSample.industryMode);
    assert.equal(result.riskFlags[0].clauseQuote, entry.clause);
    responseMode = "unsupported-citation";
    await assert.rejects(analyzeContract(activeSample.text, activeSample.industryMode), /does not support risk/);
  }
});

const punctuationClauses = [
  "Example Inc. must pay a late fee of 2.5% under Sec. 3.2 of this agreement.",
  "Example Ltd. must pay invoices under Art. 4 and para. 2 within 30 days.",
  "Dr. Example must pay invoice No. 12 in the U.S. currency specified here.",
  "Customer must pay additional charges, e.g. shipping and taxes, i.e. costs incurred on delivery.",
  "Customer must pay costs in Example v. Provider under the stated indemnity.",
  "Alex J. Example must pay charges under 15 U.S.C. 1 and 12 C.F.R. 3.2 by 5 p.m. local time.",
];

test("legal abbreviations and decimal numbers preserve exact complete evidence clauses", async () => {
  for (const clause of punctuationClauses) {
    const text = `This fictional services agreement concerns Example Client.\n${clause} Customer may terminate on thirty days' notice.`;
    assert.deepEqual(splitSourceClauses(text), [
      "This fictional services agreement concerns Example Client.",
      clause,
      "Customer may terminate on thirty days' notice.",
    ]);
    activeSample = {
      name: "punctuation fixture", industryMode: "freelance", contractType: "service",
      text, expectedSourceSpan: clause, riskTitle: "Payment costs",
    };
    responseMode = "valid";
    const result = await analyzeContract(text, activeSample.industryMode);
    assert.equal(result.riskFlags[0].clauseQuote, clause);
    assert.equal(isAssessmentComplete(result, text), true);
    responseMode = "reanalysis";
    const updated = await (await import("./ai")).reanalyzeWithAnswers(text, result, {});
    assert.equal(updated.riskFlags[0].clauseQuote, clause);
  }
});

test("real sentence endings, closing quotes, and numbered lines remain boundaries", () => {
  assert.deepEqual(splitSourceClauses('[PART 1 OF 2]\nServices are provided by Example Inc. Customer must pay $2.50.\n"Customer must pay late fees." Customer may terminate!'), [
    "Services are provided by Example Inc.",
    "Customer must pay $2.50.",
    '"Customer must pay late fees."',
    "Customer may terminate!",
  ]);
});

test("wrapped evidence preserves exact source while blank paragraphs and numbered items stay separate", async () => {
  const wrappedClause = "The provider will retain\ncustomer records for seven years.";
  const text = [
    wrappedClause,
    "",
    "This policy applies to all accounts",
    "",
    "This separate policy applies to billing",
    "",
    "1. Customer must give written notice",
    "2. Provider must respond within ten days.",
    "a) Customer may end the service after notice.",
    "b. Provider must refund unused prepaid fees.",
    "• Customer must keep account records.",
    "- Provider must protect customer data.",
  ].join("\n");
  const expectedClauses = [
    wrappedClause,
    "This policy applies to all accounts",
    "This separate policy applies to billing",
    "1. Customer must give written notice",
    "2. Provider must respond within ten days.",
    "a) Customer may end the service after notice.",
    "b. Provider must refund unused prepaid fees.",
    "• Customer must keep account records.",
    "- Provider must protect customer data.",
  ];

  assert.deepEqual(splitSourceClauses(text), expectedClauses);
  for (const clause of expectedClauses) {
    assert.ok(text.includes(clause), `evidence must remain an exact source substring: ${clause}`);
  }

  activeSample = {
    name: "wrapped PDF evidence",
    industryMode: "freelance",
    contractType: "service",
    text,
    expectedSourceSpan: wrappedClause,
    riskTitle: "Record retention",
  };
  responseMode = "valid";
  const result = await analyzeContract(text, activeSample.industryMode);
  assert.equal(result.riskFlags[0].clauseQuote, wrappedClause);
  assert.ok(text.includes(result.riskFlags[0].clauseQuote));
  for (const clause of expectedClauses.slice(3)) {
    activeSample = {
      name: "separate list evidence", industryMode: "general", contractType: "service",
      text, expectedSourceSpan: clause, riskTitle: `Review: ${clause}`,
    };
    const listResult = await analyzeContract(text, activeSample.industryMode);
    assert.equal(listResult.riskFlags[0].clauseQuote, clause);
    assert.ok(text.includes(listResult.riskFlags[0].clauseQuote));
  }
});

test("hyphenated PDF line wraps are readable to analysis and restored to exact quotes", async () => {
  const originalClause = "The non-\ncompete term may increase the customer's obligations.";
  activeSample = {
    name: "hyphenated PDF source",
    industryMode: "employment",
    contractType: "employment",
    text: originalClause,
    expectedSourceSpan: originalClause,
    riskTitle: "Non-compete obligation",
  };
  receivedEvidence.length = 0;
  receivedAnalysisPrompts.length = 0;
  responseMode = "valid";

  const result = await analyzeContract(originalClause, activeSample.industryMode);
  assert.equal(result.riskFlags[0].clauseQuote, originalClause);
  assert.ok(receivedEvidence[0].includes("The non-compete term may increase the customer's obligations."));
  assert.ok(receivedAnalysisPrompts[0].includes("Each ID maps to the exact original clause"));

  responseMode = "normalized-reanalysis";
  const updated = await (await import("./ai")).reanalyzeWithAnswers(originalClause, result, {});
  assert.equal(updated.riskFlags[0].clauseQuote, originalClause);
  assert.ok(originalClause.includes(updated.riskFlags[0].clauseQuote));
});

test("citation-dense long contracts keep each complete clause in a bounded analysis request", async () => {
  const denseClauses = Array.from({ length: 1_200 }, (_, index) =>
    `Sec. 3.2 sets account terms and imposes a 2.5% fee for account ${index + 1}.`,
  );
  const text = denseClauses.join("\n");
  assert.ok(text.length > 45_000, "fixture must exercise chunked analysis");
  activeSample = {
    name: "citation-dense fictional contract",
    industryMode: "freelance",
    contractType: "service",
    text,
    expectedSourceSpan: denseClauses[0],
    riskTitle: "Account terms",
  };
  receivedEvidence.length = 0;
  receivedAnalysisPrompts.length = 0;
  responseMode = "valid";

  await analyzeContract(text, activeSample.industryMode);

  const allPresentedClauses = new Set(receivedEvidence.flat());
  assert.ok(denseClauses.every(clause => allPresentedClauses.has(clause)), "every original source clause must appear in an evidence index");
  assert.ok(receivedAnalysisPrompts.length > 1, "dense contracts should be split into multiple analysis requests");
  const largestPrompt = Math.max(...receivedAnalysisPrompts.map(prompt => prompt.length));
  assert.ok(largestPrompt < 40_000, `each analysis prompt should remain bounded; largest was ${largestPrompt} characters`);
});

test("many normalized reanalysis quotes map back to exact source without repeated full-list searches", async () => {
  activeSample = samples[0];
  responseMode = "valid";
  const previousAnalysis = await analyzeContract(activeSample.text, activeSample.industryMode);

  const sourceClauses = Array.from({ length: 500 }, (_, index) =>
    index % 200 === 0
      ? `Account ${index + 1} terms restrict non-\ncompete work under Sec. 3.2 at 2.5%.`
      : `Account ${index + 1} terms require customer notices under Sec. 3.2 at 2.5%.`,
  );
  const text = sourceClauses.join("\n");
  const expectedSourceSpans = sourceClauses.filter((_, index) => index % 10 === 0);
  activeSample = {
    name: "many-clause reanalysis fixture",
    industryMode: "employment",
    contractType: "employment",
    text,
    expectedSourceSpan: expectedSourceSpans[0],
    expectedSourceSpans,
    riskTitle: "Account terms",
  };
  responseMode = "many-normalized-reanalysis";
  const { reanalyzeWithAnswers } = await import("./ai");
  const startedAt = Date.now();
  const updated = await reanalyzeWithAnswers(text, previousAnalysis, {});
  const elapsedMs = Date.now() - startedAt;

  assert.equal(updated.riskFlags.length, expectedSourceSpans.length);
  for (const flag of updated.riskFlags) {
    assert.ok(expectedSourceSpans.includes(flag.clauseQuote), "returned quote must be one exact original source clause");
    assert.ok(text.includes(flag.clauseQuote));
  }
  assert.ok(elapsedMs < 5_000, `expected multi-quote source matching under 5 seconds; took ${elapsedMs} ms`);
});

test("clarifications review the entire long contract and repeat answers outside source evidence", async () => {
  activeSample = longSample;
  responseMode = "valid";
  const previousAnalysis = await analyzeContract(longSample.text, longSample.industryMode);
  previousAnalysis.clarifyingQuestions = [{ id: "q1", question: "What is your role?" }];
  previousAnalysis.reviewContext = {
    additionalContext: "The customer needs predictable monthly costs.",
    situation: { role: "Customer", leverage: "Small account", concern: "Price increases" },
  };
  receivedEvidence.length = 0;
  receivedAnalysisPrompts.length = 0;
  const { reanalyzeWithAnswers } = await import("./ai");
  const riskPreferences = {
    riskTolerance: "risk_averse" as const,
    prioritizeFlexibility: true,
    tolerateArbitration: false,
    wantEasyTermination: true,
  };
  const updated = await reanalyzeWithAnswers(longSample.text, previousAnalysis, { q1: "Fictional customer role" }, {
    industryMode: longSample.industryMode,
    jurisdiction: "United States — California",
    riskPreferences,
  });
  assert.ok(updated.riskFlags.some(flag => flag.clauseQuote === finalChunkSourceSpan), "the final contract clause must survive clarification");
  assert.ok(receivedAnalysisPrompts.length > 1);
  assert.ok(receivedAnalysisPrompts.every(prompt => prompt.includes("Fictional customer role")));
  assert.ok(receivedAnalysisPrompts.every(prompt => prompt.includes("The customer needs predictable monthly costs.")));
  assert.ok(receivedAnalysisPrompts.every(prompt => prompt.includes("United States — California")));
  assert.ok(receivedAnalysisPrompts.every(prompt => prompt.includes("Top concern: Price increases")));
  assert.ok(receivedAnalysisPrompts.every(prompt => prompt.includes("Risk Tolerance: risk_averse")));
  assert.deepEqual(updated.reviewContext, previousAnalysis.reviewContext);
  assert.ok(receivedEvidence.flat().every(clause => !clause.includes("Fictional customer role")));
  assert.ok(receivedEvidence.flat().every(clause => !clause.includes("predictable monthly costs")));
  assert.equal(isAssessmentComplete(updated, longSample.text), true);
});

test("absence concerns are returned as missing clauses, not source-backed risk flags", async () => {
  const sample = samples.find(sample => sample.expectedMissingClause);
  assert.ok(sample, "missing-clause fixture must be available");
  activeSample = sample;
  responseMode = "valid";

  const result = await analyzeContract(sample.text, sample.industryMode);

  assert.equal(result.riskFlags.length, 0);
  assert.equal(result.missingClauses.filter(clause => clause.clauseName === sample.expectedMissingClause).length, 1);
  assert.ok(!result.verdict?.topRisks.some(risk => risk.title === sample.riskTitle));
});

test("reanalysis also routes absent protections to missing clauses", async () => {
  const sample = samples.find(sample => sample.expectedMissingClause);
  assert.ok(sample, "missing-clause fixture must be available");
  activeSample = sample;
  responseMode = "valid";
  const initial = await analyzeContract(sample.text, sample.industryMode);
  responseMode = "reanalysis";

  const updated = await (await import("./ai")).reanalyzeWithAnswers(sample.text, initial, {});

  assert.equal(updated.riskFlags.length, 0);
  assert.ok(updated.missingClauses?.some(clause => clause.clauseName === sample.expectedMissingClause));
});

test("an invalid source citation fails instead of returning a fabricated quotation", async () => {
  activeSample = samples[0];
  responseMode = "invalid-citation";
  await assert.rejects(
    analyzeContract(activeSample.text, activeSample.industryMode),
    /Analysis incomplete—no assessment available/,
  );
});

test("a source sentence unrelated to the stated risk is rejected", async () => {
  activeSample = samples[0];
  responseMode = "unsupported-citation";

  await assert.rejects(
    analyzeContract(activeSample.text, activeSample.industryMode),
    /cited source clause does not support risk/,
  );
});

test("reanalysis rejects a source quote that does not support its risk", async () => {
  activeSample = samples[0];
  responseMode = "valid";
  const priorAnalysis = await analyzeContract(activeSample.text, activeSample.industryMode);
  responseMode = "unsupported-reanalysis";

  await assert.rejects(
    (await import("./ai")).reanalyzeWithAnswers(activeSample.text, priorAnalysis, {}),
    /cited source clause does not support risk/,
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
    assert.ok(clausesFor(longSample.text).includes(flag.clauseQuote), `quote must match a complete source clause: ${flag.clauseQuote}`);
  }
  for (const expectedSpan of longSample.expectedSourceSpans || []) {
    assert.ok(result.riskFlags.some(flag => flag.clauseQuote === expectedSpan), `expected boundary quote: ${expectedSpan}`);
  }
});

test("the same source-backed finding from overlapping chunks is retained only once", async () => {
  activeSample = longSample;
  responseMode = "overlap-duplicate";

  const result = await analyzeContract(longSample.text, longSample.industryMode);
  const duplicateFindings = result.riskFlags.filter(flag => flag.title === "Transaction records");

  assert.equal(duplicateFindings.length, 1);
  assert.equal(duplicateFindings[0].clauseQuote, boundarySourceSpans[0]);
});

test("score validation receives findings from the final contract section", async () => {
  activeSample = longSample;
  responseMode = "late-score";
  receivedScorePrompts.length = 0;

  const result = await analyzeContract(longSample.text, longSample.industryMode);

  assert.equal(receivedScorePrompts.length, 1);
  assert.ok(receivedScorePrompts[0].includes(finalChunkSourceSpan));
  assert.equal(result.verdict?.riskScore, 70);
});

test("missing-protection candidates are removed when a protective clause exists elsewhere", async () => {
  const protectiveClause = "The provider shall protect confidential information received from the customer.";
  activeSample = {
    ...longSample,
    expectedMissingClause: "Confidentiality",
    text: `${protectiveClause}\n${longSample.text}`,
  };
  responseMode = "valid";
  const atBeginning = await analyzeContract(activeSample.text, activeSample.industryMode);
  assert.equal(atBeginning.missingClauses?.some(clause => clause.clauseName === "Confidentiality"), false);

  activeSample = {
    ...longSample,
    expectedMissingClause: "Confidentiality",
    text: `${longSample.text}\n${protectiveClause}`,
  };
  const atEnd = await analyzeContract(activeSample.text, activeSample.industryMode);
  assert.equal(atEnd.missingClauses?.some(clause => clause.clauseName === "Confidentiality"), false);
});

test("missing protections remain when only a heading or explicit absence appears elsewhere", async () => {
  activeSample = {
    ...longSample,
    expectedMissingClause: "Confidentiality",
    text: `${longSample.text}\nConfidentiality provisions are not included in this contract.`,
  };
  responseMode = "valid";
  const result = await analyzeContract(activeSample.text, activeSample.industryMode);
  assert.equal(result.missingClauses?.some(clause => clause.clauseName === "Confidentiality"), true);
  responseMode = "invalid-coverage";
  await assert.rejects(analyzeContract(activeSample.text, activeSample.industryMode), /coverage was incomplete/);
});

test("a required chunk failure cancels other pending provider requests", async () => {
  activeSample = longSample;
  responseMode = "chunk-cancel";
  cancelledChunkResponses = 0;

  await assert.rejects(
    analyzeContract(longSample.text, longSample.industryMode),
    /Fictional chunk provider failure|503/,
  );
  const deadline = Date.now() + 1_000;
  while (cancelledChunkResponses === 0 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(cancelledChunkResponses > 0, "pending requests should observe the aborted client signal");
  responseMode = "valid";
});

test("a long clause crossing the old chunk boundary completes with its entire saved quote", async () => {
  const firstChunkEnd = 15_000;
  const secondChunkStart = firstChunkEnd - 2_000;
  assert.ok(longBoundaryClause.length > 2_000, "clause must exceed the chunk overlap");
  assert.ok(longBoundaryClauseStart < secondChunkStart, "clause must start before the second chunk overlap");
  assert.ok(longBoundaryClauseStart + longBoundaryClause.length > firstChunkEnd, "clause must cross the first chunk boundary");
  assert.equal(longBoundaryContractText.length > 45_000, true, "fixture must exercise chunked analysis");

  activeSample = longClauseBoundarySample;
  responseMode = "valid";

  receivedEvidence.length = 0;
  const result = await analyzeContract(longClauseBoundarySample.text, longClauseBoundarySample.industryMode);
  assert.equal(isAssessmentComplete(result, longClauseBoundarySample.text), true);
  assert.ok(result.riskFlags.some(flag => flag.clauseQuote === longBoundaryClause));
  const completeClauses = clausesFor(longClauseBoundarySample.text);
  assert.ok(result.riskFlags.every(flag => completeClauses.includes(flag.clauseQuote)));
  assert.ok(receivedEvidence.flat().every(clause => completeClauses.includes(clause)));
  assert.ok(completeClauses.every(clause => receivedEvidence.flat().includes(clause)), "chunking must not omit source clauses");
});

test("a clause longer than the analysis dispatch threshold is analyzed whole without recursion", async () => {
  const oversizedClause = `${longBoundaryClause.slice(0, -1)}${", preserving service suspension records".repeat(1_400)}.`;
  assert.ok(oversizedClause.length > 50_000);
  activeSample = {
    ...longClauseBoundarySample,
    text: `${administrativeSentence}\n${oversizedClause}\n${finalChunkSourceSpan}`,
    expectedSourceSpan: oversizedClause,
  };
  responseMode = "valid";
  receivedEvidence.length = 0;
  receivedAnalysisPrompts.length = 0;
  const result = await analyzeContract(activeSample.text, activeSample.industryMode);
  assert.equal(isAssessmentComplete(result, activeSample.text), true);
  assert.ok(result.riskFlags.some(flag => flag.clauseQuote === oversizedClause));
  assert.equal(receivedEvidence.filter(clauses => clauses.includes(oversizedClause)).length, 1);
  assert.ok(result.riskFlags.every(flag => clausesFor(activeSample.text).includes(flag.clauseQuote)));
});

test("long-clause chunks retain user context without making it citable source", async () => {
  const context = "[USER SITUATION]\nThe customer requires a service suspension notice.\n[CONTRACT TEXT]\n";
  activeSample = longClauseBoundarySample;
  responseMode = "valid";
  receivedEvidence.length = 0;
  receivedAnalysisPrompts.length = 0;
  const result = await analyzeContract(context + activeSample.text, activeSample.industryMode);
  assert.equal(isAssessmentComplete(result, activeSample.text), true);
  assert.ok(result.riskFlags.some(flag => flag.clauseQuote === longBoundaryClause));
  assert.ok(receivedEvidence.flat().every(clause => clausesFor(activeSample.text).includes(clause)));
  assert.ok(receivedAnalysisPrompts.every(prompt => prompt.includes(context)));
});

test("a required long-clause finding unsupported by its source still fails explicitly", async () => {
  activeSample = longClauseBoundarySample;
  responseMode = "boundary-unsupported";
  await assert.rejects(
    analyzeContract(activeSample.text, activeSample.industryMode),
    /cited source clause does not support risk/,
  );
  responseMode = "invalid-citation";
  await assert.rejects(
    analyzeContract(activeSample.text, activeSample.industryMode),
    /no valid source clause citation/,
  );
});

test("an incomplete response from a long-contract chunk remains an explicit failure", async () => {
  activeSample = longSample;
  responseMode = "chunk-incomplete";

  await assert.rejects(
    analyzeContract(longSample.text, longSample.industryMode),
    /Analysis incomplete/,
  );
});
