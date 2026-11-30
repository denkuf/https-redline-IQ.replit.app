---
name: Email configuration encryption
description: Operational requirement for keeping saved SMTP credentials readable across restarts and publication.
---

Keep the existing persistent session secret consistent when publishing and restarting the app. Treat rotating it as affecting both sessions and saved encrypted email configuration.

**Why:** Saved SMTP settings are encrypted using a domain-separated key derived from that existing secret, rather than introducing another plaintext credential store or requiring the user to supply another secret. Losing or changing the key makes existing encrypted settings unreadable.

**How to apply:** Never generate a new session secret at startup. Before a deliberate rotation, account for re-encrypting existing email configuration or securely re-entering it. Do not discard stored credentials or silently treat a decryption failure as an unconfigured email service.
