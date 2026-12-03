export const PUBLIC_ONBOARDING_KEY = "redlineiq_onboarded";
export const LEGACY_ONBOARDING_KEY = "redlineiq_onboarding_complete";

type OnboardingStorage = Pick<Storage, "getItem" | "setItem">;

export function hasCompletedPublicOnboarding(storage: OnboardingStorage = localStorage): boolean {
  if (storage.getItem(PUBLIC_ONBOARDING_KEY) === "true") return true;

  // Preserve the old key because the signed-in tutorial still uses it.
  if (storage.getItem(LEGACY_ONBOARDING_KEY) === "true") {
    storage.setItem(PUBLIC_ONBOARDING_KEY, "true");
    return true;
  }

  return false;
}

export function markPublicOnboardingComplete(storage: OnboardingStorage = localStorage): void {
  storage.setItem(PUBLIC_ONBOARDING_KEY, "true");
}
