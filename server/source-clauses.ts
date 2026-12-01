// Keep offsets into the original source: punctuation handling must never
// rewrite the evidence that is eventually returned to the user.
function isInternalPeriod(text: string, index: number): boolean {
  // Abbreviation checks only need nearby context. Keeping these windows fixed
  // prevents punctuation-heavy documents from copying ever-growing prefixes.
  const before = text.slice(Math.max(0, index - 40), index + 1);
  const after = text.slice(index + 1, index + 41);
  const previousChar = text[index - 1] || "";
  const nextChar = text[index + 1] || "";
  if (/(?:^|[\r\n])[ \t]*\d+\.$/.test(before) && /^\s/.test(after)) return true;
  if (/(?:^|[\r\n])[ \t]*[A-Za-z][.)]$/.test(before) && /^\s+[A-Z]/.test(after)) return true;
  if (/\d/.test(previousChar) && /\d/.test(nextChar)) return true;
  if (/^[A-Za-z]\./.test(after)) return true; // Within U.S., e.g., etc.
  if (!/^\s*\S/.test(after)) return false;
  if (/\b(?:Mr|Mrs|Ms|Dr|Prof|Sec|Secs|Art|Arts|No|Nos|para|paras|subsec|ch|vol|pp|vs|v)\.$/i.test(before)) return true;
  if (/\b(?:e\.g|i\.e|U\.S|U\.K|U\.S\.C|C\.F\.R|a\.m|p\.m)\.$/i.test(before)) return true;
  if (/\bet al\.$/i.test(before)) return true;
  if (/\b[A-Z]\.$/.test(before) && /^\s+[A-Z][a-z]/.test(after)) return true;
  // Company suffixes may also end a sentence. A following lowercase word
  // continues the clause; a new capitalized sentence remains a boundary.
  if (/\b(?:Inc|Ltd|Corp|Co|etc)\.$/i.test(before) && /^\s+[a-z]/.test(after)) return true;
  return false;
}

function lineBreakLength(text: string, index: number): number {
  return text[index] === "\r" && text[index + 1] === "\n" ? 2 : 1;
}

function blankLineRunLength(text: string, index: number): number {
  let cursor = index;
  let lineBreaks = 0;
  while (cursor < text.length && (text[cursor] === "\r" || text[cursor] === "\n")) {
    cursor += lineBreakLength(text, cursor);
    lineBreaks++;
    while (text[cursor] === " " || text[cursor] === "\t") cursor++;
    if (lineBreaks >= 2) return cursor - index;
  }
  return 0;
}

function skipHorizontalWhitespace(text: string, index: number): number {
  while (text[index] === " " || text[index] === "\t") index++;
  return index;
}

function isListItemStart(text: string, index: number): boolean {
  return /^(?:\d+[.)]|\(\d+\)|[A-Za-z][.)]|[•●▪*-])\s+\S/.test(text.slice(index, index + 80));
}

// Layout-only transformation for AI reading. Callers must keep the original
// clause separately and use that verbatim text for citations and exports.
export function prepareClauseForAnalysis(clause: string): string {
  return clause
    .replace(/-(?:\r\n|\r|\n)[ \t]*/g, "-")
    .replace(/(?:\r\n|\r|\n)[ \t]*/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
}

export function splitSourceClauses(text: string): string[] {
  const clauses: string[] = [];
  let start = 0;
  const append = (end: number) => {
    const clause = text.slice(start, end).trim();
    if (clause && !/^\[PART \d+ OF \d+\]$/.test(clause)) clauses.push(clause);
    start = end;
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "\n" || char === "\r") {
      const breakLength = lineBreakLength(text, index);
      const blankLineLength = blankLineRunLength(text, index);
      const isPartHeader = /^\[PART \d+ OF \d+\]$/.test(text.slice(Math.max(start, index - 40), index).trim());
      // Single newlines commonly come from PDF line wrapping; blank lines and
      // explicit list starts still separate independent evidence.
      if (isPartHeader) {
        append(index + breakLength);
        index += breakLength - 1;
      } else if (blankLineLength) {
        append(index + blankLineLength);
        index += blankLineLength - 1;
      } else {
        const nextLineStart = skipHorizontalWhitespace(text, index + breakLength);
        if (isListItemStart(text, nextLineStart)) append(index + breakLength);
        index += breakLength - 1;
      }
    } else if (char === "!" || char === "?" || (char === "." && !isInternalPeriod(text, index))) {
      // Include closing quotation marks/brackets in the exact source clause.
      let end = index + 1;
      while (end < text.length && /[.!?'”’")\]]/.test(text[end])) end++;
      append(end);
      index = end - 1;
    }
  }
  append(text.length);
  return clauses;
}
