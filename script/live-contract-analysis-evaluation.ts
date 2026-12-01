import { analysisResultSchema } from "../shared/schema";
import { isAssessmentComplete } from "../shared/assessment";
import { contractEvaluationSamples } from "../server/contract-analysis-evaluation-fixtures";

const optInVariable = "LIVE_CONTRACT_ANALYSIS_EVAL";
if (process.env[optInVariable] !== "1") {
  console.log(
    `Live evaluation skipped; no provider calls were made. To explicitly enable exactly four fictional samples, run: ${optInVariable}=1 npm run eval:contract-analysis:live`,
  );
  process.exit(0);
}

if (!process.env.AI_INTEGRATIONS_OPENAI_API_KEY) {
  console.error("Live evaluation was enabled, but the AI provider is not configured. No samples were sent.");
  process.exit(2);
}

const { analyzeContract } = await import("../server/ai");
const normalize = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();

type SampleResult = {
  sample: string;
  assessmentComplete: boolean;
  contractType: string | null;
  expectedContractType: string;
  contractTypeMatches: boolean;
  riskFlags: Array<{
    title: string;
    quote: string;
    groundedInSource: boolean;
    matchesExpectedClause: boolean;
  }>;
  allRiskQuotesGrounded: boolean;
  expectedClauseFound: boolean;
  failure?: string;
};

const results: SampleResult[] = [];

for (const sample of contractEvaluationSamples) {
  try {
    const analysis = await analyzeContract(sample.text, sample.industryMode);
    const parsed = analysisResultSchema.safeParse(analysis);
    const complete = parsed.success && isAssessmentComplete(analysis, sample.text);
    const riskFlags = parsed.success ? parsed.data.riskFlags : [];
    const flags = riskFlags.map((flag) => ({
      title: flag.title,
      quote: flag.clauseQuote,
      groundedInSource: flag.clauseQuote.trim().length >= 10
        && normalize(sample.text).includes(normalize(flag.clauseQuote)),
      matchesExpectedClause: normalize(flag.clauseQuote) === normalize(sample.expectedSourceSpan),
    }));
    const allRiskQuotesGrounded = flags.every((flag) => flag.groundedInSource);
    const expectedClauseFound = flags.some((flag) => flag.matchesExpectedClause);
    const contractTypeMatches = analysis.contractType === sample.contractType;
    const failures = [
      ...(!complete ? ["The production analysis path returned an incomplete assessment."] : []),
      ...(!contractTypeMatches
        ? [`Expected contract type "${sample.contractType}" but received "${analysis.contractType ?? "none"}".`]
        : []),
    ];

    results.push({
      sample: sample.name,
      assessmentComplete: complete,
      contractType: analysis.contractType ?? null,
      expectedContractType: sample.contractType,
      contractTypeMatches,
      riskFlags: flags,
      allRiskQuotesGrounded,
      expectedClauseFound,
      ...(failures.length ? { failure: failures.join(" ") } : {}),
    });
  } catch (error) {
    results.push({
      sample: sample.name,
      assessmentComplete: false,
      contractType: null,
      expectedContractType: sample.contractType,
      contractTypeMatches: false,
      riskFlags: [],
      allRiskQuotesGrounded: false,
      expectedClauseFound: false,
      failure: error instanceof Error ? error.message : String(error),
    });
  }
}

const failedSamples = results.filter((result) => result.failure);
const incompleteSamples = results.filter((result) => !result.assessmentComplete);
const ungroundedFlags = results.flatMap((result) =>
  result.riskFlags.filter((flag) => !flag.groundedInSource).map((flag) => ({
    sample: result.sample,
    title: flag.title,
    quote: flag.quote,
  })),
);
const expectedClauseMisses = results
  .filter((result) => result.assessmentComplete && !result.expectedClauseFound)
  .map((result) => result.sample);

const report = {
  evaluation: "live contract analysis against fictional samples",
  providerCallsEnabled: true,
  exactSampleCount: contractEvaluationSamples.length,
  attemptedSampleCount: results.length,
  completedAssessmentCount: results.filter((result) => result.assessmentComplete).length,
  groundedRiskFlagCount: results.reduce(
    (count, result) => count + result.riskFlags.filter((flag) => flag.groundedInSource).length,
    0,
  ),
  riskFlagCount: results.reduce((count, result) => count + result.riskFlags.length, 0),
  expectedClauseMatchCount: results.filter((result) => result.expectedClauseFound).length,
  failures: failedSamples.map(({ sample, failure }) => ({ sample, reason: failure })),
  incompleteSamples: incompleteSamples.map((result) => result.sample),
  ungroundedFlags,
  expectedClauseMisses,
  results,
  limitations: [
    "Only four hand-written fictional samples were evaluated in one run.",
    "A matching quote shows lexical source grounding, not that the cited sentence supports the risk interpretation.",
    "Absence-related findings can still be attached to unrelated source sentences; this check does not assess semantic citation relevance.",
    "These results do not establish legal accuracy, completeness, or performance on real contracts.",
    "Model responses can vary between runs; no retries were used.",
  ],
};

console.log(JSON.stringify(report, null, 2));
if (failedSamples.length || incompleteSamples.length || ungroundedFlags.length || expectedClauseMisses.length) {
  process.exitCode = 1;
}
