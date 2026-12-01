export class StaleRedlineReviewError extends Error {
  constructor() {
    super("These edits have changed. Reload the contract to review the current edits.");
  }
}

export async function loadRedlineReview(
  contractId: number,
  displayedVersion: string | null,
  request: typeof fetch = fetch,
): Promise<{ statuses: Record<string, unknown>; version: string }> {
  if (!displayedVersion) throw new StaleRedlineReviewError();
  const response = await request(
    `/api/contracts/${contractId}/redline-statuses?version=${encodeURIComponent(displayedVersion)}`,
    { credentials: "include" },
  );
  if (response.status === 409) throw new StaleRedlineReviewError();
  if (!response.ok) throw new Error("Could not load saved edit decisions.");
  const data = await response.json();
  // Never adopt a newer version while the viewer still displays cached edits.
  if (data.version !== displayedVersion) throw new StaleRedlineReviewError();
  if (!data.statuses || typeof data.statuses !== "object" || Array.isArray(data.statuses)) {
    throw new Error("Invalid saved edit decisions.");
  }
  return data;
}
