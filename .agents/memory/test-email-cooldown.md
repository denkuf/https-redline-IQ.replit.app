---
name: Test email cooldown scope
description: Why manual test-email rate limiting is kept in process memory and the condition for sharing it.
---

Keep the manual administrator test-email cooldown process-local while the app runs as a single server process. The in-memory map is bounded and expires entries after the fixed cooldown; it does not coordinate limits across server instances or survive restarts.

**Why:** This avoids introducing persistent rate-limit storage for a low-volume administrator-only action while still preventing repeated and concurrent sends in the current single-process setup.

**How to apply:** If the application runs multiple server instances or must preserve cooldowns through restarts, replace the local reservation with an atomic shared store or database-backed lock before scaling that route.
