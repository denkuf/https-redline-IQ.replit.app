// Keep offsets into the original source: punctuation handling must never
// rewrite the evidence that is eventually returned to the user.
function isInternalPeriod(text: string, index: number): boolean {
  // Abbreviation checks only need nearby context. Keeping these windows fixed
  // prevents punctuation-heavy documents from copying ever-growing prefixes.
  const before = text.slice(Math.max(0, index - 40), index + 1);
  const after = text.slice(index + 1, index + 41);
  const previousChar = text[index - 1] || "";
  const nextChar = text[index + 1] || "";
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
      append(index + 1);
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
