import { z } from "zod";

const text = z.string().trim().min(1);
const flag = z.object({ issue: text, explanation: text, severity: z.enum(["Low", "Medium", "High"]) });
const actionableSteps = z.preprocess((value) => {
  if (!Array.isArray(value) || !value.every((step) => typeof step === "string")) return value;
  const steps = value.map((step: string) => step.trim());
  if (steps.length === 0 || steps.some((step) => !step)) return value;
  return steps.map((step) => `• ${step}`).join("\n");
}, text);
export const quickResultSchema = z.object({
  riskLevel: z.enum(["safe", "caution", "danger"]), flags: z.array(flag), summary: text,
});
export const screenshotResultSchema = quickResultSchema.extend({
  whatItIs: text, whyItMatters: text, whatToDoNext: actionableSteps,
  deadline: z.string().nullable(), consequenceOfIgnoring: text, whatsTheCatch: z.string().nullable(),
});
export const negotiationResultSchema = z.object({
  strategy: text, replies: z.array(z.object({ tone: text, message: text })).min(1),
});
export const emergencyResultSchema = z.object({
  relevantContracts: z.array(z.object({ id: z.number(), name: text, relevance: text })),
  relevantClauses: z.array(z.object({ contractId: z.number(), clause: text, implication: text })),
  immediateSteps: z.array(text).min(1), lawyerSummary: text,
});
export const chatResultSchema = z.object({
  response: text, referencedContracts: z.array(z.number()).optional(),
  memoryUpdate: z.object({ category: text, title: text, content: text }).nullable().optional(),
});
export const comparisonResultSchema = z.object({
  changes: z.array(z.object({
    type: z.enum(["added", "removed", "modified"]),
    description: text,
    riskImpact: z.enum(["increased", "decreased", "neutral"]),
  })).max(100),
  newRiskScore: z.number().int().min(0).max(100),
  previousRiskScore: z.number().int().min(0).max(100),
  summary: text,
});
