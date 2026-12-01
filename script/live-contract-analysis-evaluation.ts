import { analysisResultSchema } from "../shared/schema";
import { isAssessmentComplete } from "../shared/assessment";
import { contractEvaluationSamples } from "../server/contract-analysis-evaluation-fixtures";

const optInVariable = "LIVE_CONTRACT_ANALYSIS_EVAL";
if (process.env[optInVariable] !== "1") {
  console.log(
    `Live evaluation skipped; no provider calls were made. To explicitly enable exactly ${contractEvaluationSamples.length} fictional samples, run: ${optInVariable}=1 npm run eval:contract-analysis:live`,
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
    absenceConcern: boolean;
  }>;
  allRiskQuotesGrounded: boolean;
  expectedSourceClauseRequired: boolean;
  expectedClauseFound: boolean;
  expectedMissingClauseFound: boolean;
  absenceConcernRiskFlagCount: number;
  failure?: string;
};

const results: SampleResult[] = [];
const absenceConcern = (text: string) =>
  /\b(?:missing|absence of|absent|lack(?:s|ing)?(?: of)?|not included|not addressed|not specified|not provided|not present|does not (?:include|contain|provide|address|set out)|doesn't (?:include|contain|provide|address|set out)|no\s+(?:[\w-]+\s+){0,4}(?:clause|provision|protection|term|language|obligation|requirement)s?|without\s+(?:(?:a|an|the|any|explicit)\s+)?(?:[\w-]+\s+){0,4}(?:clause|provision|protection|term|language|obligation|requirement)s?)\b/i.test(text);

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
      absenceConcern: absenceConcern(`${flag.title} ${flag.explanation}`),
    }));
    const allRiskQuotesGrounded = flags.every((flag) => flag.groundedInSource);
    const expectedSourceClauseRequired = !sample.expectedMissingClause;
    const expectedClauseFound = expectedSourceClauseRequired && flags.some((flag) => flag.matchesExpectedClause);
    const expectedMissingClauseFound = sample.expectedMissingClause
      ? analysis.missingClauses.some((clause) => normalize(clause.clauseName) === normalize(sample.expectedMissingClause!))
      : true;
    const contractTypeMatches = analysis.contractType === sample.contractType;
    const failures = [
      ...(!complete ? ["The production analysis path returned an incomplete assessment."] : []),
      ...(!contractTypeMatches
        ? [`Expected contract type "${sample.contractType}" but received "${analysis.contractType ?? "none"}".`]
        : []),
      ...(!expectedMissingClauseFound ? [`Expected missing clause "${sample.expectedMissingClause}" was not reported.`] : []),
      ...(sample.expectedMissingClause && flags.some((flag) => flag.absenceConcern)
        ? ["An absence-related concern was returned as a source-backed risk flag."]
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
      expectedSourceClauseRequired,
      expectedClauseFound,
      expectedMissingClauseFound,
      absenceConcernRiskFlagCount: flags.filter((flag) => flag.absenceConcern).length,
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
      expectedSourceClauseRequired: !sample.expectedMissingClause,
      expectedClauseFound: false,
      expectedMissingClauseFound: false,
      absenceConcernRiskFlagCount: 0,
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
  .filter((result) => result.assessmentComplete && result.expectedSourceClauseRequired && !result.expectedClauseFound)
  .map((result) => result.sample);
const expectedMissingClauseMisses = results
  .filter((result) => result.assessmentComplete && !result.expectedMissingClauseFound)
  .map((result) => result.sample);
const absenceConcernRiskFlags = results.flatMap((result) =>
  result.riskFlags.filter((flag) => flag.absenceConcern).map((flag) => ({
    sample: result.sample,
    title: flag.title,
    quote: flag.quote,
  })),
);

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
  expectedClauseMatchCount: results.filter((result) => result.expectedSourceClauseRequired && result.expectedClauseFound).length,
  expectedMissingClauseMatchCount: results.filter((result) => result.expectedMissingClauseFound).length,
  failures: failedSamples.map(({ sample, failure }) => ({ sample, reason: failure })),
  incompleteSamples: incompleteSamples.map((result) => result.sample),
  ungroundedFlags,
  expectedClauseMisses,
  expectedMissingClauseMisses,
  absenceConcernRiskFlags,
  results,
  limitations: [
    `Only ${contractEvaluationSamples.length} hand-written fictional samples were evaluated in one run.`,
    "A matching quote shows lexical source grounding, not that the cited sentence supports the risk interpretation.",
    "Lexical checks cannot establish legal accuracy or catch every semantic mismatch between an issue and its cited sentence.",
    "These results do not establish legal accuracy, completeness, or performance on real contracts.",
    "Model responses can vary between runs; no retries were used.",
  ],
};

console.log(JSON.stringify(report, null, 2));
if (failedSamples.length || incompleteSamples.length || ungroundedFlags.length || expectedClauseMisses.length
  || expectedMissingClauseMisses.length || absenceConcernRiskFlags.length) {
  process.exitCode = 1;
}
