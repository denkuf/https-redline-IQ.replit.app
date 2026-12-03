import { useState, useRef, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { X, Copy, Check, FileEdit, ChevronUp, ChevronDown, Download, ThumbsUp, ThumbsDown, CheckSquare, Info, EyeOff, Eye } from "lucide-react";
import { RedlineExportChecklist, type RedlineExportBlocker } from "@/components/RedlineExportChecklist";
import { useToast } from "@/hooks/use-toast";
import { loadRedlineReview, StaleRedlineReviewError } from "@/lib/redlineReview";
import { copyText } from "@/lib/copyText";
import type { Redline } from "@shared/schema";
import {
  effectiveReplacementText,
  findRedlineConflicts,
  residualUnlimitedLiability,
  unresolvedRedlinePlaceholders,
  unsupportedCommercialAssumptions,
} from "@shared/redlineSafety";

interface RedlineViewerProps {
  contractId: number;
  contractText: string;
  redlines: Redline[];
  displayedVersion: string | null;
  contractName: string;
  open: boolean;
  onClose: () => void;
}

interface Segment {
  type: "text" | "redline";
  content: string;
  redline?: Redline;
}

type EditStatus = "accepted" | "rejected" | "pending";
type DownloadRecoveryAction = "retry" | "reload" | "close" | "review";

/**
 * Build inline diff segments using stable server-resolved positions (r.start / r.end).
 * Only redlines with non-empty originalText AND resolved positions appear inline;
 * the rest are shown in a fallback section — nothing is dropped.
 */
function buildSegments(contractText: string, redlines: Redline[]): Segment[] {
  const located = redlines
    .filter(r => r.originalText && r.originalText.trim() !== "" && r.start !== undefined && r.end !== undefined)
    .map(r => ({ redline: r, start: r.start!, end: r.end! }))
    .sort((a, b) => a.start - b.start);

  const segments: Segment[] = [];
  let pos = 0;
  for (const loc of located) {
    if (loc.start < pos) continue;
    if (loc.start > pos) {
      segments.push({ type: "text", content: contractText.slice(pos, loc.start) });
    }
    segments.push({ type: "redline", content: contractText.slice(loc.start, loc.end), redline: loc.redline });
    pos = loc.end;
  }
  if (pos < contractText.length) {
    segments.push({ type: "text", content: contractText.slice(pos) });
  }
  return segments;
}

/**
 * Build the plain-text copy output including only accepted redlines.
 * If no redlines are accepted, returns empty string.
 */
function buildCleanCopy(
  contractText: string,
  redlines: Redline[],
  statusMap: Record<number, EditStatus>,
  customReplacementTexts: Record<number, string> = {},
): string {
  const proposedText = (redline: Redline) => customReplacementTexts[redline.id] ?? effectiveReplacementText(redline);
  const acceptedIds = new Set(redlines.filter(r => statusMap[r.id] === "accepted").map(r => r.id));
  const acceptedRedlines = redlines.filter(r => acceptedIds.has(r.id));

  if (acceptedRedlines.length === 0) return "";

  const segments = buildSegments(contractText, acceptedRedlines);
  const insertions = acceptedRedlines.filter(r => !r.originalText || r.originalText.trim() === "");
  const unmatched = acceptedRedlines.filter(
    r => r.originalText && r.originalText.trim() !== "" && (r.start === undefined || r.end === undefined)
  );

  let output = "";
  for (const seg of segments) {
    if (seg.type === "text") {
      output += seg.content;
    } else if (seg.redline) {
      output += `[DELETED: ${seg.content}][ADDED: ${proposedText(seg.redline)}]`;
    }
  }

  if (unmatched.length > 0) {
    output += "\n\n--- REPLACEMENT EDITS (see contract for location) ---\n";
    for (const r of unmatched) {
      output += `\n[EDIT ${r.id}${r.riskFlagTitle ? ` – ${r.riskFlagTitle}` : ""}]\n`;
      output += `[DELETED: ${r.originalText}]\n`;
      output += `[ADDED: ${proposedText(r)}]\n`;
      output += `Reason: ${r.reason}\n`;
    }
  }

  if (insertions.length > 0) {
    output += "\n\n--- SUGGESTED ADDITIONS (missing clauses) ---\n";
    for (const r of insertions) {
      output += `\n[ADDED – ${r.riskFlagTitle || "New Clause"}]\n${proposedText(r)}\n`;
    }
  }

  const assumptions = acceptedRedlines.flatMap(redline =>
    unsupportedCommercialAssumptions(proposedText(redline), contractText)
      .map(term => `Edit ${redline.id}: ${term}`),
  );
  if (assumptions.length > 0) {
    output += "\n\nPROPOSED NEGOTIATION ASSUMPTIONS (not stated in the source contract)\n";
    output += assumptions.map(assumption => `- ${assumption}`).join("\n");
    output += "\nReview these values; they are proposals, not extracted or agreed terms.\n";
  }

  return output;
}

/** localStorage key for persisting per-contract download selection */
const selectionKey = (id: number) => `redlineiq_selection_${id}`;
/** Browser-level preview preference; separate from per-contract download selection. */
const hideExcludedPreferenceKey = "redlineiq_hide_excluded";

function restoreHideExcludedPreference(): boolean {
  try {
    return localStorage.getItem(hideExcludedPreferenceKey) === "true";
  } catch {
    return false;
  }
}

interface StoredSelection {
  fingerprint: string;
  ids: number[];
}

/**
 * Content-based fingerprint of the current redlines array.
 * Because IDs are always assigned as 1..N on each generation, a pure
 * ID-subset check would incorrectly accept stale selections after
 * regeneration. Including a slice of each redline's content catches
 * regenerations that reuse the same IDs with different edits.
 */
function redlineFingerprint(redlines: Redline[]): string {
  return redlines
    .map(r => `${r.id}:${(r.originalText ?? r.replacementText ?? "").slice(0, 40)}`)
    .sort()
    .join("|");
}

/**
 * Restore the saved selection for a contract.
 * Returns the stored Set only when the stored fingerprint matches the
 * current redlines (guards against regenerated sets that reuse IDs).
 * Falls back to all-selected when nothing is stored, fingerprint is stale,
 * or redlines haven't loaded yet.
 */
function restoreSelection(contractId: number, redlines: Redline[]): Set<number> {
  const allIds = new Set(redlines.map(r => r.id));
  if (redlines.length === 0) return allIds;
  try {
    const raw = localStorage.getItem(selectionKey(contractId));
    if (raw) {
      const stored: StoredSelection = JSON.parse(raw);
      if (
        stored.fingerprint === redlineFingerprint(redlines) &&
        Array.isArray(stored.ids) &&
        stored.ids.every(id => allIds.has(id))
      ) {
        return new Set(stored.ids);
      }
    }
  } catch { /* ignore malformed data */ }
  return allIds;
}

export function RedlineViewer({ contractId, contractText, redlines, displayedVersion, contractName, open, onClose }: RedlineViewerProps) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloadRecoveryAction, setDownloadRecoveryAction] = useState<DownloadRecoveryAction>("retry");
  const [preparedDownload, setPreparedDownload] = useState<{
    url: string;
    filename: string;
    kind: "tracked" | "decision";
  } | null>(null);
  const [finalCopyError, setFinalCopyError] = useState<string | null>(null);
  const [activeRedline, setActiveRedline] = useState<number | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => restoreSelection(contractId, redlines));
  const [statusMap, setStatusMap] = useState<Record<number, EditStatus>>({});
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusLoadFailed, setStatusLoadFailed] = useState(false);
  const [statusSnapshotStale, setStatusSnapshotStale] = useState(false);
  const [statusLoadAttempt, setStatusLoadAttempt] = useState(0);
  const [savingStatusIds, setSavingStatusIds] = useState<Set<number>>(new Set());
  const [customReplacementTexts, setCustomReplacementTexts] = useState<Record<number, string>>(() =>
    Object.fromEntries(redlines.filter(redline => redline.customReplacementText !== undefined)
      .map(redline => [redline.id, redline.customReplacementText!])),
  );
  const [replacementDrafts, setReplacementDrafts] = useState<Record<number, string>>(() =>
    Object.fromEntries(redlines.map(redline => [
      redline.id,
      redline.customReplacementText ?? redline.replacementText,
    ])),
  );
  const [savingReplacementIds, setSavingReplacementIds] = useState<Set<number>>(new Set());
  const [replacementSaveErrors, setReplacementSaveErrors] = useState<Record<number, string>>({});
  const queryClient = useQueryClient();
  const [hideExcluded, setHideExcluded] = useState(restoreHideExcludedPreference);
  const redlineRefs = useRef<Record<number, HTMLElement | null>>({});
  const editSummaryRef = useRef<HTMLDivElement | null>(null);
  const statusSaveQueue = useRef(new Map<number, Promise<void>>());
  const statusSaveVersions = useRef(new Map<number, number>());
  const persistedStatusMap = useRef(new Map<number, EditStatus>());
  const reviewVersion = useRef<string | null>(null);
  const statusEpoch = useRef(0);
  const failedDownloadBody = useRef<{ ids?: number[]; version: string } | null>(null);
  const preparedDownloadUrl = useRef<string | null>(null);
  const preparedDownloadTimer = useRef<number | null>(null);
  const { toast } = useToast();

  const clearPreparedDownload = () => {
    if (preparedDownloadTimer.current !== null) {
      window.clearTimeout(preparedDownloadTimer.current);
      preparedDownloadTimer.current = null;
    }
    if (preparedDownloadUrl.current) {
      URL.revokeObjectURL(preparedDownloadUrl.current);
      preparedDownloadUrl.current = null;
    }
    setPreparedDownload(null);
  };

  useEffect(() => {
    if (!open) clearPreparedDownload();
  }, [open]);

  useEffect(() => () => {
    if (preparedDownloadTimer.current !== null) window.clearTimeout(preparedDownloadTimer.current);
    if (preparedDownloadUrl.current) URL.revokeObjectURL(preparedDownloadUrl.current);
  }, []);

  // Re-validate stored selection when redlines change (e.g. after regeneration).
  // If any stored ID no longer exists in the new redlines, reset to all-selected.
  useEffect(() => {
    setSelectedIds(restoreSelection(contractId, redlines));
  }, [redlines, contractId]);

  // Server decisions need a full-content identity, independent of the existing
  // localStorage selection fingerprint.
  const statusRedlineFingerprint = JSON.stringify(redlines);
  useEffect(() => {
    const restored = Object.fromEntries(redlines.filter(redline => redline.customReplacementText !== undefined)
      .map(redline => [redline.id, redline.customReplacementText!]));
    setCustomReplacementTexts(restored);
    setReplacementDrafts(Object.fromEntries(redlines.map(redline => [
      redline.id,
      restored[redline.id] ?? redline.replacementText,
    ])));
    setSavingReplacementIds(new Set());
    setReplacementSaveErrors({});
  }, [contractId, displayedVersion, statusRedlineFingerprint]);

  const getReplacementText = (redline: Redline) =>
    customReplacementTexts[redline.id] ?? effectiveReplacementText(redline);

  useEffect(() => {
    let cancelled = false;
    statusEpoch.current++;
    const redlineIds = new Set(redlines.map(redline => redline.id));
    setStatusMap({});
    setStatusLoadFailed(false);
    setStatusSnapshotStale(false);
    setSavingStatusIds(new Set());
    reviewVersion.current = null;
    persistedStatusMap.current = new Map();
    statusSaveQueue.current = new Map();
    statusSaveVersions.current = new Map();
    failedDownloadBody.current = null;
    setDownloadError(null);
    setCopyError(null);
    setCopied(false);
    if (redlineIds.size === 0) {
      setStatusLoading(false);
      return;
    }
    setStatusLoading(true);
    loadRedlineReview(contractId, displayedVersion)
      .then(data => {
        const restored: Record<number, EditStatus> = {};
        for (const [id, status] of Object.entries(data.statuses || {})) {
          const redlineId = Number(id);
          if (redlineIds.has(redlineId) && (status === "accepted" || status === "rejected")) {
            restored[redlineId] = status;
          }
        }
        if (!cancelled) {
          reviewVersion.current = displayedVersion;
          setStatusMap(restored);
          persistedStatusMap.current = new Map(
            Object.entries(restored).map(([id, status]) => [Number(id), status]),
          );
        }
      })
      .catch(error => {
        if (!cancelled) {
          const stale = error instanceof StaleRedlineReviewError;
          setStatusLoadFailed(true);
          setStatusSnapshotStale(stale);
          toast({
            title: stale ? "These edits have changed" : "Could not load saved edit decisions",
            description: stale ? error.message : "Your Accept/Reject choices could not be restored. Please refresh and try again.",
            variant: "destructive",
          });
        }
      })
      .finally(() => {
        if (!cancelled) setStatusLoading(false);
      });
    return () => {
      cancelled = true;
      statusEpoch.current++;
    };
  }, [contractId, displayedVersion, statusRedlineFingerprint, statusLoadAttempt, toast]);

  // Persist the selection to localStorage whenever it changes.
  // Guard: skip write when redlines haven't loaded (avoids overwriting a saved
  // selection with an empty-array snapshot from a transient loading state).
  useEffect(() => {
    if (redlines.length === 0) return;
    const data: StoredSelection = {
      fingerprint: redlineFingerprint(redlines),
      ids: Array.from(selectedIds),
    };
    localStorage.setItem(selectionKey(contractId), JSON.stringify(data));
  }, [selectedIds, contractId, redlines]);

  // Remember this display preference across contract views and browser sessions.
  // It does not affect which edits are included in the Word download.
  useEffect(() => {
    try {
      localStorage.setItem(hideExcludedPreferenceKey, String(hideExcluded));
    } catch {
      // The preview remains usable when browser storage is unavailable.
    }
  }, [hideExcluded]);

  const allSelected = selectedIds.size === redlines.length;
  const noneSelected = selectedIds.size === 0;
  const excludedCount = redlines.length - selectedIds.size;
  const hiddenExcludedCount = hideExcluded ? excludedCount : 0;

  const toggleId = (id: number) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const selectAll = () => setSelectedIds(new Set(redlines.map(r => r.id)));
  const deselectAll = () => setSelectedIds(new Set());

  const handleDownloadDocx = async (retry = false) => {
    if (redlines.length === 0) return;
    if (unsavedReplacementIds.length > 0) {
      setDownloadRecoveryAction("review");
      setDownloadError(`Save custom wording for edits ${unsavedReplacementIds.join(", ")} before exporting.`);
      scrollToRedline(unsavedReplacementIds[0]);
      return;
    }
    if (selectedPlaceholderIssues.length > 0) {
      setDownloadRecoveryAction("review");
      setDownloadError("Resolve bracketed placeholders in the selected edits before downloading.");
      return;
    }
    if (selectedConflictGroups.length > 0) {
      setDownloadRecoveryAction("review");
      setDownloadError("The selected edits overlap the same source wording. Include only one conflicting edit in each DOCX.");
      return;
    }
    if (!displayedVersion) {
      setDownloadRecoveryAction("reload");
      setDownloadError("The edit version is unavailable. Reload this page before downloading.");
      return;
    }
    const body = retry && failedDownloadBody.current
      ? { ...failedDownloadBody.current, ids: failedDownloadBody.current.ids?.slice() }
      : { ids: Array.from(selectedIds), version: displayedVersion };
    let recoveryAction: DownloadRecoveryAction = "retry";
    setDownloading(true);
    try {
      const res = await fetch(`/api/contracts/${contractId}/export/redlines`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const error = await res.json().catch(() => null);
        if (error?.code === "REDLINE_VERSION_CONFLICT") {
          recoveryAction = "reload";
          throw new Error("These edits have changed. Reload this page to load the current version before downloading.");
        }
        if (error?.code === "ASSESSMENT_INCOMPLETE") {
          recoveryAction = "close";
          throw new Error("The assessment is incomplete. Close this viewer and retry the analysis before exporting edits.");
        }
        if (error?.code === "REDLINE_CONFLICTS" || error?.code === "UNRESOLVED_REDLINE_PLACEHOLDERS") {
          recoveryAction = "review";
        }
        throw new Error(error?.message || "Your redlined contract didn't download. Please try again.");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const filename = `${contractName.replace(/[^a-zA-Z0-9_-]/g, "_")}_redlined.docx`;
      if (preparedDownloadTimer.current !== null) window.clearTimeout(preparedDownloadTimer.current);
      if (preparedDownloadUrl.current) URL.revokeObjectURL(preparedDownloadUrl.current);
      preparedDownloadUrl.current = url;
      setPreparedDownload({ url, filename, kind: "tracked" });
      preparedDownloadTimer.current = window.setTimeout(() => {
        if (preparedDownloadUrl.current !== url) return;
        URL.revokeObjectURL(url);
        preparedDownloadUrl.current = null;
        preparedDownloadTimer.current = null;
        setPreparedDownload(null);
      }, 5 * 60 * 1000);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      failedDownloadBody.current = null;
      setDownloadError(null);
      setDownloadRecoveryAction("retry");
      toast({
        title: "Download started",
        description: "Your redlined contract is downloading.",
      });
    } catch (error) {
      failedDownloadBody.current = recoveryAction === "retry" ? { ...body, ids: body.ids?.slice() } : null;
      setDownloadRecoveryAction(recoveryAction);
      setDownloadError(error instanceof Error ? error.message : "Your redlined contract didn't download. Please try again.");
      toast({
        title: "Download failed",
        description: "Please try again.",
        variant: "destructive",
      });
    } finally {
      setDownloading(false);
    }
  };

  const handleDecisionCopy = async () => {
    if (statusLoading || statusLoadFailed || statusSnapshotStale || !displayedVersion
      || savingStatusIds.size > 0 || savingReplacementIds.size > 0 || downloading) return;
    setFinalCopyError(null);
    if (unsavedReplacementIds.length > 0) {
      setFinalCopyError(`Save custom wording for edits ${unsavedReplacementIds.join(", ")} before creating a decision copy.`);
      scrollToRedline(unsavedReplacementIds[0]);
      return;
    }
    const pending = redlines.filter(redline => getStatus(redline.id) !== "accepted" && getStatus(redline.id) !== "rejected");
    if (pending.length > 0) {
      setFinalCopyError(`Decide every edit first. Pending edits: ${pending.map(redline => redline.id).join(", ")}.`);
      editSummaryRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    setDownloading(true);
    try {
      const response = await fetch(`/api/contracts/${contractId}/export/redlines/final-copy`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: displayedVersion }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        if (error?.code === "REDLINE_VERSION_CONFLICT") {
          setStatusLoadFailed(true);
          setStatusSnapshotStale(true);
          reviewVersion.current = null;
        }
        throw new Error(error?.message || "Could not create the decision copy.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const filename = `${contractName.replace(/[^a-zA-Z0-9_-]/g, "_")}_decision_copy.docx`;
      if (preparedDownloadTimer.current !== null) window.clearTimeout(preparedDownloadTimer.current);
      if (preparedDownloadUrl.current) URL.revokeObjectURL(preparedDownloadUrl.current);
      preparedDownloadUrl.current = url;
      setPreparedDownload({ url, filename, kind: "decision" });
      preparedDownloadTimer.current = window.setTimeout(() => {
        if (preparedDownloadUrl.current !== url) return;
        URL.revokeObjectURL(url);
        preparedDownloadUrl.current = null;
        preparedDownloadTimer.current = null;
        setPreparedDownload(null);
      }, 5 * 60 * 1000);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      toast({ title: "Decision copy started", description: "Your saved choices were applied to a draft copy." });
    } catch (error) {
      setFinalCopyError(error instanceof Error ? error.message : "Could not create the decision copy.");
    } finally {
      setDownloading(false);
    }
  };

  const segments = buildSegments(contractText, redlines);
  const insertionRedlines = redlines.filter(r => !r.originalText || r.originalText.trim() === "");
  const unmatchedRedlines = redlines.filter(
    r => r.originalText && r.originalText.trim() !== "" && (r.start === undefined || r.end === undefined)
  );

  const getStatus = (id: number): EditStatus => statusMap[id] ?? "pending";
  const allIds = redlines.map(r => r.id);
  const acceptedCount = redlines.filter(r => statusMap[r.id] === "accepted").length;
  const rejectedCount = redlines.filter(r => statusMap[r.id] === "rejected").length;
  const pendingCount = redlines.length - acceptedCount - rejectedCount;
  const liabilityWarnings = residualUnlimitedLiability(contractText,
    redlines.filter(redline => selectedIds.has(redline.id))
      .map(redline => ({ ...redline, customReplacementText: getReplacementText(redline) })));
  const selectedConflictGroups = findRedlineConflicts(contractText, redlines.filter(redline => selectedIds.has(redline.id)))
    .map(group => group.redlineIds);
  const acceptedConflictGroups = findRedlineConflicts(contractText, redlines.filter(redline => statusMap[redline.id] === "accepted"))
    .map(group => group.redlineIds);
  const placeholderIssues = redlines.flatMap(redline =>
    unresolvedRedlinePlaceholders(getReplacementText(redline))
      .map(placeholder => ({ redlineId: redline.id, placeholder })),
  );
  const selectedPlaceholderIssues = placeholderIssues.filter(issue => selectedIds.has(issue.redlineId));
  const acceptedPlaceholderIssues = placeholderIssues.filter(issue => statusMap[issue.redlineId] === "accepted");
  const assumptionIssues = redlines.flatMap(redline =>
    unsupportedCommercialAssumptions(getReplacementText(redline), contractText)
      .map(term => ({ redlineId: redline.id, term })),
  );
  const unsavedReplacementIds = redlines
    .filter(redline => (replacementDrafts[redline.id] ?? getReplacementText(redline)).trim() !== getReplacementText(redline).trim())
    .map(redline => redline.id);
  const exportBlockerMap = new Map<number, { reasons: string[]; targets: Set<string> }>();
  const addExportBlocker = (editId: number, target: string, reason: string) => {
    const blocker = exportBlockerMap.get(editId) ?? { reasons: [], targets: new Set<string>() };
    if (!blocker.reasons.includes(reason)) blocker.reasons.push(reason);
    blocker.targets.add(target);
    exportBlockerMap.set(editId, blocker);
  };
  for (const redline of redlines.filter(edit => getStatus(edit.id) === "pending")) {
    addExportBlocker(redline.id, "decision copy", "Choose Accept or Reject; a decision copy needs every edit decided.");
  }
  for (const issue of selectedPlaceholderIssues) {
    addExportBlocker(issue.redlineId, "tracked-changes DOCX", `Resolve placeholder ${issue.placeholder} in this selected edit.`);
  }
  for (const issue of acceptedPlaceholderIssues) {
    addExportBlocker(issue.redlineId, "decision copy", `Resolve placeholder ${issue.placeholder} in this accepted edit.`);
  }
  for (const group of selectedConflictGroups) {
    for (const id of group) {
      const others = group.filter(other => other !== id).map(other => `Edit ${other}`).join(", ");
      addExportBlocker(id, "tracked-changes DOCX", `Overlaps with ${others}; include only one.`);
    }
  }
  for (const group of acceptedConflictGroups) {
    for (const id of group) {
      const others = group.filter(other => other !== id).map(other => `Edit ${other}`).join(", ");
      addExportBlocker(id, "decision copy", `Overlaps with ${others}; accept only one.`);
    }
  }
  for (const id of unsavedReplacementIds) {
    addExportBlocker(id, "tracked-changes DOCX and decision copy", "Save the edited wording before exporting so the file matches what is shown.");
  }
  for (const id of savingReplacementIds) {
    addExportBlocker(id, "tracked-changes DOCX and decision copy", "Wait for the custom wording to finish saving.");
  }
  for (const id of savingStatusIds) {
    addExportBlocker(id, "decision copy", "Wait for the Accept/Reject choice to finish saving.");
  }
  const hasUniqueSourceLocation = (redline: Redline) => {
    if (!redline.originalText.trim()) return true;
    if (Number.isInteger(redline.start) && Number.isInteger(redline.end)
      && redline.start! >= 0 && redline.end! > redline.start!
      && contractText.slice(redline.start, redline.end) === redline.originalText) return true;
    const first = contractText.indexOf(redline.originalText);
    return first >= 0 && contractText.indexOf(redline.originalText, first + 1) < 0;
  };
  for (const redline of redlines.filter(edit => getStatus(edit.id) === "accepted" && !hasUniqueSourceLocation(edit))) {
    addExportBlocker(redline.id, "decision copy", "The quoted source appears more than once or no longer has a verified location.");
  }
  const exportBlockers: RedlineExportBlocker[] = Array.from(exportBlockerMap, ([editId, blocker]) => ({
    editId,
    reasons: blocker.reasons,
    targets: Array.from(blocker.targets),
  })).sort((first, second) => first.editId - second.editId);
  const globalExportBlockers: string[] = [];
  if (statusLoading) globalExportBlockers.push("Saved Accept/Reject choices are still loading.");
  else if (statusLoadFailed) globalExportBlockers.push("Saved choices could not be loaded. Retry loading them before creating a decision copy.");
  else if (statusSnapshotStale) globalExportBlockers.push("This edit snapshot is stale. Reload the contract before exporting.");
  if (!displayedVersion) globalExportBlockers.push("The displayed edit version is unavailable. Reload before exporting.");
  const bulkDecisionsDisabled = statusLoading || statusLoadFailed || statusSnapshotStale
    || savingStatusIds.size > 0 || redlines.length === 0;

  const saveStatus = (id: number, status: EditStatus) => {
    const epoch = statusEpoch.current;
    const editVersion = reviewVersion.current;
    const persistedStatuses = persistedStatusMap.current;
    const version = (statusSaveVersions.current.get(id) || 0) + 1;
    statusSaveVersions.current.set(id, version);
    setSavingStatusIds(current => new Set(current).add(id));
    const previousRequest = statusSaveQueue.current.get(id) || Promise.resolve();
    const request = previousRequest.catch(() => undefined).then(async () => {
      const response = await fetch(`/api/contracts/${contractId}/redline-statuses/${id}`, {
        method: "PUT",
        credentials: "include",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, version: editVersion }),
      });
      if (response.status === 409) throw new StaleRedlineReviewError();
      if (!response.ok) throw new Error("Could not save the edit decision.");
      if (status === "pending") persistedStatuses.delete(id);
      else persistedStatuses.set(id, status);
      void queryClient.invalidateQueries({ queryKey: ["/api/contracts"] });
    });
    statusSaveQueue.current.set(id, request);
    void request.catch((error: unknown) => {
      if (statusEpoch.current !== epoch || statusSaveVersions.current.get(id) !== version) return;
      const persistedStatus = persistedStatuses.get(id) || "pending";
      setStatusMap(current => {
        const restored = { ...current };
        if (persistedStatus === "pending") delete restored[id];
        else restored[id] = persistedStatus;
        return restored;
      });
      const stale = error instanceof StaleRedlineReviewError;
      if (stale) {
        setStatusLoadFailed(true);
        setStatusSnapshotStale(true);
        reviewVersion.current = null;
        setCopied(false);
      }
      toast({
        title: stale ? "These edits have changed" : "Could not save edit decision",
        description: stale ? error.message : "Your previous saved choice was kept. Please try again.",
        variant: "destructive",
      });
    }).finally(() => {
      if (statusEpoch.current === epoch && statusSaveQueue.current.get(id) === request) {
        statusSaveQueue.current.delete(id);
        setSavingStatusIds(current => {
          const next = new Set(current);
          next.delete(id);
          return next;
        });
      }
    });
  };

  const saveReplacement = async (redline: Redline) => {
    if (statusLoading || statusLoadFailed || statusSnapshotStale || !reviewVersion.current) return;
    const epoch = statusEpoch.current;
    const replacementText = (replacementDrafts[redline.id] ?? getReplacementText(redline)).trim();
    if (!replacementText) {
      setReplacementSaveErrors(current => ({ ...current, [redline.id]: "Replacement wording cannot be empty." }));
      return;
    }

    const version = reviewVersion.current;
    setSavingReplacementIds(current => new Set(current).add(redline.id));
    setReplacementSaveErrors(current => {
      const next = { ...current };
      delete next[redline.id];
      return next;
    });
    try {
      const response = await fetch(`/api/contracts/${contractId}/redlines/${redline.id}/replacement`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ replacementText, version }),
      });
      const body = await response.json().catch(() => null);
      if (statusEpoch.current !== epoch) return;
      if (response.status === 409) {
        reviewVersion.current = null;
        setStatusLoadFailed(true);
        setStatusSnapshotStale(true);
        setCopied(false);
        throw new Error(body?.message || "These edits have changed. Reload before saving custom wording.");
      }
      if (!response.ok) throw new Error(body?.message || "Could not save custom wording.");

      const saved = body.redline as Redline;
      setDownloadError(null);
      setFinalCopyError(null);
      // Keep the effective saved value even when resetting to generated wording:
      // the displayed snapshot may still contain the previous custom property.
      setCustomReplacementTexts(current => ({ ...current, [redline.id]: saved.replacementText }));
      setReplacementDrafts(current => ({ ...current, [redline.id]: saved.replacementText }));
      void queryClient.invalidateQueries({ queryKey: ["/api/contracts"] });
    } catch (error) {
      if (statusEpoch.current !== epoch) return;
      setReplacementSaveErrors(current => ({
        ...current,
        [redline.id]: error instanceof Error ? error.message : "Could not save custom wording.",
      }));
    } finally {
      if (statusEpoch.current === epoch) {
        setSavingReplacementIds(current => {
          const next = new Set(current);
          next.delete(redline.id);
          return next;
        });
      }
    }
  };

  const setDecision = (id: number, requested: "accepted" | "rejected") => {
    if (statusLoading || statusLoadFailed || !reviewVersion.current) return;
    setFinalCopyError(null);
    const next = getStatus(id) === requested ? "pending" : requested;
    setStatusMap(current => {
      const updated = { ...current };
      if (next === "pending") delete updated[id];
      else updated[id] = next;
      return updated;
    });
    saveStatus(id, next);
  };

  const setAllDecisions = (requested: "accepted" | "rejected") => {
    if (statusLoading || statusLoadFailed || !reviewVersion.current || savingStatusIds.size > 0) return;
    setFinalCopyError(null);
    const changed = redlines.filter(redline => getStatus(redline.id) !== requested);
    if (changed.length === 0) return;

    setStatusMap(current => {
      const updated = { ...current };
      for (const redline of changed) updated[redline.id] = requested;
      return updated;
    });
    for (const redline of changed) saveStatus(redline.id, requested);
  };

  const toggleAccept = (id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setDecision(id, "accepted");
  };

  const toggleReject = (id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setDecision(id, "rejected");
  };

  const copyUnavailable = acceptedCount === 0 || statusLoading || statusLoadFailed || statusSnapshotStale || savingStatusIds.size > 0
    || savingReplacementIds.size > 0 || unsavedReplacementIds.length > 0
    || acceptedPlaceholderIssues.length > 0 || acceptedConflictGroups.length > 0;

  const handleCopy = async () => {
    if (copyUnavailable) return;
    const clean = buildCleanCopy(contractText, redlines, statusMap, customReplacementTexts);
    if (!clean) return;
    setCopied(false);
    setCopyError(null);
    try {
      await copyText(
        clean,
        navigator.clipboard && window.isSecureContext ? text => navigator.clipboard.writeText(text) : undefined,
        fallbackCopy,
      );
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (error) {
      setCopyError(error instanceof Error ? error.message : "Could not copy these edits. Please try again.");
    }
  };

  const fallbackCopy = (text: string): boolean => {
    const previousFocus = document.activeElement;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    try {
      document.body.appendChild(ta);
      ta.select();
      return document.execCommand("copy");
    } finally {
      ta.remove();
      if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
    }
  };

  const scrollToRedline = (id: number) => {
    setActiveRedline(id);
    const el = redlineRefs.current[id] || document.querySelector<HTMLElement>(`[data-testid="redline-summary-${id}"]`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const navigateRedline = (direction: "prev" | "next") => {
    if (allIds.length === 0) return;
    if (activeRedline === null) {
      scrollToRedline(allIds[0]);
      return;
    }
    const currentIdx = allIds.indexOf(activeRedline);
    const nextIdx = direction === "next"
      ? (currentIdx + 1) % allIds.length
      : (currentIdx - 1 + allIds.length) % allIds.length;
    scrollToRedline(allIds[nextIdx]);
  };

  const statusBadge = (id: number) => {
    const status = getStatus(id);
    if (status === "accepted") return (
      <Badge className="text-[10px] px-1.5 py-0 bg-green-100 text-green-700 border-green-300 dark:bg-green-900/40 dark:text-green-400 dark:border-green-700" data-testid={`status-accepted-${id}`}>
        Accepted
      </Badge>
    );
    if (status === "rejected") return (
      <Badge className="text-[10px] px-1.5 py-0 bg-gray-100 text-gray-500 border-gray-300 dark:bg-gray-800 dark:text-gray-400 dark:border-gray-600" data-testid={`status-rejected-${id}`}>
        Rejected
      </Badge>
    );
    return null;
  };

  const acceptRejectButtons = (id: number) => {
    const status = getStatus(id);
    return (
      <div className="flex items-center gap-1" onClick={e => e.stopPropagation()}>
        <Button
          size="icon"
          variant="ghost"
          className={`h-6 w-6 rounded-full transition-colors ${status === "accepted" ? "bg-green-100 text-green-700 hover:bg-green-200 dark:bg-green-900/40 dark:text-green-400" : "text-muted-foreground hover:bg-green-50 hover:text-green-700 dark:hover:bg-green-900/20"}`}
          onClick={(e) => toggleAccept(id, e)}
          disabled={statusLoading || statusLoadFailed}
          title={status === "accepted" ? "Undo accept" : "Accept this edit"}
          data-testid={`button-accept-${id}`}
        >
          <ThumbsUp className="h-3 w-3" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className={`h-6 w-6 rounded-full transition-colors ${status === "rejected" ? "bg-gray-100 text-gray-500 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-400" : "text-muted-foreground hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800"}`}
          onClick={(e) => toggleReject(id, e)}
          disabled={statusLoading || statusLoadFailed}
          title={status === "rejected" ? "Undo reject" : "Reject this edit"}
          data-testid={`button-reject-${id}`}
        >
          <ThumbsDown className="h-3 w-3" />
        </Button>
      </div>
    );
  };

  return (
    <Sheet open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent
        side="right"
        className="w-screen max-w-none sm:max-w-none flex flex-col p-0 gap-0 [&>button:last-child]:hidden"
        data-testid="redline-viewer"
      >
        {/* Header */}
        <div className="px-4 py-2 border-b text-xs text-muted-foreground" role="status" data-testid="redline-save-status">
          {statusLoading ? "Loading saved decisions…" : statusSnapshotStale ? (
            <>
              These edits have changed.{" "}
              <button className="underline" onClick={() => window.location.reload()}>
                Reload contract
              </button>
            </>
          ) : statusLoadFailed ? (
            <>
              Saved decisions could not be loaded.{" "}
              <button className="underline" onClick={() => setStatusLoadAttempt(attempt => attempt + 1)}>
                Retry
              </button>
            </>
          ) : savingReplacementIds.size > 0 ? "Saving custom wording…"
            : savingStatusIds.size > 0 ? "Saving decisions…" : "Decisions saved to your account."}
        </div>
        <SheetHeader className="flex flex-col sm:flex-row items-start sm:items-center justify-between px-4 py-3 border-b shrink-0 gap-3">
          <div className="flex items-center gap-2 min-w-0 w-full sm:w-auto sm:flex-1">
            <FileEdit className="h-5 w-5 text-primary shrink-0" />
            <SheetTitle className="text-base truncate">Redlined: {contractName}</SheetTitle>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto">
            <div className="hidden sm:flex items-center gap-1 mr-2">
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                onClick={() => navigateRedline("prev")}
                data-testid="button-redline-prev"
                title="Previous edit"
              >
                <ChevronUp className="h-4 w-4" />
              </Button>
              <span className="text-xs text-muted-foreground min-w-[4rem] text-center">
                {redlines.length} edit{redlines.length !== 1 ? "s" : ""}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                onClick={() => navigateRedline("next")}
                data-testid="button-redline-next"
                title="Next edit"
              >
                <ChevronDown className="h-4 w-4" />
              </Button>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleDownloadDocx()}
              disabled={downloading || redlines.length === 0 || savingReplacementIds.size > 0}
              data-testid="button-download-docx"
              className="h-8 text-xs"
              title={redlines.length === 0 ? "There are no proposed edits to download"
                : savingReplacementIds.size > 0 ? "Wait for custom wording to finish saving"
                  : selectedPlaceholderIssues.length > 0 ? "Resolve placeholders in selected edits before downloading"
                    : selectedConflictGroups.length > 0 ? "Include only one edit from each conflicting group"
                      : noneSelected ? "Downloads a clean copy with no tracked changes" : undefined}
            >
              {redlines.length === 0 ? (
                <><Download className="h-3.5 w-3.5 mr-1.5" />No edits to download</>
              ) : downloading ? (
                <><Download className="h-3.5 w-3.5 mr-1.5 animate-bounce" />Downloading...</>
              ) : noneSelected ? (
                <><Download className="h-3.5 w-3.5 mr-1.5" />Download clean copy</>
              ) : (
                <>
                  <Download className="h-3.5 w-3.5 mr-1.5" />
                  Download .docx
                  {!allSelected && (
                    <span className="ml-1 text-muted-foreground">({selectedIds.size}/{redlines.length})</span>
                  )}
                </>
              )}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleDecisionCopy}
              disabled={redlines.length === 0 || statusLoading || statusLoadFailed || statusSnapshotStale
                || savingStatusIds.size > 0 || savingReplacementIds.size > 0 || downloading}
              data-testid="button-download-decision-copy"
              className="h-8 text-xs"
              title="Applies accepted edits, leaves rejected wording unchanged, and requires every edit to be decided."
            >
              Download decision copy
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleCopy}
              disabled={copyUnavailable}
              data-testid="button-copy-redlined-text"
              className="h-8 text-xs"
              title={redlines.length === 0 ? "There are no proposed edits to copy"
                : acceptedPlaceholderIssues.length > 0 ? "Resolve placeholders in accepted edits before copying"
                  : acceptedConflictGroups.length > 0 ? "Accept only one edit from each conflicting group before copying"
                    : statusLoadFailed ? "Reload saved decisions before copying"
                      : savingStatusIds.size > 0 ? "Wait for decisions to save before copying"
                        : acceptedCount === 0 ? "Accept at least one edit to copy"
                          : `Copy ${acceptedCount} accepted edit${acceptedCount !== 1 ? "s" : ""}`}
            >
              {copied ? (
                <><Check className="h-3.5 w-3.5 mr-1.5 text-green-600" />Copied</>
              ) : (
                <><Copy className="h-3.5 w-3.5 mr-1.5" />Copy{acceptedCount > 0 ? ` (${acceptedCount})` : ""}</>
              )}
            </Button>
            <Button variant="ghost" size="icon" className="h-8 w-8" onClick={onClose} aria-label="Close redline review" data-testid="button-close-redlines">
              <X className="h-4 w-4" />
            </Button>
          </div>
        </SheetHeader>

        <p className="mx-4 mt-2 rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
          data-testid="decision-copy-format-disclosure">
          Both DOCX files are rebuilt from extracted text. Original fonts, tables, page layout, signatures, and scanned images are not preserved.
        </p>

        {copyError && (
          <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm" role="alert" data-testid="redline-copy-error">
            <span>{copyError}</span>
            <Button variant="outline" size="sm" onClick={handleCopy} disabled={copyUnavailable} data-testid="button-retry-redline-copy">
              Try Again
            </Button>
          </div>
        )}

        <div className="max-h-[32vh] shrink-0 overflow-y-auto break-words pb-2">
        {preparedDownload && (
          <div
            className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm"
            role="status"
            data-testid="redline-prepared-download"
          >
            <span>{preparedDownload.kind === "tracked"
              ? "Your tracked-changes DOCX is ready with the selected edits. If the download did not start, save it here."
              : "Your decision-copy draft is ready with saved choices applied. If the download did not start, save it here."}</span>
            <a
              href={preparedDownload.url}
              download={preparedDownload.filename}
              className="font-medium text-primary underline underline-offset-4"
              data-testid="button-save-prepared-docx"
            >
              Save prepared DOCX
            </a>
          </div>
        )}

        {downloadError && (
          <div
            className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm"
            role="alert"
            data-testid="redline-download-error"
          >
            <span>{downloadError}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={
                downloadRecoveryAction === "reload"
                  ? () => window.location.reload()
                  : downloadRecoveryAction === "close"
                    ? onClose
                    : downloadRecoveryAction === "review"
                      ? () => editSummaryRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
                      : () => handleDownloadDocx(true)
              }
              disabled={downloading}
              data-testid={
                downloadRecoveryAction === "reload"
                  ? "button-reload-redline-review"
                  : downloadRecoveryAction === "close"
                    ? "button-close-redline-review"
                    : downloadRecoveryAction === "review"
                      ? "button-review-redline-safety"
                      : "button-retry-redline-download"
              }
            >
              {downloading
                ? "Retrying…"
                : downloadRecoveryAction === "reload"
                  ? "Reload page"
                : downloadRecoveryAction === "close"
                  ? "Close review"
                  : downloadRecoveryAction === "review"
                    ? "Review edits"
                    : "Try Again"}
            </Button>
          </div>
        )}

        {finalCopyError && (
          <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm"
            role="alert" data-testid="decision-copy-error">
            <span>{finalCopyError}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => editSummaryRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
              data-testid="button-review-decision-copy">Review decisions</Button>
          </div>
        )}

        {redlines.length > 0 && (
          <RedlineExportChecklist
            acceptedCount={acceptedCount}
            rejectedCount={rejectedCount}
            pendingCount={pendingCount}
            selectedCount={selectedIds.size}
            totalCount={redlines.length}
            blockers={exportBlockers}
            globalBlockers={globalExportBlockers}
            statusFor={getStatus}
            isIncludedInTrackedCopy={id => selectedIds.has(id)}
            onOpenEdit={scrollToRedline}
          />
        )}

        {liabilityWarnings.length > 0 && (
          <div className="mx-4 mt-3 max-h-32 shrink-0 overflow-y-auto rounded-md border border-amber-400 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:bg-amber-950/30 dark:text-amber-100"
            role="alert" data-testid="redline-liability-warning">
            <strong className="block">Check potentially conflicting liability wording.</strong>
            <p className="text-xs">A selected proposal adds a liability cap but leaves this unlimited-liability text elsewhere. Review both clauses; uncheck the cap proposal if they cannot be reconciled. This is a limited wording check, not legal validation.</p>
            <ul className="mt-1 list-disc pl-5 text-xs">
              {liabilityWarnings.map(quote => <li key={quote}>{quote}</li>)}
            </ul>
          </div>
        )}

        {assumptionIssues.length > 0 && (
          <div
            className="mx-4 mt-3 rounded-md border border-blue-300/60 bg-blue-50 px-3 py-2 text-sm text-blue-950 dark:bg-blue-950/30 dark:text-blue-100"
            role="status"
            data-testid="redline-assumption-warning"
          >
            <strong className="block">Some proposed values are not stated in the source contract.</strong>
            <span className="block text-xs">They are negotiation assumptions, not extracted or agreed terms. Review or edit them in Edit Summary.</span>
            <ul className="mt-1 list-disc pl-5 text-xs">
              {assumptionIssues.map((issue, index) => (
                <li key={`${issue.redlineId}-${index}`}>Edit {issue.redlineId}: {issue.term}</li>
              ))}
            </ul>
          </div>
        )}

        </div>
        {/* Legend */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 bg-muted/30 border-b text-xs shrink-0">
          <span className="flex items-center gap-1.5">
            <span className="line-through text-red-600 dark:text-red-400">Deleted text</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="underline text-green-700 dark:text-green-400">Added text</span>
          </span>
          {redlines.length > 0 && (
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <ThumbsUp className="h-3 w-3" /> Accept &nbsp;/&nbsp; <ThumbsDown className="h-3 w-3" /> Reject each edit
            </span>
          )}
          <span className="flex items-center gap-1 text-muted-foreground border-l border-border pl-4">
            <CheckSquare className="h-3 w-3 shrink-0" /> checked = included in download
          </span>
          {redlines.length > 0 && <span className="text-muted-foreground">Tracked-changes export uses checked edits; decision copy applies accepted edits only and requires every edit decided.</span>}
          <span className="text-muted-foreground ml-auto flex items-center gap-2">
            {redlines.length} edit{redlines.length !== 1 ? "s" : ""}
            {!allSelected && (
              <Button
                variant="outline"
                size="sm"
                className="h-6 text-xs px-2 gap-1"
                onClick={() => setHideExcluded(prev => !prev)}
                aria-pressed={hideExcluded}
                aria-label={hideExcluded
                  ? `Show ${excludedCount} excluded edits in the preview`
                  : `Hide ${excludedCount} excluded edits from the preview`}
                data-testid="button-toggle-hide-excluded"
                title={hideExcluded ? "Show excluded edits in preview" : "Hide excluded edits from preview"}
              >
                {hideExcluded ? (
                  <>
                    <Eye className="h-3 w-3" />
                    Show excluded
                    {hiddenExcludedCount > 0 && (
                      <Badge
                        variant="secondary"
                        className="h-4 px-1 text-[10px] text-amber-900 dark:bg-amber-900/40 dark:text-amber-200"
                        data-testid="badge-hidden-excluded-count"
                      >
                        {hiddenExcludedCount} hidden
                      </Badge>
                    )}
                  </>
                ) : (
                  <><EyeOff className="h-3 w-3" />Hide excluded</>
                )}
              </Button>
            )}
          </span>
        </div>

        {/* Excluded edits banner */}
        {!allSelected && redlines.length > 0 && (
          <div
            className="flex items-center gap-2 px-4 py-2 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 shrink-0"
            data-testid="banner-excluded-edits"
          >
            <Info className="h-3.5 w-3.5 shrink-0" />
            <button
              type="button"
              className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 text-left underline underline-offset-2 hover:text-amber-900 dark:hover:text-amber-200"
              onClick={() => editSummaryRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
              aria-label={hideExcluded
                ? `Manage ${hiddenExcludedCount} edits hidden from preview and excluded from the Word download`
                : `Manage ${excludedCount} edits excluded from the Word download`}
              data-testid="button-excluded-edit-count"
            >
              {hideExcluded ? (
                <>
                  <strong>{hiddenExcludedCount} edit{hiddenExcludedCount !== 1 ? "s" : ""} hidden</strong>
                  <span>from preview and excluded from the Word download — review in Edit Summary</span>
                </>
              ) : (
                <>
                  <strong>{excludedCount} edit{excludedCount !== 1 ? "s" : ""} excluded</strong>
                  <span>from the Word download — review in Edit Summary</span>
                </>
              )}
            </button>
          </div>
        )}

        {/* Contract body with inline diffs */}
        <div className="flex-1 overflow-y-auto">
          {redlines.length === 0 && (
            <div className="mx-5 mt-5 rounded-md border bg-muted/30 px-4 py-3 text-sm" role="status" data-testid="redline-empty-state">
              <strong className="block">No proposed edits are available</strong>
              <span className="text-muted-foreground">This contract is shown unchanged. Review the Risks tab for findings and recommendations.</span>
            </div>
          )}
          <div className="px-5 py-5 font-mono text-sm leading-relaxed whitespace-pre-wrap" data-testid="redline-contract-body">
            {segments.map((seg, i) => {
              if (seg.type === "text") {
                return <span key={i}>{seg.content}</span>;
              }
              const r = seg.redline!;
              const isActive = activeRedline === r.id;
              const status = getStatus(r.id);
              const isSelected = selectedIds.has(r.id);
              if (!isSelected && hideExcluded) {
                return <span key={i}>{seg.content}</span>;
              }
              return (
                <span
                  key={i}
                  ref={(el) => { redlineRefs.current[r.id] = el; }}
                  className={`relative cursor-pointer transition-all rounded-sm ${isActive ? "outline outline-2 outline-primary/60 outline-offset-1" : ""} ${!isSelected ? "opacity-40" : status === "accepted" ? "bg-green-50 dark:bg-green-950/30" : status === "rejected" ? "opacity-40" : ""}`}
                  onClick={() => setActiveRedline(isActive ? null : r.id)}
                  title={!isSelected ? "Excluded from download — check in Edit Summary to include" : undefined}
                  data-testid={`redline-edit-${r.id}`}
                >
                  {/* Deleted text */}
                  <span className="line-through text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30 px-0.5">
                    {seg.content}
                  </span>
                  {/* Inserted text */}
                  <span className="underline text-green-700 dark:text-green-400 bg-green-50 dark:bg-green-900/30 px-0.5">
                    {getReplacementText(r)}
                  </span>
                  {/* Edit number badge */}
                  <sup className="ml-0.5 text-[10px] font-bold text-primary cursor-pointer select-none" title={r.reason}>
                    [{r.id}]
                  </sup>
                  {/* Tooltip on active */}
                  {isActive && (
                    <span className="absolute top-full left-0 z-10 mt-1 bg-popover border text-popover-foreground text-xs rounded-md px-3 py-2 shadow-md max-w-xs leading-snug space-y-2">
                      <strong className="block text-primary">Edit {r.id}{r.riskFlagTitle ? ` — ${r.riskFlagTitle}` : ""}</strong>
                      <span className="block">{r.reason}</span>
                      <span className="flex items-center gap-1 pt-1">
                        {acceptRejectButtons(r.id)}
                        {statusBadge(r.id)}
                      </span>
                    </span>
                  )}
                </span>
              );
            })}
          </div>

          {/* Unmatched replacements — originalText present but position couldn't be resolved */}
          {unmatchedRedlines.filter(r => !hideExcluded || selectedIds.has(r.id)).length > 0 && (
            <div className="px-5 pb-5 space-y-3">
              <h3 className="text-sm font-semibold text-muted-foreground border-t pt-4">
                Additional Replacements
              </h3>
              {unmatchedRedlines.filter(r => !hideExcluded || selectedIds.has(r.id)).map((r) => {
                const status = getStatus(r.id);
                const isSelected = selectedIds.has(r.id);
                return (
                  <div
                    key={r.id}
                    ref={(el) => { redlineRefs.current[r.id] = el; }}
                    className={`rounded-md border p-3 space-y-2 cursor-pointer transition-all ${!isSelected ? "opacity-40 border-dashed" : activeRedline === r.id ? "border-primary/60 bg-primary/5" : status === "accepted" ? "border-green-400 bg-green-50 dark:border-green-700 dark:bg-green-950/20" : status === "rejected" ? "border-border opacity-40" : "border-border"}`}
                    onClick={() => setActiveRedline(activeRedline === r.id ? null : r.id)}
                    title={!isSelected ? "Excluded from download — check in Edit Summary to include" : undefined}
                    data-testid={`redline-edit-${r.id}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className="text-xs">[{r.id}]</Badge>
                        {r.riskFlagTitle && (
                          <span className="text-xs text-muted-foreground">{r.riskFlagTitle}</span>
                        )}
                        {statusBadge(r.id)}
                      </div>
                      {acceptRejectButtons(r.id)}
                    </div>
                    <p className="font-mono text-xs text-red-600 dark:text-red-400 line-through bg-red-50 dark:bg-red-950/30 rounded px-2 py-1">
                      {r.originalText}
                    </p>
                    <p className="font-mono text-xs text-green-700 dark:text-green-400 underline bg-green-50 dark:bg-green-900/30 rounded px-2 py-1">
                      {getReplacementText(r)}
                    </p>
                    <p className="text-xs text-muted-foreground">{r.reason}</p>
                  </div>
                );
              })}
            </div>
          )}

          {/* Insertion-only redlines (missing clauses with no original text) */}
          {insertionRedlines.filter(r => !hideExcluded || selectedIds.has(r.id)).length > 0 && (
            <div className="px-5 pb-5 space-y-3">
              <h3 className="text-sm font-semibold text-muted-foreground border-t pt-4">
                Suggested Additions (missing clauses)
              </h3>
              {insertionRedlines.filter(r => !hideExcluded || selectedIds.has(r.id)).map((r) => {
                const status = getStatus(r.id);
                const isSelected = selectedIds.has(r.id);
                return (
                  <div
                    key={r.id}
                    ref={(el) => { redlineRefs.current[r.id] = el; }}
                    className={`rounded-md border p-3 space-y-1 cursor-pointer transition-all ${!isSelected ? "opacity-40 border-dashed" : activeRedline === r.id ? "border-primary/60 bg-primary/5" : status === "accepted" ? "border-green-500 bg-green-100 dark:border-green-600 dark:bg-green-950/40" : status === "rejected" ? "border-border bg-muted opacity-40" : "border-green-300 dark:border-green-700 bg-green-50 dark:bg-green-950/20"}`}
                    onClick={() => setActiveRedline(activeRedline === r.id ? null : r.id)}
                    title={!isSelected ? "Excluded from download — check in Edit Summary to include" : undefined}
                    data-testid={`redline-insertion-${r.id}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className="text-xs text-green-700 dark:text-green-400 border-green-400">
                          Add [{r.id}]
                        </Badge>
                        {r.riskFlagTitle && (
                          <span className="text-xs text-muted-foreground">{r.riskFlagTitle}</span>
                        )}
                        {statusBadge(r.id)}
                      </div>
                      {acceptRejectButtons(r.id)}
                    </div>
                    <p className="font-mono text-sm text-green-700 dark:text-green-400 underline leading-relaxed">
                      {getReplacementText(r)}
                    </p>
                    <p className="text-xs text-muted-foreground">{r.reason}</p>
                  </div>
                );
              })}
            </div>
          )}

          {/* Edit summary (numbered list for all redlines) */}
          {redlines.length > 0 && <div ref={editSummaryRef} className="px-5 pb-8 space-y-2 border-t mt-2 pt-4">
            <div className="flex flex-col gap-3 mb-3 sm:flex-row sm:items-center sm:justify-between">
              <h3 className="text-sm font-semibold">
                Edit Summary
                {!allSelected && (
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    {selectedIds.size} of {redlines.length} selected for download
                  </span>
                )}
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground" aria-live="polite" data-testid="redline-review-count">
                  {acceptedCount} accepted · {rejectedCount} rejected · {pendingCount} pending
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => setAllDecisions("accepted")}
                  disabled={bulkDecisionsDisabled || acceptedCount === redlines.length}
                  data-testid="button-accept-all-redlines"
                >
                  <ThumbsUp className="mr-1 h-3 w-3" />
                  Accept all
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => setAllDecisions("rejected")}
                  disabled={bulkDecisionsDisabled || rejectedCount === redlines.length}
                  data-testid="button-reject-all-redlines"
                >
                  <ThumbsDown className="mr-1 h-3 w-3" />
                  Reject all
                </Button>
                <button
                  onClick={allSelected ? deselectAll : selectAll}
                  className="text-xs text-primary hover:underline"
                  data-testid="button-select-all-redlines"
                >
                  {allSelected ? "Deselect all" : "Select all"}
                </button>
              </div>
            </div>
            <p className="mb-3 text-xs text-muted-foreground">
              Bulk decisions apply to every edit and do not change which edits are included in the Word download.
            </p>
            {redlines.map((r) => {
              const status = getStatus(r.id);
              const replacementDraft = replacementDrafts[r.id] ?? getReplacementText(r);
              const currentReplacement = getReplacementText(r);
              const redlinePlaceholders = unresolvedRedlinePlaceholders(currentReplacement);
              const redlineAssumptions = unsupportedCommercialAssumptions(currentReplacement, contractText);
              const replacementSaving = savingReplacementIds.has(r.id);
              const replacementUnavailable = statusLoading || statusLoadFailed || statusSnapshotStale || replacementSaving;
              return (
                <div
                  key={r.id}
                  className={`rounded-md px-3 py-3 text-xs border transition-colors space-y-2 ${activeRedline === r.id ? "border-primary bg-primary/5" : status === "accepted" ? "border-green-400 bg-green-50 dark:border-green-700 dark:bg-green-950/20" : status === "rejected" ? "border-border opacity-40 bg-muted" : "border-border hover:bg-muted/50"}`}
                  data-testid={`redline-summary-${r.id}`}
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                    <Checkbox
                      id={`include-redline-${r.id}`}
                      checked={selectedIds.has(r.id)}
                      onCheckedChange={() => toggleId(r.id)}
                      className="mt-0.5 shrink-0"
                      data-testid={`checkbox-include-redline-${r.id}`}
                      title="Include in download"
                    />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <button
                        onClick={() => scrollToRedline(r.id)}
                        className="block text-left"
                      >
                        <span className={`font-bold mr-2 ${!selectedIds.has(r.id) ? "text-muted-foreground" : ""}`}>[{r.id}]</span>
                        {r.riskFlagTitle && (
                          <span className={`font-medium mr-1 ${!selectedIds.has(r.id) ? "text-muted-foreground" : ""}`}>{r.riskFlagTitle} —</span>
                        )}
                        <span className="text-muted-foreground">{r.reason}</span>
                      </button>
                      <label htmlFor={`replacement-text-${r.id}`} className="block font-medium">
                        Edit proposed wording
                      </label>
                      <textarea
                        id={`replacement-text-${r.id}`}
                        value={replacementDraft}
                        onChange={event => setReplacementDrafts(current => ({ ...current, [r.id]: event.target.value }))}
                        disabled={replacementUnavailable}
                        maxLength={20000}
                        rows={3}
                        className="w-full min-h-20 resize-y rounded-md border border-input bg-background px-3 py-2 text-sm font-mono leading-relaxed"
                        data-testid={`textarea-replacement-${r.id}`}
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Negotiation proposal only — not an extracted or agreed contract term. The quoted source stays unchanged.
                      </p>
                      {redlinePlaceholders.length > 0 && (
                        <p className="text-xs font-medium text-amber-800 dark:text-amber-300" data-testid={`placeholder-edit-${r.id}`}>
                          Resolve before export: {redlinePlaceholders.join(", ")}
                        </p>
                      )}
                      {redlineAssumptions.length > 0 && (
                        <p className="text-xs font-medium text-blue-800 dark:text-blue-300" data-testid={`assumption-edit-${r.id}`}>
                          Proposed negotiation assumption not stated in source: {redlineAssumptions.join(", ")}
                        </p>
                      )}
                      {replacementSaveErrors[r.id] && (
                        <p className="text-xs text-destructive" role="alert" data-testid={`replacement-save-error-${r.id}`}>
                          {replacementSaveErrors[r.id]}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          className="h-7 px-2 text-xs"
                          onClick={() => void saveReplacement(r)}
                          disabled={replacementUnavailable || !replacementDraft.trim() || replacementDraft.trim() === currentReplacement}
                          data-testid={`button-save-replacement-${r.id}`}
                        >
                          {replacementSaving ? "Saving…" : "Save wording"}
                        </Button>
                        {statusBadge(r.id)}
                        {acceptRejectButtons(r.id)}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>}
        </div>
      </SheetContent>
    </Sheet>
  );
}
