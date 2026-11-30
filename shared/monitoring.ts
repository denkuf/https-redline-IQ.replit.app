export interface MonitoringCoverage {
  signedContracts: number;
  extractedContracts: number;
  unextractedContracts: number;
  trackedObligations: number;
  undatedObligations: number;
  manualItems: number;
  dueWithin14Days: number;
  state: "no_signed_contracts" | "extraction_incomplete" | "no_obligations" | "tracked_no_upcoming" | "upcoming";
}

export function coverageState(c: Omit<MonitoringCoverage, "state">): MonitoringCoverage["state"] {
  if (c.unextractedContracts) return "extraction_incomplete";
  if (!c.signedContracts && !c.manualItems) return "no_signed_contracts";
  if (!c.trackedObligations && !c.manualItems) return "no_obligations";
  return c.dueWithin14Days ? "upcoming" : "tracked_no_upcoming";
}
