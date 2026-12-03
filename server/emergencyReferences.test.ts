import test from "node:test";
import assert from "node:assert/strict";
import { emergencyPromptSources, verifyEmergencyReferences, type EmergencySource } from "./emergencyReferences";

const sourceText = "FICTIONAL REPAIR AGREEMENT. Section 4 — Completion: The contractor will complete the agreed repair\nno later than December 1, 2026. Section 5 — Notice: If work is delayed, the contractor must send a written revised date.";
const sources: EmergencySource[] = [{ id: 87001, name: "Fictional Repair Agreement", counterpartyName: "Northstar Repairs", signedDate: "2026-11-01", sourceText }];
const base = {
  immediateSteps: ["Ask for a written revised completion date."],
  lawyerSummary: "A fictional repair deadline passed without a revised date.",
};

test("Emergency prompt sources expose exactly one contract reference ID", () => {
  const [prompted] = emergencyPromptSources(sources);
  assert.deepEqual(Object.keys(prompted).filter(key => /id$/i.test(key)), ["id"]);
  assert.equal(prompted.id, 87001);
});

test("Emergency accepts exact clause citations that use the shared contract reference", () => {
  const verified = verifyEmergencyReferences({
    ...base,
    relevantContracts: [{ id: 87001, name: "Model-written name", relevance: "Sets the repair deadline." }],
    relevantClauses: [{ contractId: 87001, clause: "The contractor will complete the agreed repair no later than December 1, 2026.", implication: "The deadline has passed." }],
  }, sources);
  assert.equal(verified.relevantContracts[0].name, "Fictional Repair Agreement", "saved names replace model-written names");
  assert.equal(verified.relevantClauses.length, 1, "line breaks in the source do not invalidate an exact quotation");
});

test("Emergency accepts guidance without saved-contract references", () => {
  assert.equal(verifyEmergencyReferences({ ...base, relevantContracts: [], relevantClauses: [] }, []).immediateSteps.length, 1);
});

test("Emergency rejects unknown contracts and quotations missing from the cited source", () => {
  assert.throws(() => verifyEmergencyReferences({
    ...base, relevantContracts: [{ id: 99999, name: "Unknown", relevance: "Not saved." }], relevantClauses: [],
  }, sources), /could not be verified/);
  assert.throws(() => verifyEmergencyReferences({
    ...base, relevantContracts: [],
    relevantClauses: [{ contractId: 87001, clause: "The contractor owes a full refund on any delay.", implication: "Invented term." }],
  }, sources), /could not be verified/);
  assert.throws(() => verifyEmergencyReferences({
    ...base, relevantContracts: [],
    relevantClauses: [{ contractId: 87001, clause: "Section 4", implication: "No source text available." }],
  }, [{ ...sources[0], sourceText: null }]), /could not be verified/);
});
