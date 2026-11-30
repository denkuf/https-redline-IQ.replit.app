---
name: Production startup verification
description: Why production startup must be verified independently of the development server and build command.
---

Run the emitted production server and confirm the root page and its assets are served before recommending publication after server or build changes.

**Why:** Compilation and the development runner both succeeded while the published ESM server crashed on CommonJS interoperability and directory resolution. A passing build alone did not measure startup readiness.

**How to apply:** Use a temporary alternate port with the production environment and the development database, shut down the process afterward, and do not bypass authentication. Check the actual production bundle rather than only the TypeScript source.
