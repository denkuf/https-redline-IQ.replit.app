import { and, eq } from "drizzle-orm";
import { db } from "./db";
import { signedContracts, contractObligations, recurringObligations } from "@shared/schema";
import { calendarDaysUntil, coverageState, type MonitoringCoverage } from "@shared/monitoring";
import { storage } from "./storage";
import { isAssessmentComplete } from "@shared/assessment";
import { extractObligations } from "./ai";

export async function getMonitoringCoverage(userId: string, now: Date = new Date()): Promise<MonitoringCoverage> {
  const [signed, obligations, recurring] = await Promise.all([
    db.select().from(signedContracts).where(and(eq(signedContracts.userId, userId), eq(signedContracts.status, "active"))),
    db.select({ obligation: contractObligations }).from(contractObligations)
      .innerJoin(signedContracts, eq(contractObligations.signedContractId, signedContracts.id))
      .where(and(eq(signedContracts.userId, userId), eq(signedContracts.status, "active"), eq(contractObligations.status, "pending"))),
    db.select().from(recurringObligations).where(and(eq(recurringObligations.userId, userId), eq(recurringObligations.status, "active"))),
  ]);
  const dates = [...obligations.map(o => o.obligation.dueDate), ...recurring.map(o => o.nextDueDate)];
  const counts = {
    signedContracts: signed.length,
    extractedContracts: signed.filter(s => s.extractionStatus === "completed").length,
    unextractedContracts: signed.filter(s => s.extractionStatus !== "completed").length,
    trackedObligations: obligations.length,
    undatedObligations: dates.filter(d => !d).length,
    manualItems: recurring.length,
    dueWithin14Days: dates.filter(d => {
      const daysUntil = calendarDaysUntil(d, now);
      return daysUntil !== null && daysUntil >= 0 && daysUntil <= 14;
    }).length,
  };
  return { ...counts, state: coverageState(counts) };
}

export async function extractSignedObligations(id: number, userId: string) {
  const signed = await storage.getSignedContract(id, userId);
  if (!signed) throw new Error("Signed contract not found");
  if (signed.extractionStatus === "completed") return signed;
  const contract = await storage.getContract(signed.contractId, userId);
  if (!contract || contract.status !== "completed" || !isAssessmentComplete(contract.analysis, contract.extractedText)) {
    await db.update(signedContracts).set({ extractionStatus: "error", extractionError: "Complete the contract analysis before extracting obligations." }).where(eq(signedContracts.id, id));
    return { ...signed, extractionStatus: "error" };
  }
  try {
    await db.update(signedContracts).set({ extractionStatus: "extracting", extractionError: null }).where(eq(signedContracts.id, id));
    const extracted = await extractObligations(contract.extractedText, contract.analysis!);
    await db.transaction(async tx => {
      // Lock the signed record: concurrent retries cannot duplicate obligations.
      await tx.select().from(signedContracts).where(eq(signedContracts.id, id)).for("update");
      const existing = await tx.select().from(contractObligations).where(eq(contractObligations.signedContractId, id));
      for (const obligation of extracted) {
        if (existing.some(o => o.title === obligation.title && o.type === obligation.type)) continue;
        await tx.insert(contractObligations).values({
          ...obligation, signedContractId: id,
          dueDate: obligation.dueDate ? new Date(obligation.dueDate) : null,
        });
      }
      await tx.update(signedContracts).set({ extractionStatus: "completed", extractionError: null }).where(eq(signedContracts.id, id));
    });
  } catch {
    await db.update(signedContracts).set({ extractionStatus: "error", extractionError: "Obligation extraction did not finish. Retry without creating another signed contract." }).where(eq(signedContracts.id, id));
  }
  return storage.getSignedContract(id, userId);
}
