import test from "node:test";
import assert from "node:assert/strict";
import { advanceRecurringDate } from "@shared/recurringDates";

test("weekly recurrence advances exactly seven UTC days and preserves the time", () => {
  const next = advanceRecurringDate("2026-12-02T14:35:20.125Z", "weekly");
  assert.equal(next?.toISOString(), "2026-12-09T14:35:20.125Z");
});

test("monthly recurrence clamps to the target month's last day", () => {
  const next = advanceRecurringDate("2026-01-31T08:00:00.000Z", "monthly");
  assert.equal(next?.toISOString(), "2026-02-28T08:00:00.000Z");
});

test("monthly recurrence retains leap day when the target year has one", () => {
  const next = advanceRecurringDate("2028-01-31T08:00:00.000Z", "monthly");
  assert.equal(next?.toISOString(), "2028-02-29T08:00:00.000Z");
});

test("quarterly and yearly recurrences clamp dates without overflowing", () => {
  assert.equal(
    advanceRecurringDate("2025-11-30T00:00:00.000Z", "quarterly")?.toISOString(),
    "2026-02-28T00:00:00.000Z",
  );
  assert.equal(
    advanceRecurringDate("2024-02-29T00:00:00.000Z", "yearly")?.toISOString(),
    "2025-02-28T00:00:00.000Z",
  );
});

test("unsupported frequencies and invalid dates cannot be advanced", () => {
  assert.equal(advanceRecurringDate("2026-01-01T00:00:00.000Z", "daily"), null);
  assert.equal(advanceRecurringDate("2026-01-01T00:00:00.000Z", "toString"), null);
  assert.equal(advanceRecurringDate("not a date", "monthly"), null);
});
