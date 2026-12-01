import test from "node:test";
import assert from "node:assert/strict";
import type { RiskFlag } from "@shared/schema";
import { selectRedlineEvidence } from "./redline-evidence";

const flag = (clauseQuote: string) => ({ title: "Payment restriction", clauseQuote }) as RiskFlag;

test("normal clauses need no passage-selection call", async () => {
  let called = false;
  const result = await selectRedlineEvidence(flag("Customer must pay invoices within 90 days."), async () => {
    called = true;
    return { relevance: 0, quote: "" };
  });
  assert.equal(called, false);
  assert.equal(result, "Customer must pay invoices within 90 days.");
});

test("every oversized-clause window is reviewed, including a late relevant passage", async () => {
  const target = "Customer must pay invoices within 90 days.";
  const source = `${"Administrative condition ".repeat(4_000)}${target}`;
  const windows: string[] = [];
  const result = await selectRedlineEvidence(flag(source), async window => {
    windows.push(window);
    return window.includes(target) ? { relevance: 3, quote: target } : { relevance: 0, quote: "" };
  });
  assert.ok(windows.length > 3);
  assert.ok(result.includes(target));
  assert.ok(source.includes(result));
  assert.ok(windows.every(window => window.length <= 24_000));
  let covered = "";
  for (const window of windows) covered += covered ? window.slice(1_000) : window;
  assert.equal(covered, source, "windowed review must cover the entire original clause");
});

test("ungrounded and entirely unrelated passage selections fail explicitly", async () => {
  const source = "fictional administrative source ".repeat(3_000);
  await assert.rejects(selectRedlineEvidence(flag(source), async () => ({ relevance: 3, quote: "Fabricated evidence" })), /incomplete/);
  await assert.rejects(selectRedlineEvidence(flag(source), async () => ({ relevance: 0, quote: "" })), /incomplete/);
});
