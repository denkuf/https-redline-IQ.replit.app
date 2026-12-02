---
name: Schema change safety
description: Unrelated development database drift can make an additive schema update unsafe to approve blindly.
---

Review the full proposed schema diff before applying an additive database change; never force through unrelated drift.

**Why:** Development schema synchronization has surfaced an unrelated user-email uniqueness change with an option to truncate the users table. A small feature must not authorize deleting existing accounts.

**How to apply:** Keep the requested schema change additive, isolate its development application when necessary, and leave unrelated constraints and user data unchanged. Do not add startup or production migration workarounds.

In this workspace, a `drizzle-kit push` configured with a `quick_scans` table filter still proposed unrelated table creation, foreign keys, and sequence drops. Review the verbose SQL and abort when it extends beyond the requested change; do not assume the filter isolates the diff.
