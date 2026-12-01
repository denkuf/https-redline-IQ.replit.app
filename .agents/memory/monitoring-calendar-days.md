---
name: Monitoring calendar days
description: Shared date semantics for dashboard coverage, alerts, reminders, and digest displays.
---

Treat saved monitoring dates as UTC calendar dates. Dates before the current UTC date are overdue; today through day 3 are urgent; days 4 through 14 are due soon; day 14 is inclusive. Overdue obligations remain urgent but do not count as upcoming coverage. Expired exit windows are not upcoming alerts.

**Why:** Rolling timestamp comparisons classified past dates as upcoming and produced inconsistent counts for date-only inputs and boundaries.

**How to apply:** Use shared UTC calendar-day helpers when adding deadline, recurring-obligation, or exit-window calculations. Format displayed dates in UTC so local browser zones do not shift the saved calendar date.
