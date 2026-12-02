import test from "node:test";
import assert from "node:assert/strict";
import type { Contract } from "@shared/schema";
import { getRedlineReviewProgress } from "../client/src/lib/redlineProgress";

function contractWithReview(
  statuses: Record<string, "accepted" | "rejected"> = {},
  redlineIds = [1, 2, 3],
): Contract {
  return {
    id: 1,
    userId: "user",
    name: "Agreement",
    type: "service",
    industryMode: "general",
    jurisdiction: null,
    originalFileName: null,
    extractedText: "Contract text",
    analysis: {
      summary: { text: "Summary", confidence: 0 },
      keyTerms: [],
      riskFlags: [],
      redlines: redlineIds.map(id => ({
        id,
        originalText: "Old text",
        replacementText: "New text",
        reason: "Reason",
      })),
    },
    redlineStatuses: statuses,
    redlineReviewVersion: "current-version",
    status: "completed",
    parentContractId: null,
    version: 1,
    analysedAt: null,
    analysisStartedAt: null,
    riskPreferences: null,
    errorReason: null,
    createdAt: new Date(),
  };
}

test("redline review progress counts all generated edits as pending initially", () => {
  assert.deepEqual(getRedlineReviewProgress(contractWithReview()), {
    accepted: 0,
    rejected: 0,
    pending: 3,
  });
});

test("redline review progress reports partial decisions", () => {
  assert.deepEqual(getRedlineReviewProgress(contractWithReview({
    "1": "accepted",
    "2": "rejected",
  })), {
    accepted: 1,
    rejected: 1,
    pending: 1,
  });
});

test("redline review progress reports fully reviewed edits and ignores stale IDs", () => {
  assert.deepEqual(getRedlineReviewProgress(contractWithReview({
    "1": "accepted",
    "2": "rejected",
    "99": "accepted",
  })), {
    accepted: 1,
    rejected: 1,
    pending: 1,
  });
  assert.deepEqual(getRedlineReviewProgress(contractWithReview({
    "1": "accepted",
    "2": "rejected",
    "3": "accepted",
  })), {
    accepted: 2,
    rejected: 1,
    pending: 0,
  });
});

test("redline review progress is absent before edits have been generated", () => {
  const contract = contractWithReview();
  contract.analysis!.redlines = undefined;
  assert.equal(getRedlineReviewProgress(contract), null);
});
