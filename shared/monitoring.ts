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

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Monitoring treats saved deadlines as UTC calendar dates, independent of the
 * server's local timezone. Date-only ISO values therefore stay on their
 * intended day, and timestamp values are grouped by their UTC date.
 */
export function utcCalendarDayStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function calendarDaysUntil(
  value: Date | string | null | undefined,
  from: Date = new Date(),
): number | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return (utcCalendarDayStart(date).getTime() - utcCalendarDayStart(from).getTime()) / DAY_MS;
}

export function coverageState(c: Omit<MonitoringCoverage, "state">): MonitoringCoverage["state"] {
  if (c.unextractedContracts) return "extraction_incomplete";
  if (!c.signedContracts && !c.manualItems) return "no_signed_contracts";
  if (!c.trackedObligations && !c.manualItems) return "no_obligations";
  return c.dueWithin14Days ? "upcoming" : "tracked_no_upcoming";
}
