import type { Contract } from "@shared/schema";

export interface RedlineReviewProgress {
  accepted: number;
  rejected: number;
  pending: number;
}

export function getRedlineReviewProgress(contract: Contract): RedlineReviewProgress | null {
  const redlines = contract.analysis?.redlines;
  if (!redlines) return null;

  const currentRedlineIds = new Set(redlines.map(({ id }) => String(id)));
  let accepted = 0;
  let rejected = 0;

  for (const [redlineId, status] of Object.entries(contract.redlineStatuses || {})) {
    if (!currentRedlineIds.has(redlineId)) continue;
    if (status === "accepted") accepted++;
    if (status === "rejected") rejected++;
  }

  return {
    accepted,
    rejected,
    pending: redlines.length - accepted - rejected,
  };
}
