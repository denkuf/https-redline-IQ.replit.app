import test from "node:test";
import assert from "node:assert/strict";
import type { RiskFlag } from "@shared/schema";
import { actionableRedlineFlags, IncompleteRedlinesError, validateRedlineCoverage } from "./redline-validation";

const flag = (title: string): RiskFlag => ({
  title, severity: "High", explanation: "An uncapped contract term.", clauseQuote: "Vendor may increase prices without limit.",
  clauseReference: "Pricing", confidence: 0.95,
  negotiation: { whatItDoes: "Allows increases.", whyItsRisky: "Costs may rise.", suggestedChangePlain: "Add a cap.", suggestedChangeFormal: "", negotiationScript: "Please cap increases." },
});
const edit = (riskFlagTitle: string) => ({
  originalText: "Vendor may increase prices without limit.", replacementText: "Annual increases require written consent.",
  reason: "Prevents unilateral increases.", riskFlagTitle,
});
const flags = [flag("Price cap"), flag("Price notice")];

test("redline coverage accepts complete edits regardless of response order", () => {
  const response = { redlines: [edit("Price notice"), edit("Price cap")] };
  assert.deepEqual(validateRedlineCoverage(response, flags), response.redlines);
});

test("redline coverage rejects empty, omitted, duplicated, invented, and excess risks", () => {
  for (const redlines of [
    [], [edit("Price cap")], [edit("Price cap"), edit("Price cap")],
    [edit("Price cap"), edit("Invented risk")], [...flags.map(f => edit(f.title)), edit("Price notice")],
  ]) {
    assert.throws(() => validateRedlineCoverage({ redlines }, flags), IncompleteRedlinesError);
  }
});

test("one unusable edit rejects the entire response instead of saving its usable subset", () => {
  for (const invalid of [
    { ...edit("Price notice"), replacementText: "  " },
    { ...edit("Price notice"), reason: " " },
    { ...edit("Price notice"), originalText: undefined },
    { ...edit("Price notice"), riskFlagTitle: undefined },
    { ...edit("Price notice"), replacementText: edit("Price notice").originalText },
  ]) {
    assert.throws(() => validateRedlineCoverage({ redlines: [edit("Price cap"), invalid] }, flags), IncompleteRedlinesError);
  }
});

test("explicit insertions and repeated source-risk titles remain supported", () => {
  assert.equal(validateRedlineCoverage({ redlines: [{ ...edit("Price cap"), originalText: "" }] }, [flags[0]]).length, 1);
  assert.equal(validateRedlineCoverage({ redlines: [edit("Price cap"), edit("Price cap")] }, [flags[0], flags[0]]).length, 2);
});

test("only nonblank suggested changes make a risk actionable for redlining", () => {
  const blank = { ...flags[0], negotiation: { ...flags[0].negotiation!, suggestedChangePlain: " ", suggestedChangeFormal: "\n" } };
  assert.deepEqual(actionableRedlineFlags([flags[0], blank, { ...flags[0], negotiation: undefined }]), [flags[0]]);
});
