import { z } from "zod";
import type { RiskFlag } from "@shared/schema";

export class IncompleteRedlinesError extends Error {
  constructor() {
    super("The proposed edits were incomplete. No partial edits were saved. Please generate redlines again.");
  }
}

export function actionableRedlineFlags(flags: RiskFlag[]): RiskFlag[] {
  return flags.filter(flag =>
    flag.negotiation?.suggestedChangeFormal?.trim() || flag.negotiation?.suggestedChangePlain?.trim(),
  );
}

const generatedEditsSchema = z.object({
  redlines: z.array(z.object({
    // A missing field must not silently become an insertion.
    originalText: z.string().trim(),
    replacementText: z.string().trim().min(1),
    reason: z.string().trim().min(1),
    riskFlagTitle: z.string().trim().min(1),
  })),
});

/** Enforce the prompt's one-edit-per-requested-risk contract before saving anything. */
export function validateRedlineCoverage(raw: unknown, requestedFlags: RiskFlag[]) {
  const parsed = generatedEditsSchema.safeParse(raw);
  if (!parsed.success || parsed.data.redlines.length !== requestedFlags.length) {
    throw new IncompleteRedlinesError();
  }
  // Count rather than deduplicate titles: different source risks can share a title.
  const remaining = new Map<string, number>();
  for (const flag of requestedFlags) {
    const title = flag.title.trim();
    remaining.set(title, (remaining.get(title) || 0) + 1);
  }
  for (const edit of parsed.data.redlines) {
    const count = remaining.get(edit.riskFlagTitle) || 0;
    if (!count || edit.originalText === edit.replacementText) throw new IncompleteRedlinesError();
    remaining.set(edit.riskFlagTitle, count - 1);
  }
  if ([...remaining.values()].some(count => count !== 0)) throw new IncompleteRedlinesError();
  return parsed.data.redlines;
}
