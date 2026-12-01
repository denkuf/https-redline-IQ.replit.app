import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { splitSourceClauses } from "./source-clauses";

test("splits a large punctuation-heavy contract within a bounded time", () => {
  const clauseCount = 12_000;
  const clauses = Array.from({ length: clauseCount }, (_, index) =>
    `Under Sec. 3.2, Example Inc. charges 2.5% in the U.S. for item ${index + 1}.`,
  );
  const source = clauses.join("\n");

  const startedAt = performance.now();
  const split = splitSourceClauses(source);
  const elapsedMs = performance.now() - startedAt;

  assert.equal(split.length, clauseCount);
  assert.equal(split[0], clauses[0]);
  assert.equal(split[split.length - 1], clauses[clauses.length - 1]);
  assert.ok(
    elapsedMs < 5_000,
    `expected 12,000 clauses with frequent abbreviations and decimals to split under 5 seconds; took ${elapsedMs.toFixed(0)} ms`,
  );
});
