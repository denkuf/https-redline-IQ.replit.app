import test from "node:test";
import assert from "node:assert/strict";
import { screenshotResultSchema } from "./aiResults";

const assessment = {
  riskLevel: "caution", flags: [], summary: "A fictional renewal notice.",
  whatItIs: "A subscription notice.", whyItMatters: "It renews automatically.",
  whatToDoNext: "Check the cancellation terms.", deadline: null,
  consequenceOfIgnoring: "The subscription may renew.", whatsTheCatch: null,
};

test("Quick Scan preserves string steps and normalizes nonempty string lists", () => {
  assert.equal(screenshotResultSchema.parse(assessment).whatToDoNext, assessment.whatToDoNext);
  assert.equal(screenshotResultSchema.parse({
    ...assessment, whatToDoNext: [" Check the terms. ", "Save cancellation proof."],
  }).whatToDoNext, "• Check the terms.\n• Save cancellation proof.");
});

test("Quick Scan never coerces empty, missing, or malformed steps into usable guidance", () => {
  for (const whatToDoNext of [[], [""], [" "], ["Check terms.", ""], [null], [42], [{ step: "Check terms." }], null, undefined, 42]) {
    assert.equal(screenshotResultSchema.safeParse({ ...assessment, whatToDoNext }).success, false);
  }
});
