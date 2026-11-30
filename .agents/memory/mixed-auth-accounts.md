---
name: Mixed Replit and password accounts
description: Existing RedlineIQ users may have Replit OIDC identities without local password credentials.
---

Keep Replit OIDC sign-in available alongside email/password login. Existing OIDC-backed accounts can have no password hash; password login cannot authenticate them. Reuse the established session identity so protected routes and account lookup work for both sign-in methods.

**Why:** The production account store contains established Replit identities that were rejected by the newer password-only form.

**How to apply:** When changing authentication UI or middleware, preserve the provider sign-in path and test both provider-backed and password-backed sessions.
