---
name: Schema change safety
description: Unrelated development database drift can make an additive schema update unsafe to approve blindly.
---

Review the full proposed schema diff before applying an additive database change; never force through unrelated drift.

**Why:** Development schema synchronization has surfaced an unrelated user-email uniqueness change with an option to truncate the users table. A small feature must not authorize deleting existing accounts.

**How to apply:** Keep the requested schema change additive, isolate its development application when necessary, and leave unrelated constraints and user data unchanged. Do not add startup or production migration workarounds.
