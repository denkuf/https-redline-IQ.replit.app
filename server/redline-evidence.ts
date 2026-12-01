import type { RiskFlag } from "@shared/schema";
import { IncompleteRedlinesError } from "./redline-validation";

export const REDLINE_EVIDENCE_CHARS = 80_000;
const PASSAGE_CHARS = 24_000;
const PASSAGE_OVERLAP = 1_000;

export interface PassageSelection {
  relevance: number;
  quote: string;
}

/**
 * A very large single clause cannot simply be truncated. Review every window,
 * select the most relevant grounded passage, then redline within its context.
 * The original complete clause remains the risk's identity and validation source.
 */
export async function selectRedlineEvidence(
  flag: RiskFlag,
  select: (window: string, flag: RiskFlag) => Promise<PassageSelection>,
): Promise<string> {
  const source = flag.clauseQuote.trim();
  if (source.length <= REDLINE_EVIDENCE_CHARS - 1_000) return source;
  let best: { relevance: number; window: string } | undefined;
  for (let start = 0; start < source.length; start += PASSAGE_CHARS - PASSAGE_OVERLAP) {
    const window = source.slice(start, start + PASSAGE_CHARS);
    const candidate = await select(window, flag);
    if (!Number.isInteger(candidate.relevance) || candidate.relevance < 0 || candidate.relevance > 3
      || typeof candidate.quote !== "string"
      || (candidate.relevance > 0 && (!candidate.quote.trim() || !window.includes(candidate.quote)))) {
      throw new IncompleteRedlinesError();
    }
    if (candidate.relevance > 0 && (!best || candidate.relevance > best.relevance)) {
      best = { relevance: candidate.relevance, window };
    }
    if (start + PASSAGE_CHARS >= source.length) break;
  }
  if (!best) throw new IncompleteRedlinesError();
  return best.window;
}
