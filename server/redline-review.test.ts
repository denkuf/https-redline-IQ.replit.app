import test from "node:test";
import assert from "node:assert/strict";
import { loadRedlineReview, StaleRedlineReviewError } from "../client/src/lib/redlineReview";

test("saved decisions load only for the generation whose edits are displayed", async () => {
  const fetchReview: typeof fetch = async (url, options) => {
    assert.equal(url, "/api/contracts/42/redline-statuses?version=displayed-generation");
    assert.equal(options?.credentials, "include");
    return Response.json({ statuses: { "1": "accepted" }, version: "displayed-generation" });
  };
  assert.deepEqual(await loadRedlineReview(42, "displayed-generation", fetchReview), {
    statuses: { "1": "accepted" },
    version: "displayed-generation",
  });
});

test("cached old edits cannot adopt a new version even from a successful status response", async () => {
  const fetchReview: typeof fetch = async () => Response.json({
    statuses: { "1": "rejected" },
    version: "regenerated-edits-with-reused-ids",
  });
  await assert.rejects(
    loadRedlineReview(42, "cached-old-edits", fetchReview),
    StaleRedlineReviewError,
  );
});

test("stale or unknown snapshots leave decisions unavailable instead of defaulting to a new version", async () => {
  const fetchReview: typeof fetch = async () => Response.json({ message: "These edits have changed." }, { status: 409 });
  await assert.rejects(loadRedlineReview(42, "old-generation", fetchReview), StaleRedlineReviewError);
  await assert.rejects(loadRedlineReview(42, null, fetchReview), StaleRedlineReviewError);
});
