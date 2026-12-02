const MONTHS_PER_FREQUENCY: Record<string, number> = {
  monthly: 1,
  quarterly: 3,
  yearly: 12,
};

/**
 * Advances one scheduled occurrence using UTC calendar dates.
 * Month/year dates that do not exist in the target period are clamped to its last day.
 */
export function advanceRecurringDate(value: Date | string, frequency: string): Date | null {
  const current = value instanceof Date ? new Date(value) : new Date(value);
  if (Number.isNaN(current.getTime())) return null;

  if (frequency === "weekly") {
    current.setUTCDate(current.getUTCDate() + 7);
    return current;
  }

  const monthsToAdd = Object.hasOwn(MONTHS_PER_FREQUENCY, frequency)
    ? MONTHS_PER_FREQUENCY[frequency]
    : undefined;
  if (monthsToAdd === undefined) return null;

  const currentMonthIndex = current.getUTCFullYear() * 12 + current.getUTCMonth();
  const targetMonthIndex = currentMonthIndex + monthsToAdd;
  const targetYear = Math.floor(targetMonthIndex / 12);
  const targetMonth = targetMonthIndex - targetYear * 12;
  const lastTargetDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const targetDay = Math.min(current.getUTCDate(), lastTargetDay);

  current.setUTCDate(1);
  current.setUTCFullYear(targetYear, targetMonth, targetDay);
  return current;
}
