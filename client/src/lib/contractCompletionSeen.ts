import type { Contract } from "@shared/schema";
import { isAssessmentComplete } from "@shared/assessment";

function storageKey(userId: string): string {
  return `redlineiq_seen_completions_${userId}`;
}

function completionVersion(contract: Contract): string | null {
  if (contract.status !== "completed" || !isAssessmentComplete(contract.analysis, contract.extractedText)) {
    return null;
  }

  const completedAt = contract.analysedAt || contract.createdAt;
  const timestamp = new Date(completedAt).getTime();
  return Number.isFinite(timestamp) ? String(timestamp) : String(completedAt);
}

function readSeenCompletions(userId: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey(userId)) || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
  } catch {
    return {};
  }
}

export function isUnseenCompletedContract(userId: string | undefined, contract: Contract): boolean {
  if (!userId) return false;
  const version = completionVersion(contract);
  if (!version) return false;
  return readSeenCompletions(userId)[String(contract.id)] !== version;
}

export function markContractCompletionSeen(userId: string, contract: Contract): void {
  const version = completionVersion(contract);
  if (!version) return;

  try {
    const seen = readSeenCompletions(userId);
    if (seen[String(contract.id)] === version) return;
    seen[String(contract.id)] = version;
    localStorage.setItem(storageKey(userId), JSON.stringify(seen));
  } catch {
    // Keep contract viewing usable when browser storage is unavailable.
  }
}
