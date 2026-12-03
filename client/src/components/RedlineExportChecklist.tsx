import { Badge } from "@/components/ui/badge";

export type RedlineDecisionStatus = "accepted" | "rejected" | "pending";

export interface RedlineExportBlocker {
  editId: number;
  reasons: string[];
  targets: string[];
}

interface RedlineExportChecklistProps {
  acceptedCount: number;
  rejectedCount: number;
  pendingCount: number;
  selectedCount: number;
  totalCount: number;
  blockers: RedlineExportBlocker[];
  globalBlockers: string[];
  statusFor: (editId: number) => RedlineDecisionStatus;
  isIncludedInTrackedCopy: (editId: number) => boolean;
  onOpenEdit: (editId: number) => void;
}

export function RedlineExportChecklist({
  acceptedCount,
  rejectedCount,
  pendingCount,
  selectedCount,
  totalCount,
  blockers,
  globalBlockers,
  statusFor,
  isIncludedInTrackedCopy,
  onOpenEdit,
}: RedlineExportChecklistProps) {
  return (
    <section
      className="mx-4 mt-3 rounded-md border bg-card px-3 py-3 text-sm"
      aria-labelledby="redline-export-checklist-title"
      data-testid="export-readiness-checklist"
    >
      <h3 id="redline-export-checklist-title" className="font-semibold">Export checklist</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        Tracked-changes DOCX includes checked edits. Decision copy applies accepted edits only and requires every edit to be decided.
      </p>
      <div className="mt-2 flex flex-wrap gap-2 text-xs" data-testid="export-readiness-counts">
        <Badge variant="outline" data-testid="export-count-accepted">{acceptedCount} accepted</Badge>
        <Badge variant="outline" data-testid="export-count-rejected">{rejectedCount} rejected</Badge>
        <Badge variant="outline" data-testid="export-count-pending">{pendingCount} pending</Badge>
        <Badge variant="outline" data-testid="export-count-included">
          {selectedCount} of {totalCount} included in tracked-changes DOCX
        </Badge>
      </div>

      {globalBlockers.length > 0 || blockers.length > 0 ? (
        <div className="mt-3" role="alert" data-testid="export-readiness-blockers">
          <strong className="text-xs">Resolve these items before the affected export:</strong>
          <ul className="mt-2 space-y-2">
            {globalBlockers.map((blocker, index) => (
              <li key={`global-${index}`} className="rounded border border-amber-300/70 bg-amber-50/60 px-2 py-2 text-xs dark:bg-amber-950/20">
                {blocker}
              </li>
            ))}
            {blockers.map(blocker => {
              const status = statusFor(blocker.editId);
              const included = isIncludedInTrackedCopy(blocker.editId);
              return (
                <li
                  key={blocker.editId}
                  className="rounded border border-amber-300/70 bg-amber-50/60 px-2 py-2 text-xs dark:bg-amber-950/20"
                  data-testid={`export-blocker-edit-${blocker.editId}`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="font-semibold text-primary underline underline-offset-2"
                      onClick={() => onOpenEdit(blocker.editId)}
                      data-testid={`button-open-export-blocker-${blocker.editId}`}
                    >
                      Open Edit {blocker.editId}
                    </button>
                    <Badge variant="outline">{status[0].toUpperCase() + status.slice(1)}</Badge>
                    <Badge variant={included ? "default" : "outline"}>
                      {included ? "Included in tracked DOCX" : "Excluded from tracked DOCX"}
                    </Badge>
                    <Badge variant="outline">
                      Decision copy: {status === "accepted" ? "applied" : status === "rejected" ? "source retained" : "decision needed"}
                    </Badge>
                  </div>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
                    {blocker.reasons.map((reason, index) => <li key={`${blocker.editId}-${index}`}>{reason}</li>)}
                  </ul>
                  <p className="mt-1 text-muted-foreground">Affects: {blocker.targets.join(" and ")}</p>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <p className="mt-3 text-xs text-green-800 dark:text-green-300" role="status" data-testid="export-readiness-clear">
          No current blockers. Review the edit statuses and tracked-copy selection before downloading.
        </p>
      )}
    </section>
  );
}
