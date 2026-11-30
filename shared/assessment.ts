import { analysisResultSchema, type Contract, type AnalysisResult, type Verdict } from "./schema";

export const INCOMPLETE_ASSESSMENT = "Analysis incomplete—no assessment available";
const meaningful = (value: unknown) => typeof value === "string"
  && value.trim().length > 5
  && !/^(?:unable to determine(?: contract type)?|not available|unknown contract(?: type)?|not specified)[.!]?$/i.test(value.trim());
const normalize = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();

export function isAssessmentComplete(value: unknown, source?: string): value is AnalysisResult & { verdict: Verdict } {
  const parsed = analysisResultSchema.safeParse(value);
  if (!parsed.success) return false;
  const a = parsed.data;
  if (!meaningful(a.summary.whatItIs) || /^(?:unable to determine|unknown contract)\b/i.test(a.summary.whatItIs.trim()) || !a.keyTerms.length
    || !a.keyTerms.every(t => t.value.trim().length > 0)
    || !a.verdict || !meaningful(a.verdict.reasoning)) return false;
  return a.riskFlags.every(flag => meaningful(flag.explanation)
    && flag.clauseQuote.trim().length >= 10
    && (!source || normalize(source).includes(normalize(flag.clauseQuote))));
}

export function assessedContract<T extends Pick<Contract, "status" | "analysis" | "extractedText" | "createdAt" | "analysedAt"> & { analysisStartedAt?: Date | string | null }>(contract: T): T {
  const stale = ["pending", "analyzing"].includes(contract.status || "")
    && Date.now() - new Date(contract.analysisStartedAt || contract.createdAt).getTime() > 3 * 60000;
  if ((contract.status === "completed" && !isAssessmentComplete(contract.analysis, contract.extractedText)) || stale) {
    return { ...contract, status: "error", errorReason: stale
      ? "Analysis timed out. Your source text is saved. Retry this contract."
      : `${INCOMPLETE_ASSESSMENT}. Your source text is saved. Retry this contract.` };
  }
  return contract;
}

export function assessedRiskScore(contracts: Contract[]): number | null {
  const assessed = contracts.filter(c => c.status === "completed" && isAssessmentComplete(c.analysis, c.extractedText));
  // Do not imply portfolio safety while any stored contract is unassessed.
  if (!assessed.length || assessed.length !== contracts.length) return null;
  return Math.round(assessed.reduce((sum, c) => sum + (100 - c.analysis!.verdict!.riskScore), 0) / assessed.length);
}
