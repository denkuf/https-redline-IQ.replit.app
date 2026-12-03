import { emergencyResultSchema } from "@shared/aiResults";
import type { z } from "zod";

export type EmergencyResult = z.infer<typeof emergencyResultSchema>;

/** A saved signed contract offered to Emergency Mode as citable evidence. */
export interface EmergencySource {
  /** Signed-contract record ID. This is the only ID shown to the model. */
  id: number;
  name: string;
  counterpartyName?: string | null;
  signedDate?: string | Date | null;
  sourceText: string | null;
}

const normalizeWhitespace = (value: string) => value.replace(/\s+/g, " ").trim();

/** Contract list sent to the model: one reference ID per contract, so citations cannot mix ID types. */
export function emergencyPromptSources(sources: EmergencySource[]) {
  return sources.map(source => ({
    id: source.id,
    name: source.name,
    counterparty: source.counterpartyName ?? null,
    signedDate: source.signedDate ?? null,
    sourceText: source.sourceText,
  }));
}

/**
 * Verifies every contract and clause reference against the saved sources.
 * Clause quotations must appear in the cited contract (whitespace-insensitive).
 * Contract names are taken from saved records instead of model output.
 * Any unverifiable reference rejects the whole result.
 */
export function verifyEmergencyReferences(result: EmergencyResult, sources: EmergencySource[]): EmergencyResult {
  const byId = new Map(sources.map(source => [source.id, source]));
  const relevantContracts = result.relevantContracts.map(reference => {
    const source = byId.get(reference.id);
    if (!source) throw new Error("Analysis incomplete: an emergency reference could not be verified against a saved contract.");
    return { ...reference, name: source.name };
  });
  const relevantClauses = result.relevantClauses.map(reference => {
    const source = byId.get(reference.contractId);
    if (!source?.sourceText || !normalizeWhitespace(source.sourceText).includes(normalizeWhitespace(reference.clause))) {
      throw new Error("Analysis incomplete: an emergency reference could not be verified against a saved contract.");
    }
    return reference;
  });
  return { ...result, relevantContracts, relevantClauses };
}
