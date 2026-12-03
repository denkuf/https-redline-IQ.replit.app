---
name: Audit test provider isolation
description: Avoid loading AI clients before audit tests configure their local fake provider.
---

In `server/audit-api.test.ts`, do not statically import `server/fileParser.ts` at module scope. It imports `server/ai.ts`, whose provider client can initialize before the test `before` hook points it at the local fake server. Dynamically import parser helpers inside a test after setup, or move pure naming helpers out of the AI-dependent module.

**Why:** A static parser import caused tests to call the configured provider instead of their fake AI server, producing slow, unpredictable redline output.

**How to apply:** When adding tests for `fileParser.ts` helpers, keep imports after provider setup or extract the pure helper to a module with no AI imports.
