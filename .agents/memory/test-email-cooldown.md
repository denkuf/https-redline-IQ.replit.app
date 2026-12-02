---
name: Test email cooldown scope
description: Why manual test-email rate limiting is kept in process memory and the condition for sharing it.
---

Keep the manual administrator test-email cooldown in PostgreSQL, with one row per administrator and an atomic conditional upsert to reserve each attempt. Failed sends consume the cooldown; remove the reservation automatically with account deletion.

**Why:** The cooldown must survive process restarts and coordinate concurrent application instances, while retaining the existing per-administrator rate limit.

**How to apply:** Claim the cooldown with a single database upsert whose update predicate only succeeds after the prior deadline; keep SMTP delivery outside the database transaction and clear only the in-flight marker after the same reservation completes.
