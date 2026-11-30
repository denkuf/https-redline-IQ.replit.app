import { Link } from "wouter";
import type { MonitoringCoverage as Coverage } from "@shared/monitoring";
import { Button } from "@/components/ui/button";

const messages: Record<Coverage["state"], string> = {
  no_signed_contracts: "No signed contracts are being monitored.",
  extraction_incomplete: "Monitoring coverage is incomplete. Some signed contracts have not had their obligations extracted successfully.",
  no_obligations: "Extraction finished, but no pending obligations were found. Check the source for deadlines that may have been missed.",
  tracked_no_upcoming: "No tracked obligations are due within 14 days. This does not cover obligations that have not been extracted or entered.",
  upcoming: "Tracked obligations are due within 14 days or overdue.",
};
export function MonitoringCoverage({ coverage }: { coverage?: Coverage }) {
  if (!coverage) return <p role="alert">Monitoring coverage is unavailable. No safety assessment can be made.</p>;
  return <section className="rounded-xl border p-4 space-y-3" data-testid="monitoring-coverage">
    <h2 className="font-semibold">What monitoring covers</h2>
    <p className="text-sm">{messages[coverage.state]}</p>
    <p className="text-sm text-muted-foreground">
      {coverage.signedContracts} signed contracts · {coverage.extractedContracts} extracted · {coverage.unextractedContracts} incomplete · {coverage.trackedObligations} pending contract obligations · {coverage.manualItems} manual items
    </p>
    <p className="text-sm text-muted-foreground">{coverage.undatedObligations} tracked items have no due date and cannot produce deadline alerts.</p>
    <p className="text-xs text-muted-foreground">Only saved items are checked. Deadline alerts appear in-app; scheduled email reminders are not currently available.</p>
    <div className="flex gap-2 flex-wrap">
      <Link href="/signed-contracts"><Button size="sm" variant="outline">Review signed contracts</Button></Link>
      <Link href="/recurring-obligations"><Button size="sm" variant="outline">Manage tracked items</Button></Link>
    </div>
  </section>;
}
