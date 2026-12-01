import { z } from "zod";
import type { RiskFlag } from "@shared/schema";

export class IncompleteRedlinesError extends Error {
  constructor() {
    super("The proposed edits were incomplete. No partial edits were saved. Please generate redlines again.");
  }
}

export class RedlineSourceTooLargeError extends Error {
  constructor() {
    super("The cited clauses exceed the safe redline generation budget. No proposed edits were saved.");
  }
}

export function actionableRedlineFlags(flags: RiskFlag[]): RiskFlag[] {
  return flags.filter(flag =>
    flag.negotiation?.suggestedChangeFormal?.trim() || flag.negotiation?.suggestedChangePlain?.trim(),
  );
}

export function findSourceRanges(source: string, quote: string): Array<{ start: number; end: number }> {
  if (!quote) return [];
  const ranges: Array<{ start: number; end: number }> = [];
  let from = 0;
  while (from < source.length) {
    const start = source.indexOf(quote, from);
    if (start === -1) break;
    ranges.push({ start, end: start + quote.length });
    from = start + 1;
  }
  return ranges;
}

function rangesOverlap(
  first: Array<{ start: number; end: number }>,
  second: Array<{ start: number; end: number }>,
): boolean {
  return first.some(a => second.some(b => a.start < b.end && b.start < a.end));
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

/** Match each edit to one distinct risk with the same title and source clause. */
export function matchRedlinesToRiskFlags<T extends { originalText: string; riskFlagTitle: string }>(
  edits: T[],
  requestedFlags: RiskFlag[],
  source: string,
): RiskFlag[] {
  const quoteRanges = requestedFlags.map(flag => findSourceRanges(source, flag.clauseQuote.trim()));
  const editRanges = edits.map(edit => findSourceRanges(source, edit.originalText));
  const flagToEdit = new Map<number, number>();

  const assign = (editIndex: number, visited: Set<number>): boolean => {
    const edit = edits[editIndex];
    for (let flagIndex = 0; flagIndex < requestedFlags.length; flagIndex++) {
      const flag = requestedFlags[flagIndex];
      if (visited.has(flagIndex) || flag.title.trim() !== edit.riskFlagTitle) continue;
      if (edit.originalText && !rangesOverlap(editRanges[editIndex], quoteRanges[flagIndex])) continue;
      visited.add(flagIndex);
      const priorEdit = flagToEdit.get(flagIndex);
      if (priorEdit === undefined || assign(priorEdit, visited)) {
        flagToEdit.set(flagIndex, editIndex);
        return true;
      }
    }
    return false;
  };

  for (let editIndex = 0; editIndex < edits.length; editIndex++) {
    if (!assign(editIndex, new Set())) throw new IncompleteRedlinesError();
  }
  const editToFlag = new Map([...flagToEdit.entries()].map(([flagIndex, editIndex]) => [editIndex, flagIndex]));
  return edits.map((_, editIndex) => {
    const flagIndex = editToFlag.get(editIndex);
    if (flagIndex === undefined) throw new IncompleteRedlinesError();
    return requestedFlags[flagIndex];
  });
}
