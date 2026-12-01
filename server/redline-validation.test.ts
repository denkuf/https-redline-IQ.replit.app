import test from "node:test";
import assert from "node:assert/strict";
import type { RiskFlag } from "@shared/schema";
import { actionableRedlineFlags, IncompleteRedlinesError, matchRedlinesToRiskFlags, validateRedlineCoverage } from "./redline-validation";

const flag = (title: string): RiskFlag => ({
  title, severity: "High", explanation: "An uncapped contract term.", clauseQuote: "Vendor may increase prices without limit.",
  clauseReference: "Pricing", confidence: 0.95,
  negotiation: { whatItDoes: "Allows increases.", whyItsRisky: "Costs may rise.", suggestedChangePlain: "Add a cap.", suggestedChangeFormal: "", negotiationScript: "Please cap increases." },
});
const edit = (riskFlagTitle: string) => ({
  originalText: "Vendor may increase prices without limit.", replacementText: "Annual increases require written consent.",
  reason: "Prevents unilateral increases.", riskFlagTitle,
});
const flags = [
  flag("Price cap"),
  { ...flag("Price notice"), clauseQuote: "Customer must give 90 days notice to cancel." },
];
const source = `${flags[0].clauseQuote} Customer must give 90 days notice to cancel.`;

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

test("edits must overlap the exact source clause belonging to their risk title", () => {
  const first = { ...edit("Price cap"), originalText: flags[0].clauseQuote };
  const second = { ...edit("Price notice"), originalText: "Customer must give 90 days notice to cancel." };
  assert.deepEqual(matchRedlinesToRiskFlags([first, second], flags, source), flags);
  assert.throws(
    () => matchRedlinesToRiskFlags([first, { ...second, riskFlagTitle: "Price cap" }], flags, source),
    IncompleteRedlinesError,
    "an exact quote from a different contract section is not a valid edit for this risk",
  );
  assert.deepEqual(
    matchRedlinesToRiskFlags([{ ...first, originalText: "" }, second], flags, source),
    flags,
    "a grounded risk may add new clause text without replacing existing source wording",
  );
});

test("same-title risks are matched one-to-one by their separate cited source clauses", () => {
  const secondQuote = flags[1].clauseQuote;
  const sharedTitleFlags = [
    { ...flags[0], title: "Shared risk" },
    { ...flags[1], title: "Shared risk" },
  ];
  const edits = [
    { ...edit("Shared risk"), originalText: secondQuote },
    { ...edit("Shared risk"), originalText: flags[0].clauseQuote },
  ];
  assert.deepEqual(matchRedlinesToRiskFlags(edits, sharedTitleFlags, source), [sharedTitleFlags[1], sharedTitleFlags[0]]);
});

test("only nonblank suggested changes make a risk actionable for redlining", () => {
  const blank = { ...flags[0], negotiation: { ...flags[0].negotiation!, suggestedChangePlain: " ", suggestedChangeFormal: "\n" } };
  assert.deepEqual(actionableRedlineFlags([flags[0], blank, { ...flags[0], negotiation: undefined }]), [flags[0]]);
});
