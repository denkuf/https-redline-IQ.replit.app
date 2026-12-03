import type { Redline } from "./schema";

export function effectiveReplacementText(redline: Redline): string {
  return redline.customReplacementText ?? redline.replacementText;
}

/** Any square-bracketed token in proposed wording is an unresolved placeholder. */
export function unresolvedRedlinePlaceholders(text: string): string[] {
  return [...new Set(Array.from(text.matchAll(/\[[^\]\r\n]{1,100}\]/g), match => match[0]))];
}

const numberWords: Record<string, string> = {
  a: "1",
  an: "1",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  ten: "10",
  eleven: "11",
  twelve: "12",
  thirteen: "13",
  fourteen: "14",
  fifteen: "15",
  sixteen: "16",
  seventeen: "17",
  eighteen: "18",
  nineteen: "19",
  twenty: "20",
  thirty: "30",
  forty: "40",
  fifty: "50",
  sixty: "60",
  seventy: "70",
  eighty: "80",
  ninety: "90",
};

interface CommercialTerm {
  key: string;
  label: string;
}

function commercialTerms(text: string): CommercialTerm[] {
  const terms: CommercialTerm[] = [];
  const number = `(?:\\d+(?:\\.\\d+)?|${Object.keys(numberWords).join("|")})`;
  const quantities = new RegExp(
    `\\b(${number})[\\s-]*(business[\\s-]+days?|calendar[\\s-]+days?|days?|weeks?|months?|years?|hours?|percent(?:age)?|%)(?![a-z])`,
    "gi",
  );
  for (const match of text.matchAll(quantities)) {
    const numberText = match[1].toLowerCase();
    const value = numberWords[numberText] ?? numberText.replace(/,/g, "");
    const rawUnit = match[2].toLowerCase().replace(/\s+/g, " ");
    const unit = rawUnit.startsWith("business") ? "business-day"
      : rawUnit.startsWith("calendar") ? "calendar-day"
        : rawUnit.startsWith("day") ? "day"
          : rawUnit.startsWith("week") ? "week"
            : rawUnit.startsWith("month") ? "month"
              : rawUnit.startsWith("year") ? "year"
                : rawUnit.startsWith("hour") ? "hour"
                  : "percent";
    terms.push({ key: `${value}:${unit}`, label: match[0].trim() });
  }

  const amounts = /\$\s*(\d+(?:,\d{3})*(?:\.\d+)?)/g;
  for (const match of text.matchAll(amounts)) {
    terms.push({
      key: `${match[1].replace(/,/g, "")}:dollar`,
      label: match[0].trim(),
    });
  }
  return terms;
}

/**
 * Identify concrete numeric terms in proposed wording that are absent from the
 * entire source. These remain proposals; this helper does not infer agreement.
 */
export function unsupportedCommercialAssumptions(replacementText: string, sourceText: string): string[] {
  const sourceTerms = new Set(commercialTerms(sourceText).map(term => term.key));
  return [...new Set(
    commercialTerms(replacementText)
      .filter(term => !sourceTerms.has(term.key))
      .map(term => term.label),
  )];
}

/**
 * A conservative review warning, not a legal determination: a proposed cap may
 * leave an unlimited-liability sentence elsewhere in the resulting contract.
 */
export function residualUnlimitedLiability(source: string, redlines: Redline[]): string[] {
  const liabilityCap = /\bliabilit(?:y|ies)\b[^.!?\n]{0,180}\b(?:capped|limited|shall not exceed|will not exceed)\b|\b(?:cap|limit)\b[^.!?\n]{0,100}\bliabilit(?:y|ies)\b/i;
  if (!redlines.some(redline => liabilityCap.test(effectiveReplacementText(redline)))) return [];
  let remaining = source;
  for (const redline of redlines) {
    if (redline.originalText) remaining = remaining.replace(redline.originalText, "");
  }
  const sentences = remaining.match(/[^.!?\n]+[.!?]?/g) ?? [];
  return [...new Set(sentences
    .filter(sentence => /\bliabilit(?:y|ies)\b/i.test(sentence)
      && /\b(?:unlimited|uncapped|without (?:a )?limit)\b/i.test(sentence))
    .map(sentence => sentence.trim()))];
}

export interface RedlineConflict {
  redlineIds: number[];
}

function sourceRanges(source: string, redline: Redline): Array<{ start: number; end: number }> {
  if (!redline.originalText) return [];
  if (
    Number.isInteger(redline.start)
    && Number.isInteger(redline.end)
    && redline.start! >= 0
    && redline.end! > redline.start!
    && source.slice(redline.start, redline.end) === redline.originalText
  ) {
    return [{ start: redline.start!, end: redline.end! }];
  }

  const ranges: Array<{ start: number; end: number }> = [];
  let from = 0;
  while (from < source.length) {
    const start = source.indexOf(redline.originalText, from);
    if (start < 0) break;
    ranges.push({ start, end: start + redline.originalText.length });
    from = start + 1;
  }
  return ranges;
}

/** Return connected sets of edits whose source ranges overlap. */
export function findRedlineConflicts(source: string, redlines: Redline[]): RedlineConflict[] {
  const ranges = redlines.map(redline => sourceRanges(source, redline));
  const connected = new Map<number, Set<number>>();
  for (let first = 0; first < redlines.length; first++) {
    for (let second = first + 1; second < redlines.length; second++) {
      const overlaps = ranges[first].some(a => ranges[second].some(b => a.start < b.end && b.start < a.end));
      if (!overlaps) continue;
      connected.set(first, (connected.get(first) ?? new Set()).add(second));
      connected.set(second, (connected.get(second) ?? new Set()).add(first));
    }
  }

  const visited = new Set<number>();
  const conflicts: RedlineConflict[] = [];
  for (const index of connected.keys()) {
    if (visited.has(index)) continue;
    const stack = [index];
    const ids: number[] = [];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (visited.has(current)) continue;
      visited.add(current);
      ids.push(redlines[current].id);
      for (const neighbor of connected.get(current) ?? []) stack.push(neighbor);
    }
    if (ids.length > 1) conflicts.push({ redlineIds: ids.sort((a, b) => a - b) });
  }
  return conflicts.sort((a, b) => a.redlineIds[0] - b.redlineIds[0]);
}
