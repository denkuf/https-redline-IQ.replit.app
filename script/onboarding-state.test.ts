import assert from "node:assert/strict";
import test from "node:test";
import {
  hasCompletedPublicOnboarding,
  markPublicOnboardingComplete,
  PUBLIC_ONBOARDING_KEY,
  LEGACY_ONBOARDING_KEY,
} from "../client/src/lib/onboardingState";

function createStorage(entries: Array<[string, string]> = []) {
  const values = new Map(entries);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

test("new visitors and false completion values do not suppress onboarding", () => {
  assert.equal(hasCompletedPublicOnboarding(createStorage()), false);
  assert.equal(hasCompletedPublicOnboarding(createStorage([
    [PUBLIC_ONBOARDING_KEY, "false"], [LEGACY_ONBOARDING_KEY, "false"],
  ])), false);
});

test("Skip and completion persist the canonical public preference only", () => {
  const storage = createStorage();
  markPublicOnboardingComplete(storage);
  assert.equal(storage.getItem(PUBLIC_ONBOARDING_KEY), "true");
  assert.equal(storage.getItem(LEGACY_ONBOARDING_KEY), null);
  assert.equal(hasCompletedPublicOnboarding(storage), true);
});

test("previous tutorial completion migrates without removing the old preference", () => {
  const storage = createStorage([[LEGACY_ONBOARDING_KEY, "true"]]);
  assert.equal(hasCompletedPublicOnboarding(storage), true);
  assert.equal(storage.getItem(PUBLIC_ONBOARDING_KEY), "true");
  assert.equal(storage.getItem(LEGACY_ONBOARDING_KEY), "true");
});
